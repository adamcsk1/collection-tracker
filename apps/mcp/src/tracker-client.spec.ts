import fs, {
  closeSync,
  fsyncSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_API_BODY_BYTES } from '@shared/constants/api-const';
import type { TrackerOperation } from './mcp-model';
import { TrackerClient } from './tracker-client';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    closeSync: vi.fn(actual.closeSync),
    fsyncSync: vi.fn(actual.fsyncSync),
    unlinkSync: vi.fn(actual.unlinkSync),
    writeSync: vi.fn(actual.writeSync),
  };
});

const apiUrl = 'https://tracker.test/media/api/v1/';
const profile: TrackerOperation = {
  name: 'getUserProfile',
  method: 'GET',
  path: '/users/me/profile',
  summary: 'Get profile',
  parameters: [],
  authenticated: true,
  responseTypes: ['application/json'],
};
const signal = new AbortController().signal;

describe('TrackerClient', () => {
  const request = vi.fn<typeof fetch>();
  let directory: string;
  let tokenFile: string;
  let client: TrackerClient;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', request.mockReset());
    directory = mkdtempSync(join(tmpdir(), 'tracker-mcp-'));
    tokenFile = join(directory, 'access.token');
    writeFileSync(tokenFile, 'test-access-token\n');
    client = new TrackerClient({ apiUrl, accessTokenFile: tokenFile });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    rmSync(directory, { recursive: true, force: true });
  });

  it.each([
    'file:///api/v1',
    'https://user:pass@tracker.test/api/v1',
    `${apiUrl}?key=value`,
    `${apiUrl}#`,
    'https://tracker.test',
  ])('rejects invalid API bases without echoing configuration', (invalid) => {
    expect(() => new TrackerClient({ apiUrl: invalid })).toThrow(
      /^CT_API_URL must be .*without credentials, query or fragment\.$/
    );
  });

  it('keeps the deployment prefix, encodes query values once and sends credentials only to protected requests', async () => {
    request.mockImplementation(async () => Response.json({ data: [] }));
    const search = {
      ...profile,
      name: 'searchItems',
      path: '/collection-items',
      parameters: ['tags', 'favorite', 'cursor'].map((name) => ({ name, in: 'query' as const, schema: {} })),
    };
    const cursor = 'a+b/=&?';
    await client.call(search, { tags: ['#cinema', '#film,TV'], favorite: false, cursor }, signal);
    await client.call({ ...profile, name: 'getHealth', path: '/health', authenticated: false }, {}, signal);
    await client.call({ ...profile, name: 'proxyImage', path: '/images/proxy', authenticated: false }, {}, signal);
    const [[url, options], [, health], [, image]] = request.mock.calls;
    expect(String(url)).toBe(
      `${apiUrl}collection-items?listFormat=repeated&tags=%23cinema&tags=%23film%2CTV&favorite=false&cursor=a%2Bb%2F%3D%26%3F`
    );
    expect(options?.redirect).toBe('error');
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer test-access-token');
    expect(new Headers(health?.headers).has('authorization')).toBe(false);
    expect(new Headers(image?.headers).get('authorization')).toBe('Bearer test-access-token');
  });

  it('sends an oversized search as one authenticated JSON read without GET-only list encoding', async () => {
    const filters = {
      tags: ['#red,blue', ...Array.from({ length: 70 }, (_, index) => `#${'日'.repeat(16)}${index}`)],
      genres: ['Drama, Film'],
      favorite: false,
      shared: 'mine',
      orderBy: 'alphabet',
      limit: 1,
      cursor: 'a'.repeat(5662),
    };
    const args = { ...filters, listFormat: 'repeated' };
    const operation = {
      ...profile,
      name: 'searchItems',
      path: '/collection-items',
      parameters: Object.keys(args).map((name) => ({ name, in: 'query' as const, schema: {} })),
    };
    const page = { limit: 1, hasMore: false, nextCursor: null };
    request.mockResolvedValueOnce(Response.json({ data: [], page }));

    const reply = await client.call(operation, args, signal);

    expect(request).toHaveBeenCalledTimes(1);
    const [url, options] = request.mock.calls[0];
    expect(String(url)).toBe(`${apiUrl}collection-items/search`);
    expect(options?.method).toBe('POST');
    expect(JSON.parse(String(options?.body))).toEqual(filters);
    expect(new Headers(options?.headers).get('content-type')).toBe('application/json');
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer test-access-token');
    expect(reply.structuredContent).toEqual({ status: 200, data: [], page });
  });

  it('moves oversized itemExists queries into one read-only JSON request with the original scope', async () => {
    const operation = {
      ...profile,
      name: 'itemExists',
      path: '/collection-items/exists',
      parameters: ['externalIdentitySource', 'externalIdentityId', 'externalIds', 'ownerShareCode', 'listType'].map(
        (name) => ({ name, in: 'query' as const, schema: {} })
      ),
    };
    const args = {
      externalIdentitySource: 'omdb',
      externalIdentityId: `catalog/${'日'.repeat(504)}`,
      ownerShareCode: 'owner',
      listType: 'tracking',
    };
    const externalIds = [{ source: 'omdb', id: `catalog/${'語'.repeat(504)}` }];
    request.mockImplementation(async () => Response.json({ data: { exists: true, hash: 'current' } }));
    await client.call(operation, { ...args, externalIds: '[]' }, signal);
    await client.call(operation, { ...args, externalIds: JSON.stringify(externalIds) }, signal);
    const invalid = await client.call(operation, { ...args, externalIds: '['.repeat(9000) }, signal);

    expect(invalid.isError).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
    const [[shortUrl, short], [longUrl, long]] = request.mock.calls;
    expect(short?.method).toBe('GET');
    expect(new URL(String(shortUrl)).searchParams.get('externalIds')).toBe('[]');
    expect(String(longUrl)).toBe(`${apiUrl}collection-items/exists`);
    expect(long?.method).toBe('POST');
    expect(JSON.parse(String(long?.body))).toEqual({ ...args, externalIds });
    expect(new Headers(long?.headers).get('content-type')).toBe('application/json');
    expect(new Headers(long?.headers).get('authorization')).toBe('Bearer test-access-token');
  });

  it('encodes a compound external identity as a single parameter without allowing traversal', async () => {
    const operation = { ...profile, path: '/collection-items/omdb/{externalIdentityId}/shares' };
    request.mockResolvedValueOnce(Response.json({ data: [] }));
    await client.call(operation, { externalIdentityId: 'catalog/123?edition=1#title' }, signal);
    expect(String(request.mock.calls[0][0])).toBe(
      `${apiUrl}collection-items/omdb/catalog%2F123%3Fedition%3D1%23title/shares`
    );
    for (const externalIdentityId of [
      '..',
      '../item',
      'catalog/../item',
      './item',
      'a/.',
      '/item',
      'a//b',
      'a\\b',
      'a/',
      'a\0b',
      '\ud800',
    ]) {
      expect((await client.call(operation, { externalIdentityId }, signal)).isError).toBe(true);
    }
    expect(request).toHaveBeenCalledOnce();
  });

  it('checks the write contract without credentials before each data mutation, including after a downgrade', async () => {
    const operation = { ...profile, name: 'updateTagManagement', method: 'POST', path: '/users/me/tags' };
    const headers = { 'X-Tracker-Write-Contract': '4' };
    request.mockResolvedValueOnce(new Response(null, { headers }));
    request.mockResolvedValueOnce(Response.json({ data: [] }));
    expect((await client.call(operation, { body: [] }, signal)).isError).toBe(false);
    for (const response of [
      new Response(null),
      new Response(null, { headers: { 'X-Tracker-Write-Contract': '3' } }),
      new Response(null, { status: 503, headers }),
    ]) {
      request.mockResolvedValueOnce(response);
      expect((await client.call(operation, { body: [] }, signal)).isError).toBe(true);
    }
    expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(['HEAD', 'POST', 'HEAD', 'HEAD', 'HEAD']);
    const [url, probe] = request.mock.calls[0];
    expect(String(url)).toBe(`${apiUrl}health`);
    expect(probe).toMatchObject({ redirect: 'error', cache: 'no-store' });
    expect(probe?.headers).toBeUndefined();
    expect(probe?.body).toBeUndefined();
    expect(new Headers(request.mock.calls[1][1]?.headers).get('authorization')).toBe('Bearer test-access-token');
    expect(new Headers(request.mock.calls[1][1]?.headers).get('content-type')).toBe(
      'application/vnd.collection-tracker.write-v4+json'
    );
  });

  it('does not send a write after cancellation or a throttled probe', async () => {
    const operation = { ...profile, name: 'deleteAllCompletedMovies', method: 'DELETE', responseTypes: [] };
    const controller = new AbortController();
    request.mockImplementationOnce(async () => {
      controller.abort();
      return new Response(null, { headers: { 'X-Tracker-Write-Contract': '4' } });
    });
    expect((await client.call(operation, {}, controller.signal)).isError).toBe(true);
    request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '8' } }));
    expect((await client.call(operation, {}, signal)).structuredContent).toEqual({ status: 429, retryAfter: '8' });
    expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(['HEAD', 'HEAD']);
  });

  it('rejects path traversal and missing credentials before sending a request', async () => {
    const avatar = { ...profile, name: 'getUserAvatar', path: '/users/{shareCode}/avatar' };
    for (const shareCode of ['..', '../me', 'me\\profile', 'owner/code']) {
      expect((await client.call(avatar, { shareCode }, signal)).isError).toBe(true);
    }
    rmSync(tokenFile);
    for (const name of ['getUserProfile', 'signIn', 'refreshAccessToken']) {
      expect((await client.call({ ...profile, name }, {}, signal)).isError).toBe(true);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it('sends a legacy user token only in the sign-in body and hides it in errors', async () => {
    const token = 'legacy test phrase';
    writeFileSync(tokenFile, token);
    const session = new TrackerClient({ apiUrl, userTokenFile: tokenFile });
    request.mockResolvedValueOnce(
      Response.json({ detail: token }, { status: 401, headers: { 'Content-Type': 'application/problem+json' } })
    );
    const signIn = { ...profile, name: 'signIn', path: '/auth/sign-in', method: 'POST', authenticated: false };
    const reply = await session.call(signIn, { body: { username: 'test' } }, signal);
    expect(reply.structuredContent).toEqual({ status: 401 });
    expect(request.mock.calls[0][1]?.body).toBe(JSON.stringify({ username: 'test', token }));
    expect(new Headers(request.mock.calls[0][1]?.headers).has('authorization')).toBe(false);
    expect(JSON.stringify(reply)).not.toContain(token);
  });

  it('requires private storage before issuing or rotating credentials', async () => {
    for (const name of ['signUp', 'createAccessToken', 'changeUserToken']) {
      const reply = await client.call({ ...profile, name }, {}, signal);
      expect(reply.structuredContent).toMatchObject({ message: expect.stringContaining('CT_SECRET_DIR') });
    }
    expect(request).not.toHaveBeenCalled();
  });

  it('stops before dispatch if flushing the reservation fails and removes the placeholder', async () => {
    const issuer = new TrackerClient({ apiUrl, accessTokenFile: tokenFile, secretDirectory: directory });
    vi.mocked(fsyncSync).mockImplementationOnce(() => {
      throw new Error(`ENOSPC: ${directory}`);
    });
    const reply = await issuer.call({ ...profile, name: 'changeUserToken', method: 'PUT' }, {}, signal);
    expect(reply.isError).toBe(true);
    expect(JSON.stringify(reply)).not.toContain('tracker-mcp-');
    expect(request).not.toHaveBeenCalled();
    expect(readdirSync(directory)).toEqual(['access.token']);
  });

  it('recovers a short write only for the original sign-up without repeating the mutation', async () => {
    const issuer = new TrackerClient({ apiUrl, secretDirectory: directory });
    const signUp = { ...profile, name: 'signUp', method: 'POST', authenticated: false };
    const args = { body: { username: 'reader' } };
    request.mockResolvedValueOnce(Response.json({ data: { token: 'issued-once' } }));
    vi.mocked(writeSync).mockReturnValueOnce(1);
    const issuing = issuer.call(signUp, args, signal);
    expect((await issuer.call(signUp, args, signal)).isError).toBe(true);
    const failed = await issuing;
    expect(failed.isError).toBe(true);
    expect(failed.structuredContent).toMatchObject({ status: 200, message: expect.stringContaining('signUp') });
    expect(JSON.stringify(failed)).not.toContain('issued-once');
    expect(readdirSync(directory)).toEqual(['access.token']);
    const cancelled = await issuer.call(signUp, args, AbortSignal.abort());
    expect(cancelled.structuredContent).toEqual({ message: 'Tracker request cancelled.' });
    expect((await issuer.call(signUp, { body: { username: 'someone-else' } }, signal)).isError).toBe(true);
    expect((await issuer.call({ ...profile, name: 'changeUserToken' }, {}, signal)).isError).toBe(true);
    vi.mocked(fsyncSync).mockImplementationOnce(() => {
      throw new Error('Still out of space');
    });
    expect((await issuer.call(signUp, args, signal)).isError).toBe(true);
    const recovered = await issuer.call(signUp, args, signal);
    expect(recovered.isError).toBe(false);
    expect(JSON.stringify(recovered)).not.toContain('issued-once');
    const filename = readdirSync(directory).find((name) => name.startsWith('signUp-'));
    expect(recovered.structuredContent).toEqual({ status: 200, data: { tokenFile: filename } });
    expect(readFileSync(join(directory, filename!), 'utf8')).toBe('issued-once');
    expect(request).toHaveBeenCalledOnce();
  });

  it('recovers a failed final flush without rotating again or losing the replacement session', async () => {
    const issuer = new TrackerClient({ apiUrl, accessTokenFile: tokenFile, secretDirectory: directory });
    const rotation = { ...profile, name: 'changeUserToken', method: 'PUT' };
    request.mockImplementationOnce(async () => {
      vi.mocked(fsyncSync).mockImplementationOnce(() => {
        throw new Error(`EIO: ${directory}`);
      });
      const headers = new Headers();
      headers.append('Set-Cookie', 'CT.Token=new-access');
      headers.append('Set-Cookie', 'CT.RefreshToken=new-refresh');
      return Response.json({ data: { newToken: 'rotated-token' } }, { headers });
    });
    const failed = await issuer.call(rotation, {}, signal);
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed)).not.toMatch(/tracker-mcp-|rotated-token/);
    const recovered = await issuer.call(rotation, {}, signal);
    expect(recovered.isError).toBe(false);
    expect(request).toHaveBeenCalledOnce();
    const filename = readdirSync(directory).find((name) => name.startsWith('changeUserToken-'));
    expect(readFileSync(join(directory, filename!), 'utf8')).toBe('rotated-token');
    request.mockResolvedValueOnce(Response.json({ data: {} }));
    await issuer.call(profile, {}, signal);
    expect(new Headers(request.mock.calls[1][1]?.headers).get('cookie')).toBe('CT.Token=new-access');
  });

  it('saves a mixed-case JSON rotation once without exposing the token', async () => {
    const issuer = new TrackerClient({ apiUrl, accessTokenFile: tokenFile, secretDirectory: directory });
    const headers = new Headers({ 'Content-Type': 'Application/JSON; charset=utf-8' });
    headers.append('Set-Cookie', 'CT.Token=new-access');
    headers.append('Set-Cookie', 'CT.RefreshToken=new-refresh');
    request.mockResolvedValueOnce(Response.json({ data: { newToken: 'rotated-token' } }, { headers }));
    const reply = await issuer.call({ ...profile, name: 'changeUserToken', method: 'PUT' }, {}, signal);
    expect(reply.isError).toBe(false);
    const files = readdirSync(directory).filter((name) => name.startsWith('changeUserToken-'));
    expect(files).toHaveLength(1);
    expect(readFileSync(join(directory, files[0]), 'utf8')).toBe('rotated-token');
    expect(reply.structuredContent).toEqual({ status: 200, data: { tokenFile: files[0] } });
    expect(JSON.stringify(reply)).not.toContain('rotated-token');
    expect(request).toHaveBeenCalledOnce();
  });

  it('saves a rotated token but requires sign-in when the replacement session is incomplete', async () => {
    const issuer = new TrackerClient({ apiUrl, accessTokenFile: tokenFile, secretDirectory: directory });
    request.mockResolvedValueOnce(
      Response.json({ data: { newToken: 'rotated-token' } }, { headers: { 'Set-Cookie': 'CT.Token=partial' } })
    );
    const reply = await issuer.call({ ...profile, name: 'changeUserToken', method: 'PUT' }, {}, signal);
    const filename = readdirSync(directory).find((name) => name.startsWith('changeUserToken-'));
    expect(reply.isError).toBe(true);
    expect(reply.structuredContent).toMatchObject({
      status: 200,
      data: { tokenFile: filename },
      message: expect.stringContaining('Sign in'),
    });
    expect(JSON.stringify(reply)).not.toMatch(/rotated-token|partial|tracker-mcp-/);
    expect(readFileSync(join(directory, filename!), 'utf8')).toBe('rotated-token');
    request.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await issuer.call(profile, {}, signal);
    const headers = new Headers(request.mock.calls[1][1]?.headers);
    expect(headers.has('authorization')).toBe(false);
    expect(headers.has('cookie')).toBe(false);
  });

  it('does not replace HTTP errors with private paths when both cleanup steps fail', async () => {
    const issuer = new TrackerClient({ apiUrl, accessTokenFile: tokenFile, secretDirectory: directory });
    vi.mocked(closeSync).mockImplementationOnce((descriptor) => {
      fs.closeSync(descriptor);
      throw new Error(`close: ${directory}`);
    });
    vi.mocked(unlinkSync).mockImplementationOnce(() => {
      throw new Error(`unlink: ${directory}`);
    });
    request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '10' } }));
    const reply = await issuer.call({ ...profile, name: 'createAccessToken', method: 'POST' }, {}, signal);
    expect(reply.isError).toBe(true);
    expect(reply.structuredContent).toEqual({ status: 429, retryAfter: '10' });
    expect(JSON.stringify(reply)).not.toContain('tracker-mcp-');
    expect(unlinkSync).toHaveBeenCalledOnce();
  });

  it('times out a stalled rotation once and releases its unused token file', async () => {
    const issuer = new TrackerClient({ apiUrl, accessTokenFile: tokenFile, secretDirectory: directory });
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
    request.mockImplementationOnce(async (_url, options) => {
      deadline.abort();
      options?.signal?.throwIfAborted();
      return Response.json({ data: { newToken: 'late-token' } });
    });
    const reply = await issuer.call({ ...profile, name: 'changeUserToken', method: 'PUT' }, {}, signal);
    expect(timeout).toHaveBeenCalledWith(300_000);
    expect(reply.isError).toBe(true);
    expect(reply.structuredContent).toMatchObject({ message: 'Tracker request timed out.' });
    expect(request).toHaveBeenCalledOnce();
    expect(readdirSync(directory)).toEqual(['access.token']);
  });

  it('finishes saving an issued token after cancellation and never returns its value or absolute path', async () => {
    const controller = new AbortController();
    const issuer = new TrackerClient({ apiUrl, accessTokenFile: tokenFile, secretDirectory: directory });
    request.mockImplementation(async (_url, options) => {
      controller.abort();
      options?.signal?.throwIfAborted();
      return Response.json({ data: { accessToken: 'issued-once' } });
    });
    const reply = await issuer.call({ ...profile, name: 'createAccessToken', method: 'POST' }, {}, controller.signal);
    expect(reply.isError).toBe(false);
    expect(JSON.stringify(reply)).not.toContain('issued-once');
    expect(JSON.stringify(reply)).not.toContain('tracker-mcp-');
    const filename = readdirSync(directory).find((name) => name.startsWith('createAccessToken-'));
    expect(filename).toBeDefined();
    expect(readFileSync(join(directory, filename!), 'utf8')).toBe('issued-once');
  });

  it('preserves session state across throttling, refreshes explicitly and never falls back to a different account', async () => {
    const session = new TrackerClient({ apiUrl, userTokenFile: tokenFile, accessTokenFile: tokenFile });
    const signIn = {
      ...profile,
      name: 'signIn',
      path: '/auth/sign-in',
      method: 'POST',
      authenticated: false,
      responseTypes: [],
    };
    const refresh = { ...signIn, name: 'refreshAccessToken' };
    const headers = new Headers();
    headers.append('Set-Cookie', 'CT.Token=access%2B1; HttpOnly');
    headers.append('Set-Cookie', 'CT.RefreshToken=header.payload.signature.cookie%3D1; HttpOnly');
    headers.append('Set-Cookie', 'unrelated=value; Path=/');
    request.mockResolvedValueOnce(new Response(null, { status: 204, headers }));
    const signingIn = session.call(signIn, { body: { username: 'test' } }, signal);
    expect((await session.call(profile, {}, signal)).isError).toBe(true);
    expect((await signingIn).isError).toBe(false);
    request.mockResolvedValueOnce(
      Response.json(
        { detail: 'Reflected header.payload.signature' },
        { status: 429, headers: { 'Content-Type': 'application/problem+json', 'Retry-After': '10' } }
      )
    );
    expect((await session.call(refresh, {}, signal)).structuredContent).toEqual({ status: 429, retryAfter: '10' });
    request.mockResolvedValueOnce(new Response(null, { status: 204, headers: { 'Set-Cookie': 'CT.Token=access2' } }));
    await session.call(refresh, {}, signal);
    request.mockResolvedValueOnce(Response.json({ data: {} }));
    await session.call(profile, {}, signal);
    request.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await session.call({ ...signIn, name: 'logout', method: 'DELETE', authenticated: true }, {}, signal);
    request.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await session.call(profile, {}, signal);
    const sent = request.mock.calls.map(([, options]) => new Headers(options?.headers));
    expect(sent.map((headers) => headers.get('cookie'))).toEqual([
      null,
      'CT.RefreshToken=header.payload.signature.cookie%3D1',
      'CT.RefreshToken=header.payload.signature.cookie%3D1',
      'CT.Token=access2',
      'CT.Token=access2; CT.RefreshToken=header.payload.signature.cookie%3D1',
      null,
    ]);
    expect(sent.every((headers) => !headers.has('authorization'))).toBe(true);
  });

  it('keeps status and safe problem fields without exposing reflected secrets or retrying mutations', async () => {
    request.mockResolvedValueOnce(new Response(null, { headers: { 'X-Tracker-Write-Contract': '4' } }));
    request.mockResolvedValueOnce(
      Response.json(
        {
          type: 'about:blank',
          title: 'Forbidden',
          detail: 'Bearer test-access-token',
          code: 'HTTP_403',
          debug: 'private',
        },
        { status: 403, headers: { 'Content-Type': 'Application/Problem+JSON; charset=utf-8' } }
      )
    );
    const reply = await client.call(
      { ...profile, name: 'deleteUser', method: 'DELETE', responseTypes: [] },
      {},
      signal
    );
    expect(reply.isError).toBe(true);
    expect(reply.structuredContent).toEqual({ status: 403, type: 'about:blank', title: 'Forbidden', code: 'HTTP_403' });
    expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(['HEAD', 'DELETE']);
    request.mockResolvedValueOnce(
      new Response('{"data":{"echo":"test\\u002daccess-token"}}', { headers: { 'Content-Type': 'application/json' } })
    );
    const reflected = await client.call(profile, {}, signal);
    expect(reflected.isError).toBe(true);
    expect(JSON.stringify(reflected)).not.toContain('test-access-token');
    request.mockResolvedValueOnce(new Response('test-access-token', { headers: { 'Content-Type': 'image/png' } }));
    const image = await client.call({ ...profile, name: 'proxyImage', responseTypes: ['image/png'] }, {}, signal);
    expect(image.isError).toBe(true);
    expect(image.content[0].type).toBe('text');
  });

  it.each(['Image/JPEG; charset=binary', 'image/JPEG'])(
    'normalizes %s before checking the image allowlist',
    async (contentType) => {
      request.mockResolvedValueOnce(new Response('jpeg', { headers: { 'Content-Type': contentType } }));
      const image = await client.call({ ...profile, name: 'proxyImage', responseTypes: ['image/jpeg'] }, {}, signal);
      expect(image.content).toEqual([
        { type: 'image', mimeType: 'image/jpeg', data: Buffer.from('jpeg').toString('base64') },
      ]);
      expect(image.structuredContent).toEqual({ status: 200, mimeType: 'image/jpeg' });
    }
  );

  it('rejects malformed or mislabeled responses without forwarding raw upstream data', async () => {
    for (const response of [
      new Response('private'),
      new Response('private', { headers: { 'content-type': 'application/json' } }),
      Response.json({ token: 'private' }),
      new Response(null, { status: 204 }),
    ]) {
      request.mockResolvedValueOnce(response);
      const reply = await client.call(profile, {}, signal);
      expect(reply.isError).toBe(true);
      expect(JSON.stringify(reply)).not.toContain('private');
    }
  });

  it('cancels oversized streams even without a content length', async () => {
    const cancel = vi.fn();
    const chunk = new Uint8Array(1024 * 1024);
    const stream = new ReadableStream({ pull: (controller) => controller.enqueue(chunk), cancel });
    request.mockResolvedValueOnce(new Response(stream, { headers: { 'content-type': 'application/json' } }));
    const reply = await client.call(profile, {}, signal);
    expect(reply.structuredContent).toMatchObject({ status: 200, message: expect.stringContaining('50 MiB') });
    expect(cancel).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce(
      Response.json({ data: [] }, { headers: { 'content-length': String(MAX_API_BODY_BYTES + 1) } })
    );
    expect((await client.call(profile, {}, signal)).isError).toBe(true);
  });
});
