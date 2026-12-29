import type { CallToolResult } from '@modelcontextprotocol/server';
import { isSafePathParameter } from '@node/utils/path-parameter-util';
import { setApiQueryParameter } from '@shared/utils/api-query-util';
import {
  MAX_API_BODY_BYTES,
  MAX_API_GET_URL_LENGTH,
  WRITE_CONTRACT_HEADER,
  WRITE_CONTRACT_MEDIA_TYPE,
  WRITE_CONTRACT_VERSION,
} from '@shared/constants/api-const';
import { readToken, reserveTokenFile, sessionCookies } from './credentials';
import { READ_ONLY_POSTS, REQUEST_TIMEOUT_MS, SESSION_CHANGES, TOKEN_FIELDS } from './mcp-const';
import type { IssuedToken, SessionCookies, TokenFile, TrackerConfig, TrackerOperation } from './mcp-model';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const result = (value: Record<string, unknown>, isError = false) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  structuredContent: value,
  isError,
});

const failure = (message: string, status?: number): CallToolResult => result({ message, status }, true);

const readBody = async (response: Response): Promise<Buffer | undefined> => {
  if (!response.body) return Buffer.alloc(0);
  if (Number(response.headers.get('content-length')) > MAX_API_BODY_BYTES) {
    await response.body.cancel();
    return;
  }
  // Chunked or compressed responses can exceed the limit regardless of Content-Length.
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > MAX_API_BODY_BYTES) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
};

const parseJson = (input: string | Buffer): unknown => {
  try {
    return JSON.parse(input.toString());
  } catch {
    return;
  }
};

const responseMediaType = (response: Response) =>
  response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();

const apiError = async (response: Response, credentials: string[]): Promise<CallToolResult> => {
  const problem: Record<string, unknown> = { status: response.status };
  const safe = (value: string) => !credentials.some((credential) => value.includes(credential));
  if (responseMediaType(response) === 'application/problem+json') {
    const bytes = await readBody(response);
    const payload = bytes && parseJson(bytes);
    if (isRecord(payload)) {
      for (const field of ['type', 'title', 'code', 'detail', 'instance']) {
        const value = payload[field];
        if (typeof value === 'string' && safe(value)) problem[field] = value;
      }
    }
  } else {
    await response.body?.cancel();
  }
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter && safe(retryAfter)) problem.retryAfter = retryAfter;
  return result(problem, true);
};

const requestUrl = (base: string, operation: TrackerOperation, args: Record<string, unknown>): URL => {
  const path = operation.path.replace(/\{([^}]+)\}/g, (_match, name: string) => {
    const value = args[name];
    if (
      typeof value !== 'string' ||
      !isSafePathParameter(value) ||
      (name !== 'externalIdentityId' && value.includes('/'))
    ) {
      throw new Error('Invalid path parameter');
    }
    return encodeURIComponent(value);
  });
  const url = new URL(base + path);
  for (const parameter of operation.parameters) {
    if (parameter.in === 'query') setApiQueryParameter(url.searchParams, parameter.name, args[parameter.name]);
  }
  return url;
};

export class TrackerClient {
  private readonly base: string;
  private accessTokenFile?: string;
  private cookies?: SessionCookies;
  private changingCredentials = false;
  private pendingToken?: IssuedToken;

  constructor(private readonly config: TrackerConfig) {
    const url = URL.parse(config.apiUrl);
    if (
      !url ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      /[?#]/.test(url.href) ||
      !/\/api\/v1\/?$/.test(url.pathname)
    ) {
      throw new Error('CT_API_URL must be an HTTP(S) URL ending in /api/v1 without credentials, query or fragment.');
    }
    this.base = url.href.replace(/\/$/, '');
    this.accessTokenFile = config.accessTokenFile;
  }

  public async call(
    operation: TrackerOperation,
    args: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<CallToolResult> {
    const { name, method } = operation;
    if (signal.aborted) return failure('Tracker request cancelled.');
    if (this.changingCredentials) return failure('A credential change is in progress.');
    const changesSession = SESSION_CHANGES.has(name);
    const tokenField = TOKEN_FIELDS.get(name);
    let body = args.body;
    const username = isRecord(body) && typeof body.username === 'string' ? body.username : undefined;
    if (this.pendingToken && (changesSession || tokenField)) {
      const pending = this.pendingToken;
      if (pending.name !== name || pending.username !== username) return this.recoveryRequired(pending);
      const destination = reserveTokenFile(this.config.secretDirectory, name);
      if (!destination) return this.recoveryRequired(pending);
      try {
        return this.saveToken(pending, destination);
      } finally {
        destination.close();
      }
    }
    const headers = new Headers();
    const credentials: string[] = [];
    if (name === 'signIn') {
      const token = readToken(this.config.userTokenFile, 'user');
      if (!token) return failure('Configure a readable CT_USER_TOKEN_FILE to sign in.');
      if (!username) return failure('Provide a username.');
      body = { username, token };
      credentials.push(token);
    } else if (name === 'refreshAccessToken') {
      if (!this.cookies) return failure('Refresh requires a cookie session. Use signIn first.');
      headers.set('Cookie', this.cookies.refresh);
    } else if (operation.authenticated || name === 'proxyImage') {
      if (this.cookies) {
        const { access, refresh } = this.cookies;
        headers.set('Cookie', name === 'logout' ? `${access}; ${refresh}` : access);
      } else if (this.accessTokenFile) {
        const token = readToken(this.accessTokenFile);
        if (!token) return failure('Configure a readable CT_ACCESS_TOKEN_FILE.');
        headers.set('Authorization', `Bearer ${token}`);
        credentials.push(token);
      }
    }
    if (this.cookies) {
      for (const cookie of [this.cookies.access, this.cookies.refresh]) {
        // Fastify appends a cookie signature to the JWT. Protect the JWT even when echoed alone.
        const value = cookie.slice(cookie.indexOf('=') + 1);
        const signature = value.lastIndexOf('.');
        credentials.push(signature > 0 ? value.slice(0, signature) : value);
      }
    }
    const output = tokenField ? reserveTokenFile(this.config.secretDirectory, name) : undefined;
    if (tokenField && !output) return failure('Configure a private, writable CT_SECRET_DIR before issuing tokens.');

    if (changesSession || output) this.changingCredentials = true;
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    try {
      const url = requestUrl(this.base, operation, args);
      let requestMethod = method;
      if (name === 'searchItems' && url.href.length > MAX_API_GET_URL_LENGTH) {
        body = { ...args, listFormat: undefined };
        url.search = '';
        url.pathname += '/search';
        requestMethod = 'POST';
      } else if (
        name === 'itemExists' &&
        typeof args.externalIds === 'string' &&
        url.href.length > MAX_API_GET_URL_LENGTH
      ) {
        const externalIds = parseJson(args.externalIds);
        if (!Array.isArray(externalIds)) return failure('externalIds must be a JSON array.');
        body = { ...args, externalIds };
        url.search = '';
        requestMethod = 'POST';
      }
      if (body !== undefined) headers.set('Content-Type', 'application/json');
      const requestSignal = output ? timeout : AbortSignal.any([signal, timeout]);
      if (method !== 'GET' && !READ_ONLY_POSTS.has(name) && !operation.path.startsWith('/auth/') && !tokenField) {
        // A running stdio process can outlive a server upgrade or rollback.
        const probe = await fetch(`${this.base}/health`, {
          method: 'HEAD',
          cache: 'no-store',
          redirect: 'error',
          signal: requestSignal,
        });
        if (!probe.ok) return await apiError(probe, credentials);
        if (probe.status !== 200 || probe.headers.get(WRITE_CONTRACT_HEADER) !== WRITE_CONTRACT_VERSION) {
          return failure('Incompatible Tracker write contract. Upgrade Tracker and MCP. No write was sent.');
        }
        requestSignal.throwIfAborted();
        // A different backend may handle the write. Older Fastify servers reject this type before dispatch.
        headers.set('Content-Type', WRITE_CONTRACT_MEDIA_TYPE);
      }
      const response = await fetch(url, {
        method: requestMethod,
        headers,
        body: JSON.stringify(body),
        redirect: 'error',
        // Finish saving one-time credentials even if the caller cancels after dispatch.
        signal: requestSignal,
      });
      if (!response.ok) return await apiError(response, credentials);
      const { status } = response;
      if (status !== (operation.responseTypes.length ? 200 : 204)) {
        await response.body?.cancel();
        return failure('Unexpected Tracker response status.', status);
      }
      if (changesSession) {
        const refresh = name === 'refreshAccessToken' ? this.cookies?.refresh : undefined;
        this.accessTokenFile = undefined;
        this.cookies =
          name === 'logout' || name === 'deleteUser' ? undefined : sessionCookies(response.headers, refresh);
        if (!this.cookies && (name === 'signIn' || name === 'refreshAccessToken')) {
          return failure('Tracker did not return the expected session cookies.', status);
        }
      }
      if (status === 204) return result({ status });
      const mimeType = responseMediaType(response);
      if (!mimeType || !operation.responseTypes.includes(mimeType)) {
        await response.body?.cancel();
        return failure('Unexpected Tracker response type.', status);
      }
      const bytes = await readBody(response);
      if (!bytes) return failure('Tracker response exceeds 50 MiB.', status);
      if (mimeType.startsWith('image/')) {
        if (credentials.some((credential) => bytes.includes(credential))) {
          return failure('Tracker response contains credentials.', status);
        }
        return {
          content: [{ type: 'image', mimeType, data: bytes.toString('base64') }],
          structuredContent: { status, mimeType },
        };
      }
      const payload = parseJson(bytes);
      if (!isRecord(payload) || !('data' in payload)) return failure('Invalid Tracker response envelope.', status);
      if (tokenField && output) {
        const token = isRecord(payload.data) ? payload.data[tokenField] : undefined;
        if (typeof token !== 'string' || !token) return failure('Tracker did not return an issued token.', status);
        return this.saveToken({ name, username, token, status }, output);
      }
      const reply = result({ status, data: payload.data, page: payload.page });
      if (credentials.some((credential) => reply.content[0].text.includes(credential))) {
        return failure('Tracker response contains credentials.', status);
      }
      return reply;
    } catch {
      if (timeout.aborted) return failure('Tracker request timed out.');
      if (signal.aborted) return failure('Tracker request cancelled.');
      return failure('Tracker request failed. Check the arguments and CT_API_URL.');
    } finally {
      if (changesSession || output) this.changingCredentials = false;
      output?.close();
    }
  }

  private saveToken(issued: IssuedToken, output: TokenFile): CallToolResult {
    try {
      output.save(issued.token);
    } catch {
      this.pendingToken = issued;
      return this.recoveryRequired(issued);
    }
    this.pendingToken = undefined;
    const saved = { status: issued.status, data: { tokenFile: output.filename } };
    if (issued.name === 'changeUserToken' && !this.cookies) {
      const message =
        'Token rotated and saved, but session cookies are missing. Sign in with the saved token. Do not rotate again.';
      return result({ ...saved, message }, true);
    }
    return result(saved);
  }

  private recoveryRequired(issued: IssuedToken): CallToolResult {
    return failure(
      `Tracker issued a token but saving failed. Keep this process running, fix CT_SECRET_DIR and call ${issued.name} ` +
        'with the same arguments to retry only the local save.',
      issued.status
    );
  }
}
