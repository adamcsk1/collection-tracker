import './test-setup';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import { addFormats } from '@modelcontextprotocol/server/validators/ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import fastify from 'fastify';
import { load } from 'js-yaml';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import sharp from 'sharp';
import { afterEach, expect, it, vi } from 'vitest';
import { MAX_API_BODY_BYTES } from '@shared/constants/api-const';
import { PHOTO_IMPORT_MAX_BYTES } from '@shared/constants/photo-import-const';
import { registerAllApis } from '../src/apis';
import { hashText } from '../src/core/crypto';
import { getDatabase } from '../src/core/database/database';
import { deleteCollectionItemByExternalId } from '../src/core/database/repositories/collection';
import { deleteShare } from '../src/core/database/repositories/share-repository';
import { replaceTrackingSeasonsByExternalId } from '../src/core/database/repositories/tracking-season-repository';
import { replaceCompletedEpisodesByExternalId } from '../src/core/database/repositories/series-completed-episodes-repository';
import { insertUser } from '../src/core/database/repositories/user-repository';
import { setAvailableExternalMetadataProviders } from '../src/core/external-metadata/external-metadata-provider-factory';
import { fetchAndCacheImage } from '../src/core/image/image-proxy';
import * as logger from '../src/core/logger';
import { SERVER_MAX_PARAM_LENGTH } from '../src/core/main-const';
import { apiResponseHook } from '../src/core/utils/api-response-util';
import { metadataServiceItem, metadataServiceResponse } from './mocks/metadata-service-response-mock';

vi.mock('../src/core/background/background', () => ({
  warmBackgroundImages: async () => undefined,
  getCachedBackgroundImageUrls: async () => ['https://images.test/poster.png'],
  isBackgroundImageUrl: () => true,
}));
vi.mock('../src/core/image/image-proxy', () => ({
  getCachedImage: async () => ({ contentType: 'Image/PNG; charset=binary', buffer: Buffer.from('cached') }),
  fetchAndCacheImage: vi.fn(async () => true),
  fetchAndCacheImageWithDetails: vi.fn(),
}));
vi.mock('../src/core/ollama/ollama', () => ({
  getOllamaConfig: () => ({ model: 'test' }),
  validateOllamaConnection: async () => undefined,
  createOllamaClient: vi.fn(),
}));
vi.mock('../src/core/ollama/ollama-vision', () => ({
  getVisionAvailability: async () => ({ available: true, reason: 'available' }),
  recognizePhoto: async () => ({ titles: [{ title: 'Test', year: null, contributor: null }] }),
  VisionError: Error,
}));

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected object');
  return value as Record<string, unknown>;
};

const array = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) throw new Error('Expected array');
  return value;
};

const apiOperations = () => {
  const document = record(load(readFileSync('apps/server/public/server-api.yaml', 'utf8')));
  const validator = addFormats(new Ajv2020({ strict: false, multipleOfPrecision: 9 }));
  validator.addSchema(document, 'tracker');
  const responsePointers = new Map<string, string>();
  const writeRoutes = new Set<string>();
  const exceptions = [
    'createAccessToken',
    'changeUserToken',
    'searchItemsByFilters',
    'getMatchedItems',
    'itemExistsByIdentities',
    'proxyAiQuery',
    'recognizePhoto',
  ];
  const operations = new Map<string, { route: string; fields: string[]; required: string[]; status: number }>();
  for (const [path, methods] of Object.entries(record(document.paths))) {
    for (const [method, definition] of Object.entries(record(methods))) {
      const operation = record(definition);
      const parameters = array(operation.parameters ?? []).map(record);
      const fields = parameters.map((parameter) => String(parameter.name));
      const required = parameters.filter((parameter) => parameter.required).map((parameter) => String(parameter.name));
      if (operation.requestBody) {
        fields.push('body');
        if (record(operation.requestBody).required) required.push('body');
      }
      const route = `${method.toUpperCase()} /api/v1${path}`;
      const responses = record(operation.responses);
      if (method !== 'get' && !path.startsWith('/auth/') && !exceptions.includes(String(operation.operationId))) {
        writeRoutes.add(route);
        if (!responses['415']) throw new Error(`Missing unsupported write version response: ${route}`);
        if (operation.requestBody) {
          const content = record(record(operation.requestBody).content);
          if (!content[writeMediaType]) throw new Error(`Missing write media type: ${route}`);
        }
      }
      for (const [status, response] of Object.entries(responses)) {
        const pointer = record(response).$ref ?? `#/paths/${path.replaceAll('/', '~1')}/${method}/responses/${status}`;
        responsePointers.set(`${route} ${status}`, `tracker${pointer}`);
      }
      operations.set(String(operation.operationId), {
        route,
        fields,
        required,
        status: Number(Object.keys(responses).find((code) => code.startsWith('2'))),
      });
    }
  }
  const validateResponse = (route: string, status: number, mediaType: string, body: unknown) => {
    const pointer = responsePointers.get(`${route} ${status}`);
    const validate = validator.getSchema(`${pointer}/content/${mediaType.replaceAll('/', '~1')}/schema`);
    if (!validate) return `${route} ${status}: missing ${mediaType} schema`;
    if (!validate(body)) return `${route} ${status}: ${validator.errorsText(validate.errors)}`;
  };
  return { operations, validateResponse, writeRoutes };
};

const writeMediaType = 'application/vnd.collection-tracker.write-v4+json';
const { operations, validateResponse, writeRoutes } = apiOperations();

it('detects missing fields in success and problem responses without printing their contents', () => {
  const route = 'GET /api/v1/ai/availability';
  expect(validateResponse(route, 200, 'application/json', { data: {} })).toContain('aiAvailable');
  expect(validateResponse(route, 401, 'application/problem+json', {})).toContain('type');
  expect(validateResponse(route, 200, 'application/problem+json', {})).toContain('missing');
  expect(
    validateResponse('GET /api/v1/users/me/settings', 200, 'application/json', {
      data: { collectionFeaturePreferences: { books: true, upNext: true, wishlist: true, tracking: true } },
    })
  ).toContain('music');
});

const startClient = (apiUrl: string, directory: string, accessTokenFile?: string) => {
  const processHandle = spawn(process.execPath, ['bootstrap.cjs'], {
    cwd: directory,
    env: {
      SystemRoot: process.env.SystemRoot,
      CT_API_URL: apiUrl,
      CT_ACCESS_TOKEN_FILE: accessTokenFile,
      CT_USER_TOKEN_FILE: join(directory, 'login.token'),
      CT_SECRET_DIR: directory,
    },
  });
  const lines = createInterface({ input: processHandle.stdout })[Symbol.asyncIterator]();
  const closed = once(processHandle, 'close');
  let nextId = 0;
  const send = (method: string, params: object, id?: number) =>
    processHandle.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params, id })}\n`);
  const request = async (method: string, params: object) => {
    const id = ++nextId;
    send(method, params, id);
    const line = await lines.next();
    if (line.done) throw new Error(`MCP exited before replying to ${method}`);
    const reply = record(JSON.parse(line.value));
    expect(reply.id).toBe(id);
    expect(reply.error).toBeUndefined();
    return record(reply.result);
  };
  return {
    async listTools() {
      await request('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'tracker-contract-test', version: '1' },
      });
      send('notifications/initialized', {});
      return array((await request('tools/list', {})).tools).map(record);
    },
    request,
    async close() {
      processHandle.stdin.end();
      await closed;
    },
  };
};

const movie = {
  image: 'https://images.test/poster.png',
  title: 'Movie',
  genre: ['Drama'],
  IMDbId: 'tt0000001',
  externalProvider: 'omdb',
  externalItemId: 'tt0000001',
  tags: ['#cinema'],
  year: '2026',
  plannedYear: 2026,
  rate: '',
  rottenTomatoesRate: '',
  metacriticRate: '',
  userRate: 8.2,
  actors: '',
  plot: '',
  contentType: 'movie',
  favorite: true,
};

const metadataResponse = async (input: string | URL) => {
  const url = new URL(input);
  const item = {
    providerItemId: url.pathname.endsWith('/search') ? 'tt0000003' : url.pathname.split('/').at(-1),
    title: 'Imported',
    contentType: 'movie',
    year: '2026',
    actors: '',
    plot: '',
    poster: movie.image,
    genres: [],
    ratings: [],
  };
  if (url.pathname.endsWith('/seasons')) return Response.json({ data: { seasons: [{ season: 1, episodes: 2 }] } });
  if (url.pathname.endsWith('/search')) return Response.json({ data: { results: [item] } });
  return Response.json({ data: item });
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('blocks writes on legacy servers and never retries missing scoped routes as broader deletes', async () => {
  const legacy = fastify();
  let advertisedVersion: string | undefined;
  const writes: string[] = [];
  legacy.get('/api/v1/health', async (_request, response) => {
    if (advertisedVersion) response.header('X-Tracker-Write-Contract', advertisedVersion);
    return { data: { status: 'ok' } };
  });
  legacy.addHook('onRequest', async (request) => {
    if (request.method !== 'HEAD' && request.method !== 'GET') writes.push(request.url);
  });
  for (const path of ['tracking', ':provider/:id', ':provider/:id/tracking/completed']) {
    legacy.delete(`/api/v1/collection-items/${path}`, async (_request, response) => response.code(204).send());
  }
  legacy.delete('/api/v1/collection-items/tracking/completed-movies', async () => ({ data: { changedCount: 2 } }));
  legacy.post('/api/v1/collection-items/actions/mark-series-uncompleted', async () => ({ data: { changedCount: 3 } }));
  legacy.post('/api/v1/collection-items/:provider/:id/tracking', async () => ({ data: {} }));
  legacy.put('/api/v1/collection-items/:provider/:id/tracking/seasons', async () => ({ data: {} }));
  legacy.post('/api/v1/collection-items/:provider/:id/tracking/seasons/refresh', async () => ({
    data: { seasons: [] },
  }));
  legacy.post('/api/v1/users/me/imports', async () => ({ data: {} }));
  legacy.post('/api/v1/users/me/tags', async () => ({ data: [] }));
  const address = await legacy.listen({ host: '127.0.0.1', port: 0 });
  const directory = mkdtempSync(join(tmpdir(), 'tracker-mcp-legacy-'));
  copyFileSync('dist/apps/mcp/bootstrap.cjs', join(directory, 'bootstrap.cjs'));
  const client = startClient(`${address}/api/v1`, directory);
  try {
    await client.listTools();
    const identity = { externalIdentitySource: 'omdb', externalIdentityId: 'tt1000011' };
    const backup = {
      type: 'collection-tracker-export',
      version: 11,
      userSettings: {},
      collectionItems: [],
      tagManagement: [],
      trackingData: {},
    };
    const tag = {
      tag: '#new',
      color: null,
      weight: 1,
      useForImageBadge: false,
      useForTextColor: false,
      useForImageBorder: false,
    };
    expect((await client.request('tools/call', { name: 'getHealth', arguments: {} })).isError).not.toBe(true);
    const unsafeOnLegacy = [
      ['deleteCompletedTrackingItemByExternalId', { ...identity, hash: 'hash' }],
      ['updateTrackingSeasonsByExternalId', { ...identity, body: { hash: 'hash', seasons: [] } }],
      ['deleteAllCompletedMovies', {}],
      ['markAllSeriesAsUncompleted', {}],
      ['addTrackingItemByExternalId', identity],
      ['addTrackingItemByExternalId', { ...identity, completeSeries: true }],
      ['refreshTrackingSeasonsByExternalId', identity],
      ['importUserExport', { body: backup }],
      ['updateTagManagement', { body: [tag, tag] }],
    ] as const;
    for (const [name, args] of unsafeOnLegacy) {
      const reply = await client.request('tools/call', { name, arguments: args });
      expect(reply.isError, name).toBe(true);
      expect(reply.structuredContent, name).toMatchObject({ message: expect.stringContaining('write contract') });
    }
    for (const version of ['1', '2', '3']) {
      advertisedVersion = version;
      const unsafeCopy = await client.request('tools/call', {
        name: 'addTrackingItemByExternalId',
        arguments: { ...identity, completeSeries: true },
      });
      expect(unsafeCopy.isError).toBe(true);
      expect(unsafeCopy.structuredContent).toMatchObject({ message: expect.stringContaining('write contract') });
    }
    expect(writes).toEqual([]);
    // A rolling deployment can route the probe to a new server and the write to an old one.
    advertisedVersion = '4';
    for (const [name, args] of unsafeOnLegacy) {
      const reply = await client.request('tools/call', { name, arguments: args });
      expect(reply.isError, name).toBe(true);
      expect(reply.structuredContent, name).toEqual({ status: 415 });
    }
    expect(writes.splice(0)).toHaveLength(unsafeOnLegacy.length);
    const target = {
      ...identity,
      sourceExternalProvider: 'omdb',
      sourceExternalItemId: 'tt1000012',
      sourceOwnerShareCode: 'owner',
    };
    for (const [name, args] of [
      ['deleteAllTrackedSeries', {}],
      ['deleteTrackingItemFromSource', { ...target, hash: 'hash' }],
      ['deleteCompletedTrackingItemFromSource', { ...target, hash: 'hash' }],
    ] as const) {
      const reply = await client.request('tools/call', { name, arguments: args });
      expect(reply.isError, name).toBe(true);
      expect(reply.structuredContent, name).toEqual({ status: 404 });
    }
    expect(writes.map((url) => url.split('?')[0])).toEqual([
      '/api/v1/collection-items/tracking/series/all',
      '/api/v1/collection-items/omdb/tt1000011/tracking/from-source',
      '/api/v1/collection-items/omdb/tt1000011/tracking/completed/from-source',
    ]);
  } finally {
    await client.close();
    await legacy.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

// Hundreds of sequential calls and large backup round trips share one disposable Tracker and one timeout.
it('discovers and successfully invokes every OpenAPI operation over stdio', { timeout: 120_000 }, async () => {
  vi.stubEnv('JWT_SECRET', 'mcp-contract-test-jwt');
  vi.stubEnv('COOKIE_SECRET', 'mcp-contract-test-cookies');
  vi.stubEnv('SALT', 'mcp-contract-test-salt');
  vi.stubEnv('DISABLE_REGISTRATION', '0');
  vi.stubEnv('USER_LIMIT', '5');
  vi.stubEnv('HEALTH_RATE_LIMIT', '1000');
  vi.stubEnv('REFRESH_RATE_LIMIT', '1');
  vi.stubGlobal('fetch', metadataResponse);

  const app = fastify({ bodyLimit: MAX_API_BODY_BYTES, routerOptions: { maxParamLength: SERVER_MAX_PARAM_LENGTH } });
  const routes: { route: string; versioned: boolean }[] = [];
  const responseErrors: string[] = [];
  app.addHook('onSend', apiResponseHook);
  // Validate the actual HTTP envelope before MCP replaces one-time credentials with filenames.
  app.addHook('onSend', (request, response, payload, done) => {
    if (request.method === 'HEAD') {
      expect(request.url).toBe('/api/v1/health');
      expect(request.headers.authorization).toBeUndefined();
      expect(request.headers.cookie).toBeUndefined();
      expect(response.getHeader('X-Tracker-Write-Contract')).toBe('4');
      return done(null, payload);
    }
    const route = `${request.method} ${request.routeOptions.url?.replace(/:([^/]+)/g, '{$1}')}`;
    routes.push({ route, versioned: request.headers['content-type'] === writeMediaType });
    const mediaType = String(response.getHeader('content-type')).split(';')[0].trim().toLowerCase();
    if (response.statusCode !== 204 && !mediaType.startsWith('image/')) {
      const body: unknown = typeof payload === 'string' ? JSON.parse(payload) : undefined;
      const error = validateResponse(route, response.statusCode, mediaType, body);
      if (error) responseErrors.push(error);
    }
    done(null, payload);
  });
  await app.register(fastifyCookie, { secret: process.env.COOKIE_SECRET });
  // All sessions share one loopback address. Exercise 429s with the separate refresh limit.
  await app.register(fastifyRateLimit, { max: 1_000, timeWindow: '1 minute' });
  registerAllApis(app);
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const directory = mkdtempSync(join(tmpdir(), 'tracker-mcp-'));
  // Launch the copied bundle so Node cannot resolve missing dependencies from the workspace.
  copyFileSync('dist/apps/mcp/bootstrap.cjs', join(directory, 'bootstrap.cjs'));
  const client = startClient(`${address}/api/v1/`, directory);
  const friendClient = startClient(`${address}/api/v1/`, directory);
  const covered = new Set<string>();

  const callAs =
    (caller: typeof client) =>
    async (name: string, args: object = {}, errorStatus?: number) => {
      routes.length = 0;
      const reply = await caller.request('tools/call', { name, arguments: args });
      const route = operations.get(name)!.route;
      expect(routes.splice(0), `${name}: ${reply.isError ? JSON.stringify(reply.content) : 'wrong route'}`).toEqual([
        { route, versioned: writeRoutes.has(route) },
      ]);
      const response = record(reply.structuredContent);
      if (errorStatus) {
        expect(reply.isError, name).toBe(true);
        expect(response, name).toMatchObject({ status: errorStatus, code: `HTTP_${errorStatus}` });
      } else {
        expect(reply.isError, `${name}: ${response.title}`).not.toBe(true);
        expect(response.status, name).toBe(operations.get(name)?.status);
        covered.add(name);
      }
      return {
        data: response.data,
        page: response.page,
        retryAfter: response.retryAfter,
        content: array(reply.content),
      };
    };
  const call = callAs(client);
  const friendCall = callAs(friendClient);
  const trackerHash = async (target: object) =>
    record((await call('itemExists', { ...target, listType: 'tracking' })).data).hash;

  const rejectInput = async (name: string, args: object) => {
    routes.length = 0;
    const reply = await client.request('tools/call', { name, arguments: args });
    expect(reply.isError, name).toBe(true);
    expect(routes, name).toEqual([]);
    return reply;
  };

  const issuedToken = async (name: string, args?: object) => {
    const response = await call(name, args);
    const filename = String(record(response.data).tokenFile);
    expect(filename).toMatch(/^[a-zA-Z]+-[\da-f-]+\.token$/);
    const path = join(directory, filename);
    const token = readFileSync(path, 'utf8');
    expect(token.length).toBeGreaterThan(20);
    expect(JSON.stringify(response).includes(token)).toBe(false);
    return { path, token };
  };

  try {
    const tools = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...operations.keys()].sort());
    for (const tool of tools) {
      const name = String(tool.name);
      const input = record(tool.inputSchema);
      const expected = operations.get(name);
      expect(Object.keys(record(input.properties)).sort(), name).toEqual(expected?.fields.sort());
      expect(array(input.required ?? []).sort(), name).toEqual(expected?.required.sort());
      expect(JSON.stringify(input), name).not.toContain('#/components/');
      if (expected?.route.startsWith('DELETE ')) {
        expect(tool.annotations, name).toMatchObject({ readOnlyHint: false, destructiveHint: true });
      }
      if (expected?.route.startsWith('GET ')) {
        expect(tool.annotations, name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      }
    }
    const findTool = (name: string) => tools.find((tool) => tool.name === name);
    expect(findTool('importUserExport')?.annotations).toMatchObject({ destructiveHint: true });
    expect(findTool('updateTagManagement')?.annotations).toMatchObject({ destructiveHint: true });
    expect(findTool('updateTagManagement')?.description).toContain('Omitted configurations are deleted');
    expect(findTool('deleteTrackingSeasonsByExternalId')?.description).toContain('completed episodes');
    expect(findTool('deleteTrackingSeasonsByExternalId')?.description).toContain('completion date');
    expect(findTool('refreshTrackingSeasonsByExternalId')?.description).toContain('partial metadata');
    expect(findTool('getMatchedItems')?.annotations).toMatchObject({ readOnlyHint: true });
    expect(findTool('searchItemsByFilters')?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(findTool('itemExistsByIdentities')?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
    });
    expect(findTool('addTrackingItemByExternalId')?.annotations).toMatchObject({ destructiveHint: true });
    expect(JSON.stringify(findTool('signIn')?.inputSchema)).not.toContain('"token"');
    await rejectInput('searchItems', { limit: 101 });
    await rejectInput('searchItemsByFilters', { body: { limit: '1' } });
    await rejectInput('searchItemsByFilters', { body: { tags: Array(101).fill('#tag') } });
    await rejectInput('searchItemsByFilters', { body: { activityYear: 2026 } });
    await rejectInput('searchItemsByFilters', {
      body: { activityStatus: 'planned', activityYear: 2026, activityMonth: 1 },
    });
    await rejectInput('searchItemsByFilters', { body: { listFormat: 'repeated' } });
    await rejectInput('createItem', { body: { ...movie, userRate: 8.25 } });
    await rejectInput('createItem', { body: { ...movie, title: 'x'.repeat(1025) } });
    await rejectInput('createItem', {
      body: { ...movie, tags: Array.from({ length: 101 }, (_, index) => `#${index}`) },
    });
    await rejectInput('createItem', { body: { ...movie, targetOwnerShareCode: ' ' } });
    await rejectInput('markAllSeriesAsUncompleted', { ownerShareCode: ' ' });
    await rejectInput('refreshImages', { ownerShareCode: ['other', 'other'] });
    await rejectInput('addTrackingItemByExternalId', {
      externalIdentitySource: 'omdb',
      externalIdentityId: movie.IMDbId,
      sourceListType: 'wishlist',
    });
    await rejectInput('deleteItemByExternalId', { externalIdentitySource: 'omdb', externalIdentityId: movie.IMDbId });
    await call('getHealth');
    await call('getUserProfile', {}, 401);
    await call('searchItemsByFilters', { body: {} }, 401);
    const account = { body: { username: 'mcp-test' } };
    const signup = await issuedToken('signUp', account);
    await call('signUp', account, 409);
    expect(readdirSync(directory).sort()).toEqual(['bootstrap.cjs', basename(signup.path)]);
    copyFileSync(signup.path, join(directory, 'login.token'));
    const rejected = await rejectInput('signIn', { body: { ...account.body, token: 'inline-secret' } });
    expect(JSON.stringify(rejected)).not.toContain('inline-secret');
    await call('signIn', account);
    await call('refreshAccessToken');
    await call('getUserHealth');
    expect((await call('refreshAccessToken', {}, 429)).retryAfter).toBeTruthy();

    const expandedAlias = { source: 'imdb', id: 'İ'.repeat(257) };
    await call('createItem', { body: { ...movie, externalIds: [expandedAlias] } }, 400);
    const expandedLookup = { externalIdentitySource: expandedAlias.source, externalIdentityId: expandedAlias.id };
    await call('itemExists', expandedLookup, 400);
    await call('itemExistsByIdentities', { body: expandedLookup }, 400);
    await call('getMatchedItems', { body: { identities: [expandedAlias] } }, 400);
    const access = await issuedToken('createAccessToken');
    const tokenHash = hashText(access.token);
    const oversizedMatch = { identities: [{ source: 'omdb', id: 'x'.repeat(513) }] };
    await rejectInput('getMatchedItems', { body: oversizedMatch });
    const rejectedMatch = await app.inject({
      method: 'POST',
      url: '/api/v1/collection-items/matches',
      headers: { authorization: `Bearer ${access.token}` },
      payload: oversizedMatch,
    });
    expect(rejectedMatch.statusCode).toBe(400);
    expect((await call('listAccessTokens')).data).toContainEqual(expect.objectContaining({ tokenHash }));
    const bearer = startClient(`${address}/api/v1`, directory, access.path);
    try {
      await bearer.listTools();
      const profile = () => bearer.request('tools/call', { name: 'getUserProfile', arguments: {} });
      expect((await profile()).structuredContent).toMatchObject({ status: 200, data: account.body });
      await call('createItem', { body: { ...movie, contentType: 'series' } });
      const target = { externalIdentitySource: movie.externalProvider, externalIdentityId: movie.externalItemId };
      const secondSession = callAs(bearer);
      vi.mocked(fetchAndCacheImage).mockResolvedValueOnce(false);
      for (const action of ['refreshImages', 'refreshExternalRatings']) {
        const { hash } = record((await call('itemExists', target)).data);
        const title = `Edited during ${action}`;
        vi.stubGlobal('fetch', async () => {
          await secondSession('changeItemByExternalId', {
            ...target,
            body: { ...movie, contentType: 'series', title, hash },
          });
          return metadataServiceResponse(
            metadataServiceItem(movie.externalItemId, {
              contentType: 'series',
              poster: 'https://images.test/changed.png',
              ratings: [{ source: 'Internet Movie Database', value: '9.5' }],
            })
          );
        });
        expect((await call(action)).data).toEqual({ count: 1, checked: 1, fixed: 0, errors: 1 });
        expect((await call('searchItems')).data).toMatchObject([{ title, image: movie.image, rate: movie.rate }]);
      }
      const bulkUndos: unknown[] = [];
      vi.stubGlobal('fetch', async () => {
        bulkUndos.push((await secondSession('markAllSeriesAsUncompleted')).data);
        return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
      });
      expect((await call('markAllSeriesAsCompleted')).data).toEqual({ trackedCount: 1, progressChangedCount: 0 });
      await call('markAllTrackingCompletedByExternalId', target, 409);
      expect(bulkUndos).toEqual([{ changedCount: 0 }, { changedCount: 0 }]);
      expect((await call('getTrackingCompletedEpisodesByExternalId', target)).data).toMatchObject({
        completedEpisodes: [],
        item: { watchedAt: null },
      });
      await call('deleteAllTrackedSeries');

      let replacedDuringBulk = false;
      vi.stubGlobal('fetch', async (input: string | URL) => {
        await secondSession('importUserExport', { body: (await secondSession('getUserExport')).data });
        replacedDuringBulk = true;
        return metadataResponse(input);
      });
      expect((await call('markAllSeriesAsCompleted')).data).toEqual({ trackedCount: 1, progressChangedCount: 0 });
      expect(replacedDuringBulk).toBe(true);
      expect((await call('getTrackingSeasonsByExternalId', target)).data).toMatchObject({ seasons: [] });
      expect((await call('getTrackingCompletedEpisodesByExternalId', target)).data).toMatchObject({
        completedEpisodes: [],
      });
      vi.stubGlobal('fetch', metadataResponse);
      await call('updateTrackingSeasonsByExternalId', {
        ...target,
        body: { hash: await trackerHash(target), seasons: [{ season: 1, episodes: 5 }] },
      });
      await call('updateTrackingCompletedEpisodesByExternalId', {
        ...target,
        body: { hash: await trackerHash(target), completedEpisodes: [{ season: 1, episode: 1 }] },
      });
      const repeatedOwner = 'ownerShareCode=other&ownerShareCode=other';
      const beforeInvalidOwner = (await call('getUserExport')).data;
      for (const [method, path] of [
        ['DELETE', 'omdb/tt0000001/tracking/seasons'],
        ['POST', 'actions/mark-series-uncompleted'],
        ['POST', 'actions/refresh-external-ratings'],
        ['POST', 'omdb/tt0000001/tracking'],
      ] as const) {
        const response = await app.inject({
          method,
          url: `/api/v1/collection-items/${path}?${repeatedOwner}`,
          headers: { authorization: `Bearer ${access.token}` },
        });
        expect(response.statusCode, path).toBe(400);
      }
      expect((await call('getUserExport')).data).toEqual(beforeInvalidOwner);
      await call('deleteAllTrackedSeries');
      await call('deleteItemByExternalId', { ...target, hash: record((await call('itemExists', target)).data).hash });
      const emptyExport = record((await call('getUserExport')).data);
      const collectionItems = Array.from({ length: 51 }, (_, index) => {
        const externalItemId = `tt${1000000 + index}`;
        return { ...movie, externalItemId, IMDbId: externalItemId, listType: 'library', watchedAt: null };
      });
      const replacement = { body: { ...emptyExport, collectionItems } };
      await call('importUserExport', replacement);
      vi.mocked(fetchAndCacheImage).mockResolvedValue(false);
      for (const action of ['refreshImages', 'refreshExternalRatings']) {
        let replaced = false;
        vi.stubGlobal('fetch', async (input: string | URL) => {
          if (!replaced) {
            await secondSession('importUserExport', replacement);
            replaced = true;
          }
          return metadataServiceResponse(
            metadataServiceItem(new URL(input).pathname.split('/').at(-1)!, {
              poster: 'https://images.test/replacement.jpg',
              ratings: [{ source: 'Internet Movie Database', value: '9.5' }],
            })
          );
        });
        expect((await call(action)).data).toEqual({ count: 51, checked: 51, fixed: 0, errors: 51 });
        expect(replaced).toBe(true);
        const refreshed = array((await call('searchItems', { limit: 100 })).data);
        expect(refreshed).toHaveLength(51);
        expect(refreshed.every((item) => record(item).image === movie.image && record(item).rate === movie.rate)).toBe(
          true
        );
      }
      vi.stubGlobal('fetch', metadataResponse);
      vi.mocked(fetchAndCacheImage).mockResolvedValue(true);
      await call('importUserExport', { body: emptyExport });
      await call('deleteAccessToken', { tokenHash });
      expect((await profile()).structuredContent).toMatchObject({ status: 403 });
    } finally {
      await bearer.close();
    }
    const rotated = await issuedToken('changeUserToken');
    await call('logout');
    await call('getUserSettings', {}, 401);
    copyFileSync(rotated.path, join(directory, 'login.token'));
    await call('signIn', account);

    const profile = record((await call('getUserProfile')).data);
    await call('updateUserProfile', { body: { displayName: 'Test viewer' } });
    const image = await sharp({ create: { width: 1280, height: 1360, channels: 3, background: 'blue' } })
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(image.length).toBeGreaterThan(4 * 1024 * 1024);
    await call('putUserAvatar', { body: { imageBase64: image.toString('base64') } });
    const avatar = await call('getUserAvatar', { shareCode: profile.userShareCode });
    expect(avatar.content[0]).toMatchObject({ type: 'image', mimeType: 'image/webp' });
    await call('deleteUserAvatar');

    await friendClient.listTools();
    const friend = { body: { username: 'mcp-friend' } };
    const friendToken = await issuedToken('signUp', friend);
    copyFileSync(friendToken.path, join(directory, 'login.token'));
    await friendCall('signIn', friend);
    const friendCode = record((await friendCall('getUserProfile')).data).userShareCode;
    const grant = {
      listType: 'music',
      contentType: 'album',
      readMode: 'all',
      canRead: true,
      canCreate: true,
      canUpdate: false,
      canDelete: false,
    } as const;
    const identity = { externalIdentitySource: 'omdb', externalIdentityId: movie.externalItemId };
    const upNext = { ...movie, listType: 'up-next', favorite: false };
    await friendCall('createItem', { body: upNext });
    const sharedSource = { ...identity, sourceListType: 'up-next', ownerShareCode: friendCode };
    await call('addTrackingItemByExternalId', sharedSource, 403);
    const sharedLibrary = { ownerShareCode: friendCode };
    await call('markAllMoviesAsCompleted', sharedLibrary, 403);
    const sourceShare = {
      body: {
        sharedWithUserShareCode: profile.userShareCode,
        grants: [
          grant,
          { ...grant, listType: 'up-next', contentType: 'movie', canCreate: false },
          { ...grant, listType: 'books', contentType: 'book', canCreate: false },
          { ...grant, listType: 'library', contentType: 'movie', canUpdate: true },
          { ...grant, listType: 'library', contentType: 'series', canUpdate: true },
        ],
      },
    };
    await friendCall('saveUserShare', sourceShare);
    const sharedBeforeRevocation = await friendCall('createItem', { body: movie });
    const setLegacyTitle = getDatabase().prepare(
      "UPDATE collection_items SET title = ? WHERE username_hash = ? AND list_type = 'library' AND external_item_id = ?"
    );
    const sourceOwner = hashText(friend.body.username);
    setLegacyTitle.run('x'.repeat(1025), sourceOwner, movie.externalItemId);
    await friendCall('getUserExport', {}, 413);
    await call('addTrackingItemByExternalId', { ...identity, ...sharedLibrary }, 409);
    expect((await call('markAllMoviesAsCompleted', sharedLibrary)).data).toEqual({ changedCount: 0 });
    expect((await call('searchItems', { listType: 'tracking' })).data).toEqual([]);
    setLegacyTitle.run(movie.title, sourceOwner, movie.externalItemId);
    const delayedLog = vi.spyOn(logger, 'debugLog').mockImplementation(async (message) => {
      if (!message.includes('mark-movies-completed source owner resolved')) return;
      await Promise.resolve();
      const database = getDatabase();
      const sourceHash = hashText(friend.body.username);
      deleteShare(database, sourceHash, hashText(account.body.username));
      database
        .prepare("UPDATE collection_items SET title = 'Private edit' WHERE username_hash = ? AND list_type = 'library'")
        .run(sourceHash);
    });
    try {
      expect((await call('markAllMoviesAsCompleted', sharedLibrary)).data).toEqual({ changedCount: 1 });
    } finally {
      delayedLog.mockRestore();
    }
    await call('markAllMoviesAsCompleted', sharedLibrary, 403);
    expect((await call('searchItems', { listType: 'tracking' })).data).toMatchObject([{ title: movie.title }]);
    await call('deleteAllTrackingItems');
    await friendCall('deleteItemByExternalId', {
      ...identity,
      hash: record(record(sharedBeforeRevocation.data).item).hash,
    });
    await friendCall('saveUserShare', sourceShare);
    await call('createItem', { body: { ...upNext, contentType: 'series', listType: 'tracking' } });
    const beforeConflict = (await call('getUserExport')).data;
    await call('addTrackingItemByExternalId', sharedSource, 409);
    expect((await call('getUserExport')).data).toEqual(beforeConflict);
    expect((await friendCall('searchItems', { listType: 'up-next' })).data).toMatchObject([upNext]);
    await call('deleteAllTrackingItems');
    expect((await call('addTrackingItemByExternalId', sharedSource)).data).toMatchObject({
      item: { listType: 'tracking', ownerShareCode: profile.userShareCode, watchedAt: expect.any(String) },
    });
    expect((await friendCall('searchItems', { listType: 'up-next' })).data).toMatchObject([upNext]);
    const ownSeries = record((await call('createItem', { body: { ...upNext, contentType: 'series' } })).data).item;
    await call('addTrackingItemByExternalId', { ...identity, sourceListType: 'up-next' }, 409);
    expect((await call('itemExists', { ...identity, listType: 'up-next' })).data).toMatchObject({
      exists: true,
      hash: record(ownSeries).hash,
    });
    await call('deleteItemByExternalId', { ...identity, listType: 'up-next', hash: record(ownSeries).hash });
    await call('deleteCompletedTrackingItemByExternalId', { ...identity, hash: await trackerHash(identity) });
    const firstMovie = { ...identity, externalIdentityId: 'tt1000001' };
    const secondMovie = { ...identity, externalIdentityId: 'tt1000002' };
    for (const { externalIdentityId } of [firstMovie, secondMovie]) {
      await call('createItem', { body: { ...movie, IMDbId: externalIdentityId, externalItemId: externalIdentityId } });
    }
    const conflictingMovie = {
      ...movie,
      IMDbId: firstMovie.externalIdentityId,
      externalItemId: firstMovie.externalIdentityId,
      externalIds: [{ source: 'omdb', id: secondMovie.externalIdentityId }],
      favorite: false,
    };
    for (const listType of ['up-next', 'library']) {
      await friendCall('createItem', { body: { ...conflictingMovie, listType } });
    }
    const originalMovies = (await call('getUserExport')).data;
    const secondLookup = (await call('itemExists', secondMovie)).data;
    await call('addTrackingItemByExternalId', { ...sharedSource, ...firstMovie }, 409);
    await call('createItem', { body: { ...conflictingMovie, listType: 'tracking' } }, 409);
    expect((await call('markAllMoviesAsCompleted', sharedLibrary)).data).toEqual({ changedCount: 0 });
    expect((await call('itemExists', secondMovie)).data).toEqual(secondLookup);
    expect((await call('getUserExport')).data).toEqual(originalMovies);
    await call('importUserExport', { body: originalMovies });
    await call('saveUserShare', { body: { sharedWithUserShareCode: friendCode, grants: [] } });
    const permissions = { canRead: true, canCreate: true, canUpdate: false, canDelete: false };
    const selections = [{ sharedWithUserShareCode: friendCode, permissions }];
    await call('replaceCollectionItemShares', { ...secondMovie, body: { selections } });
    expect((await friendCall('searchItems', { shared: 'shared', type: 'movie' })).data).toMatchObject([
      { externalItemId: secondMovie.externalIdentityId },
    ]);
    for (const target of [secondMovie, firstMovie]) {
      const lookup = record((await call('itemExists', target)).data);
      expect(lookup.exists).toBe(true);
      await call('deleteItemByExternalId', { ...target, hash: lookup.hash });
      expect((await call('itemExists', target)).data).toEqual({ exists: false });
    }
    for (const listType of ['up-next', 'library']) {
      const target = { ...firstMovie, listType };
      await friendCall('deleteItemByExternalId', {
        ...target,
        hash: record((await friendCall('itemExists', target)).data).hash,
      });
    }
    const beforeLegacy = (await call('getUserExport')).data;
    const catalogMovie = { ...movie, IMDbId: undefined, favorite: false, externalItemId: 'catalog/123' };
    const aliases = Array.from({ length: 20 }, (_, index) => ({ source: 'omdb', id: `catalog/alias-${index}` }));
    const catalog = await call('createItem', { body: { ...catalogMovie, externalIds: aliases } });
    const newEvidence = [aliases[0], { source: 'imdb', id: 'tt1234567' }];
    const candidate = { ...identity, externalIdentityId: 'catalog/2' };
    const existing = { exists: true, hash: record(record(catalog.data).item).hash };
    expect((await call('itemExists', { ...candidate, externalIds: JSON.stringify(newEvidence) })).data).toEqual(
      existing
    );
    expect((await call('itemExistsByIdentities', { body: { ...candidate, externalIds: newEvidence } })).data).toEqual(
      existing
    );
    await call(
      'createItem',
      { body: { ...catalogMovie, externalItemId: candidate.externalIdentityId, externalIds: newEvidence } },
      409
    );
    const aliasBackup = record((await call('getUserExport')).data);
    expect(record(array(aliasBackup.collectionItems)[0]).externalIds).toHaveLength(21);
    let aliasNumber = 0;
    const expandedCopies = ['first', 'second'].flatMap((externalItemId) =>
      ['library', 'up-next', 'wishlist', 'tracking'].map((listType) => ({
        ...catalogMovie,
        listType,
        watchedAt: null,
        externalItemId,
        canonicalItemId: `omdb:${externalItemId}`,
        externalIds: Array.from({ length: 3125 }, () => ({ source: 'omdb', id: `tt${++aliasNumber}` })),
      }))
    );
    await call('importUserExport', { body: { ...aliasBackup, collectionItems: expandedCopies } }, 413);
    expect((await call('getUserExport')).data).toEqual(aliasBackup);
    const largeCopies = expandedCopies.slice(0, 4).map((copy) => ({
      ...copy,
      externalIds: Array.from({ length: 2200 }, (_alias, index) => ({
        source: 'omdb',
        id: `${copy.listType}-${index}`.padEnd(512, '日'),
      })),
    }));
    const largeBackup = { ...aliasBackup, collectionItems: largeCopies };
    expect(Buffer.byteLength(JSON.stringify(largeBackup))).toBeLessThan(MAX_API_BODY_BYTES);
    await call('importUserExport', { body: largeBackup }, 413);
    expect((await call('getUserExport')).data).toEqual(aliasBackup);
    const withinBudget = expandedCopies.map((item) => ({ ...item, externalIds: item.externalIds.slice(0, -1) }));
    await call('importUserExport', { body: { ...aliasBackup, collectionItems: withinBudget } });
    const exportedCopies = array(record((await call('getUserExport')).data).collectionItems);
    expect(exportedCopies).toHaveLength(8);
    expect(exportedCopies.reduce<number>((total, item) => total + array(record(item).externalIds).length, 0)).toBe(
      199_944
    );
    await call('importUserExport', { body: aliasBackup });
    await call('createItem', { body: { ...catalogMovie, listType: 'tracking' } });
    // Reproduce two legacy copies that each fit the old per-item limit before reconciliation.
    const catalogOwner = hashText(account.body.username);
    getDatabase()
      .prepare(
        "UPDATE collection_items SET canonical_item_id = 'imdb:tt1234567' WHERE username_hash = ? AND list_type = 'tracking'"
      )
      .run(catalogOwner);
    const moveAlias = getDatabase().prepare(
      "UPDATE external_item_identities SET canonical_item_id = 'imdb:tt1234567' WHERE username_hash = ? AND external_item_id = ?"
    );
    for (const alias of aliases.slice(10)) moveAlias.run(catalogOwner, alias.id);
    getDatabase()
      .prepare(
        `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
         VALUES (?, 'imdb:tt1234567', 'imdb', 'tt1234567')`
      )
      .run(catalogOwner);
    const reconciled = record((await call('getUserExport')).data);
    expect(array(reconciled.collectionItems).map((item) => array(record(item).externalIds).length)).toEqual([22, 22]);
    await call('importUserExport', { body: reconciled });
    const restored = { canonicalItemId: 'imdb:tt1234567', externalIds: expect.arrayContaining(aliases) };
    expect(record((await call('getUserExport')).data).collectionItems).toMatchObject([restored, restored]);
    await call('importUserExport', { body: beforeLegacy });
    const legacyMovie = { ...movie, IMDbId: undefined, favorite: false, externalItemId: 'tt1000010' };
    await call('createItem', { body: { ...legacyMovie, listType: 'wishlist' } });
    const trackedMovie = await call('createItem', {
      body: { ...legacyMovie, externalItemId: 'tt1000011', listType: 'tracking' },
    });
    // Older versions allowed editing the tracker to take the IMDb alias of a different saved primary.
    getDatabase()
      .prepare(
        `UPDATE external_item_identities SET canonical_item_id = 'imdb:tt1000011'
       WHERE username_hash = ? AND external_provider = 'imdb' AND external_item_id = 'tt1000010'`
      )
      .run(hashText(account.body.username));
    const sharedMovie = await friendCall('createItem', {
      body: { ...legacyMovie, externalItemId: 'tt1000012', externalIds: [{ source: 'imdb', id: 'tt1000010' }] },
    });
    const guardedMovie = {
      ...identity,
      externalIdentityId: 'tt1000011',
      sourceOwnerShareCode: friendCode,
      sourceExternalProvider: 'omdb',
      sourceExternalItemId: 'tt1000012',
    };
    const removeMovie = { ...guardedMovie, hash: record(record(trackedMovie.data).item).hash };
    const legacyBackup = (await call('getUserExport')).data;
    await call('addTrackingItemByExternalId', { ...identity, ...sharedLibrary, externalIdentityId: 'tt1000012' }, 409);
    expect((await call('markAllMoviesAsUncompleted', sharedLibrary)).data).toEqual({ changedCount: 0 });
    await call('deleteCompletedTrackingItemFromSource', removeMovie, 409);
    await call('deleteTrackingItemFromSource', removeMovie, 409);
    await friendCall('deleteUserShare', { sharedWithUserShareCode: profile.userShareCode });
    await call('deleteCompletedTrackingItemFromSource', removeMovie, 403);
    await call('deleteTrackingItemFromSource', removeMovie, 403);
    expect((await call('getUserExport')).data).toEqual(legacyBackup);
    await call('importUserExport', { body: legacyBackup });
    expect((await call('searchItems', { listType: 'tracking', shared: 'mine' })).data).toMatchObject([
      { externalItemId: 'tt1000011', watched: true },
    ]);
    await call('importUserExport', { body: beforeLegacy });
    await friendCall('deleteItemByExternalId', {
      ...identity,
      externalIdentityId: 'tt1000012',
      hash: record(record(sharedMovie.data).item).hash,
    });
    await friendCall('saveUserShare', sourceShare);
    const albumId = 'release-group:12345678-1234-1234-1234-123456789abc';
    const book = { contentType: 'book', listType: 'books', externalProvider: 'openlibrary', externalItemId: 'OL123W' };
    const work = { ...movie, ...book, IMDbId: undefined, favorite: false };
    const workIdentity = { externalIdentitySource: book.externalProvider, externalIdentityId: book.externalItemId };
    const ownedWork = await friendCall('createItem', { body: work });
    for (const listType of ['tracking', 'wishlist', 'up-next']) {
      await call('createItem', { body: { ...work, listType } });
    }
    // Legacy copies of a primary can disagree even when the alias table contains only one mapping.
    getDatabase()
      .prepare(
        `UPDATE collection_items SET canonical_item_id = 'imdb:tt1234567'
       WHERE username_hash = ? AND external_item_id = 'OL123W' AND list_type = 'wishlist'`
      )
      .run(hashText(account.body.username));
    const splitBackup = (await call('getUserExport')).data;
    const bookHash = record((await call('itemExists', { ...workIdentity, listType: 'tracking' })).data).hash;
    await call('createItem', { body: work }, 409);
    await call(
      'changeItemByExternalId',
      {
        ...workIdentity,
        listType: 'tracking',
        body: { ...work, title: 'Edited', hash: bookHash },
      },
      409
    );
    await call(
      'addTrackingItemByExternalId',
      { ...workIdentity, ...sharedLibrary, sourceListType: 'books', markCompleted: true },
      409
    );
    await call('addTrackingItemByExternalId', { ...workIdentity, sourceListType: 'up-next' }, 409);
    expect((await call('markAllBooksAsCompleted', sharedLibrary)).data).toEqual({ changedCount: 0 });
    const guardedWork = {
      ...workIdentity,
      sourceOwnerShareCode: friendCode,
      sourceExternalProvider: book.externalProvider,
      sourceExternalItemId: book.externalItemId,
    };
    await call('deleteCompletedTrackingItemFromSource', { ...guardedWork, hash: bookHash }, 409);
    await call('deleteTrackingItemFromSource', { ...guardedWork, hash: bookHash }, 409);
    expect((await call('getUserExport')).data).toEqual(splitBackup);
    await call('importUserExport', { body: beforeLegacy });
    await friendCall('deleteItemByExternalId', {
      ...workIdentity,
      listType: 'books',
      hash: record(record(ownedWork.data).item).hash,
    });
    const album = { contentType: 'album', listType: 'music', externalProvider: 'musicbrainz', externalItemId: albumId };
    const film = { contentType: 'movie', listType: 'library', externalProvider: 'omdb', externalItemId: 'tt1000010' };
    for (const [media, source, trackerId] of [
      ['Movies', film, 'tt1000011'],
      ['Series', { ...film, contentType: 'series', externalItemId: 'show/1' }, 'tt1000012'],
      ['Books', book, '9780306406157'],
      ['Music', album, 'f509c5ff-ad54-4dde-b61e-24f750965835'],
    ] as const) {
      const base = { ...movie, IMDbId: undefined, favorite: false, ...source };
      const primary = { externalIdentitySource: source.externalProvider, externalIdentityId: source.externalItemId };
      const shared = await friendCall('createItem', {
        body: { ...base, externalIds: [{ source: source.externalProvider, id: trackerId }] },
      });
      const wishlist = await call('createItem', { body: { ...base, listType: 'wishlist' } });
      const progress = media === 'Books' || media === 'Music' ? { progressCurrent: 12, progressTotal: 12 } : {};
      const tracked = await call('createItem', {
        body: { ...base, ...progress, listType: 'tracking', externalItemId: trackerId },
      });
      const target = { ...primary, externalIdentityId: trackerId };
      const removalHash = record(record(tracked.data).item).hash;
      if (media === 'Series') {
        expect((await call('itemExists', { ...target, listType: 'tracking' })).data).toMatchObject({
          hash: removalHash,
        });
        await call('updateTrackingCompletedEpisodesByExternalId', {
          ...target,
          body: { hash: removalHash, completedEpisodes: [{ season: 1, episode: 1 }] },
        });
      }
      const guarded = {
        ...target,
        sourceOwnerShareCode: friendCode,
        sourceExternalProvider: source.externalProvider,
        sourceExternalItemId: source.externalItemId,
      };
      const removal = { ...guarded, hash: removalHash };
      const before = (await call('getUserExport')).data;
      await call('addTrackingItemByExternalId', { ...sharedLibrary, ...primary, sourceListType: source.listType }, 409);
      expect((await call(`markAll${media}AsCompleted`, sharedLibrary)).data).toEqual(
        media === 'Series' ? { trackedCount: 0, progressChangedCount: 0 } : { changedCount: 0 }
      );
      expect((await call(`markAll${media}AsUncompleted`, sharedLibrary)).data).toEqual({ changedCount: 0 });
      if (media !== 'Series') await call('deleteCompletedTrackingItemFromSource', removal, 409);
      await call('deleteTrackingItemFromSource', removal, 409);
      expect((await call('getUserExport')).data).toEqual(before);

      await call('deleteItemByExternalId', {
        ...primary,
        listType: 'wishlist',
        hash: record(record(wishlist.data).item).hash,
      });
      if (media === 'Movies') {
        await rejectInput('deleteCompletedTrackingItemByExternalId', removal);
        await rejectInput('deleteCompletedTrackingItemByExternalId', target);
        await rejectInput('deleteItemByExternalId', { ...removal, listType: 'tracking' });
        await rejectInput('deleteItemByExternalId', { ...target, hash: removal.hash, listType: 'series' });
        await rejectInput('deleteItemByExternalId', { ...target, hash: removal.hash, ownerShareCode: [friendCode] });
        await rejectInput('deleteCompletedTrackingItemFromSource', {
          ...target,
          hash: removalHash,
          sourceOwnerShareCode: friendCode,
        });
        await rejectInput('deleteCompletedTrackingItemFromSource', guarded);
        await rejectInput('deleteTrackingItemFromSource', guarded);
        await call('importUserExport', { body: (await call('getUserExport')).data });
        const replacementHash = await trackerHash(target);
        expect(replacementHash).not.toBe(removalHash);
        await call('deleteCompletedTrackingItemFromSource', removal, 409);
        await call('deleteCompletedTrackingItemByExternalId', { ...target, hash: removalHash }, 409);
        expect(await trackerHash(target)).toBe(replacementHash);
        await call('deleteCompletedTrackingItemFromSource', { ...guarded, hash: replacementHash });
      } else if (media === 'Series') {
        await call('deleteTrackingItemFromSource', removal, 409);
        await call('deleteItemByExternalId', { ...target, listType: 'tracking', hash: removalHash }, 409);
        expect((await call('getTrackingCompletedEpisodesByExternalId', target)).data).toMatchObject({
          completedEpisodes: [{ season: 1, episode: 1 }],
        });
        const complete = await call('markAllTrackingCompletedByExternalId', target);
        const finished = record(record(complete.data).item);
        expect(finished.watchedAt).toBeTruthy();
        await call('deleteCompletedTrackingItemByExternalId', { ...target, hash: finished.hash }, 400);
        await call('deleteCompletedTrackingItemFromSource', { ...guarded, hash: finished.hash }, 400);
        expect((await call('getTrackingCompletedEpisodesByExternalId', target)).data).toMatchObject({
          completedEpisodes: [
            { season: 1, episode: 1 },
            { season: 1, episode: 2 },
          ],
        });
        await call('deleteTrackingItemFromSource', { ...guarded, hash: finished.hash });
        const replacement = await call('createItem', {
          body: { ...base, listType: 'tracking', externalItemId: trackerId },
        });
        await call('deleteTrackingItemFromSource', removal, 409);
        await call('deleteTrackingItemFromSource', { ...guarded, hash: record(record(replacement.data).item).hash });
      } else {
        if (media === 'Books') {
          // Neither side of a guarded delete may silently fall back to an alias after confirmation.
          await call('deleteTrackingItemFromSource', { ...removal, externalIdentitySource: 'isbn' }, 409);
          await call('deleteTrackingItemFromSource', { ...removal, sourceExternalItemId: trackerId }, 404);
        }
        await call('deleteTrackingItemFromSource', removal);
      }
      await friendCall('deleteItemByExternalId', {
        ...primary,
        listType: source.listType,
        hash: record(record(shared.data).item).hash,
      });
    }
    for (const [media, source, alias] of [
      ['Books', book, { source: 'isbn', id: '9780306406157' }],
      ['Music', album, { source: 'musicbrainz', id: 'f509c5ff-ad54-4dde-b61e-24f750965835' }],
    ] as const) {
      const sharedItem = { ...movie, IMDbId: undefined, ...source, externalIds: [alias] };
      await friendCall('createItem', { body: sharedItem });
      const progress = { externalItemId: alias.id, progressCurrent: 11, progressTotal: 99 };
      await call('createItem', { body: { ...sharedItem, ...progress, listType: 'tracking', favorite: false } });
      for (const markCompleted of [false, true]) {
        const copy = await call('addTrackingItemByExternalId', {
          ...sharedLibrary,
          externalIdentitySource: source.externalProvider,
          externalIdentityId: source.externalItemId,
          sourceListType: source.listType,
          markCompleted,
        });
        expect(copy.data).toMatchObject({
          item: { ...progress, watchedAt: markCompleted ? expect.any(String) : null },
        });
      }
      expect((await call(`markAll${media}AsCompleted`, sharedLibrary)).data).toEqual({ changedCount: 0 });
      const filters = { type: source.contentType, shared: 'shared' };
      expect((await call('searchItems', { ...filters, watched: true })).data).toMatchObject([
        { ...source, watched: true },
      ]);
      expect((await call('getStatistics', { type: source.contentType })).data).toMatchObject({
        summary: { [media === 'Books' ? 'read' : 'listened']: 1, inProgress: 0 },
      });
      expect((await call(`markAll${media}AsUncompleted`, sharedLibrary)).data).toEqual({ changedCount: 1 });
      expect((await call('searchItems', { ...filters, watched: false })).data).toMatchObject([
        { ...source, watched: false },
      ]);
      expect((await call('getStatistics', { type: source.contentType })).data).toMatchObject({
        summary: { inProgress: 1 },
      });
      expect((await call(`markAll${media}AsCompleted`, sharedLibrary)).data).toEqual({ changedCount: 1 });
      const matched = await call('getMatchedItems', {
        body: { identities: [alias], limit: 1, filters: { listType: 'tracking', shared: 'mine' } },
      });
      expect(matched.data).toMatchObject([{ ...progress, watched: true }]);
      expect(matched.page).toMatchObject({ hasMore: false });
      const tracker = record(array(matched.data)[0]);
      await call('deleteCompletedTrackingItemFromSource', {
        hash: tracker.hash,
        externalIdentitySource: tracker.externalProvider,
        externalIdentityId: tracker.externalItemId,
        sourceOwnerShareCode: friendCode,
        sourceExternalProvider: source.externalProvider,
        sourceExternalItemId: source.externalItemId,
      });
      expect((await call('searchItems', { ...filters, watched: true })).data).toEqual([]);
    }
    for (const contentType of ['movie', 'series']) {
      const externalItemId = `local-${contentType}`;
      const local = { ...movie, contentType, IMDbId: undefined, favorite: false, externalItemId };
      await call('createItem', { body: { ...local, listType: 'tracking' } });
      const shared = {
        ...local,
        externalItemId: `shared-${contentType}`,
        externalIds: [{ source: 'omdb', id: externalItemId }],
      };
      const created = await call('createItem', { body: { ...shared, targetOwnerShareCode: friendCode } });
      const expected = { item: { ownerShareCode: friendCode, watched: contentType === 'movie' } };
      expect(created.data).toMatchObject(expected);
      const edited = await call('changeItemByExternalId', {
        ...sharedLibrary,
        externalIdentitySource: shared.externalProvider,
        externalIdentityId: shared.externalItemId,
        body: { ...shared, title: 'Edited shared item', hash: record(record(created.data).item).hash },
      });
      expect(edited.data).toMatchObject(expected);
    }
    expect((await call('searchItems', { type: 'movie', watched: true })).data).toMatchObject([
      { externalItemId: 'shared-movie', watched: true },
    ]);
    expect((await call('markAllMoviesAsUncompleted', sharedLibrary)).data).toEqual({ changedCount: 1 });
    expect((await call('markAllSeriesAsCompleted', sharedLibrary)).data).toEqual({
      trackedCount: 0,
      progressChangedCount: 1,
    });
    expect((await call('getStatistics', { type: 'series' })).data).toMatchObject({
      summary: { tracked: 1, completed: 1, inProgress: 0 },
    });
    expect((await call('markAllSeriesAsUncompleted', sharedLibrary)).data).toEqual({ changedCount: 1 });
    const sharedCompletion = await call('addTrackingItemByExternalId', {
      ...sharedLibrary,
      externalIdentitySource: 'omdb',
      externalIdentityId: 'shared-series',
      completeSeries: true,
    });
    expect(sharedCompletion.data).toMatchObject({
      item: { externalItemId: 'local-series', ownerShareCode: profile.userShareCode, watchedAt: expect.any(String) },
    });
    expect((await call('deleteAllTrackingItems')).data).toEqual({ changedCount: 3 });
    const series = { ...identity, externalIdentityId: 'tt0000002' };
    const trackedSeries = {
      ...upNext,
      IMDbId: series.externalIdentityId,
      externalItemId: series.externalIdentityId,
      listType: 'tracking',
      contentType: 'series',
    };
    await call('createItem', { body: trackedSeries });
    const seriesGrant = { ...grant, listType: 'tracking', contentType: 'series', canCreate: false, canUpdate: true };
    await call('saveUserShare', { body: { sharedWithUserShareCode: friendCode, grants: [seriesGrant] } });
    const ownerHash = hashText(account.body.username);
    const customSeasons = [{ season: 1, episodes: 3 }];
    const firstSeason = { season: 1, episodes: 1 };
    const originalSeasons = [firstSeason, { season: 2, episodes: 3 }];
    const savedEpisodes = [
      { season: 1, episode: 1 },
      { season: 2, episode: 3 },
    ];
    const baseline = record(record((await call('getTrackingSeasonsByExternalId', series)).data).item);
    for (const invalid of [true, [1], '1']) {
      await rejectInput('updateTrackingSeasonsByExternalId', {
        ...series,
        body: { hash: baseline.hash, seasons: [{ season: 1, episodes: invalid }] },
      });
      await rejectInput('updateTrackingCompletedEpisodesByExternalId', {
        ...series,
        body: { hash: baseline.hash, completedEpisodes: [{ season: invalid, episode: 1 }] },
      });
    }
    await rejectInput('updateTrackingSeasonsByExternalId', { ...series, body: { seasons: originalSeasons } });
    await rejectInput('updateTrackingCompletedEpisodesByExternalId', { ...series, body: { completedEpisodes: [] } });
    await rejectInput('deleteTrackingSeasonsByExternalId', series);
    await call('updateTrackingSeasonsByExternalId', {
      ...series,
      body: { hash: baseline.hash, seasons: originalSeasons },
    });
    const episodeBaseline = record(record((await call('getTrackingCompletedEpisodesByExternalId', series)).data).item);
    await call('updateTrackingCompletedEpisodesByExternalId', {
      ...series,
      body: { hash: episodeBaseline.hash, completedEpisodes: savedEpisodes },
    });
    const beforeRefresh = (await call('getUserExport')).data;
    await call(
      'updateTrackingSeasonsByExternalId',
      { ...series, body: { hash: baseline.hash, seasons: [firstSeason] } },
      409
    );
    await call(
      'updateTrackingCompletedEpisodesByExternalId',
      { ...series, body: { hash: episodeBaseline.hash, completedEpisodes: [] } },
      409
    );
    await call('deleteTrackingSeasonsByExternalId', { ...series, hash: episodeBaseline.hash }, 409);
    await call(
      'changeItemByExternalId',
      {
        ...series,
        listType: 'tracking',
        body: { ...trackedSeries, contentType: 'movie', hash: await trackerHash(series) },
      },
      409
    );
    expect((await call('getUserExport')).data).toEqual(beforeRefresh);
    setAvailableExternalMetadataProviders([]);
    await call('refreshTrackingSeasonsByExternalId', series, 502);
    setAvailableExternalMetadataProviders(['omdb', 'openlibrary', 'musicbrainz']);
    for (const result of [
      metadataServiceResponse(null, 503),
      metadataServiceResponse({ seasons: [] }),
      metadataServiceResponse({ seasons: originalSeasons, partial: true }),
      metadataServiceResponse({ seasons: [firstSeason] }),
      metadataServiceResponse({ seasons: [firstSeason, { season: 2, episodes: 2 }] }),
    ]) {
      vi.stubGlobal('fetch', async () => result);
      await call('refreshTrackingSeasonsByExternalId', series, 502);
    }
    expect((await call('getUserExport')).data).toEqual(beforeRefresh);
    const editedSeasons = [firstSeason, { season: 2, episodes: 4 }];
    const editedEpisodes = [...savedEpisodes, { season: 2, episode: 4 }];
    vi.stubGlobal('fetch', async () => {
      await call('updateTrackingSeasonsByExternalId', {
        ...series,
        body: { hash: await trackerHash(series), seasons: editedSeasons },
      });
      await call('updateTrackingCompletedEpisodesByExternalId', {
        ...series,
        body: { hash: await trackerHash(series), completedEpisodes: editedEpisodes },
      });
      return metadataServiceResponse({ seasons: originalSeasons });
    });
    await friendCall('refreshTrackingSeasonsByExternalId', { ...series, ownerShareCode: profile.userShareCode }, 409);
    expect((await call('getTrackingSeasonsByExternalId', series)).data).toMatchObject({ seasons: editedSeasons });
    expect((await call('getTrackingCompletedEpisodesByExternalId', series)).data).toMatchObject({
      completedEpisodes: editedEpisodes,
    });
    await call('deleteTrackingSeasonsByExternalId', { ...series, hash: await trackerHash(series) });
    const emptyHash = await trackerHash(series);
    vi.stubGlobal('fetch', async (input: string | URL) => {
      await call('deleteTrackingSeasonsByExternalId', { ...series, hash: emptyHash });
      return metadataResponse(input);
    });
    await friendCall('markAllTrackingCompletedByExternalId', { ...series, ownerShareCode: profile.userShareCode }, 409);
    expect(await trackerHash(series)).not.toBe(emptyHash);
    expect((await call('getTrackingSeasonsByExternalId', series)).data).toMatchObject({ seasons: [] });
    expect((await call('getTrackingCompletedEpisodesByExternalId', series)).data).toMatchObject({
      completedEpisodes: [],
    });
    await call('updateTrackingSeasonsByExternalId', {
      ...series,
      body: { hash: await trackerHash(series), seasons: customSeasons },
    });
    vi.stubGlobal('fetch', (input: string | URL) => {
      deleteShare(getDatabase(), ownerHash, hashText(friend.body.username));
      return metadataResponse(input);
    });
    await friendCall('refreshTrackingSeasonsByExternalId', { ...series, ownerShareCode: profile.userShareCode }, 403);
    expect((await call('getTrackingSeasonsByExternalId', series)).data).toMatchObject({ seasons: customSeasons });
    await call('deleteTrackingSeasonsByExternalId', { ...series, hash: await trackerHash(series) });
    vi.stubGlobal('fetch', (input: string | URL) => {
      deleteCollectionItemByExternalId(getDatabase(), ownerHash, 'omdb', series.externalIdentityId, 'tracking');
      return metadataResponse(input);
    });
    await call('markAllTrackingCompletedByExternalId', series, 404);
    vi.stubGlobal('fetch', metadataResponse);
    await call('saveUserShare', {
      body: {
        sharedWithUserShareCode: friendCode,
        grants: [{ ...seriesGrant, canCreate: true }],
      },
    });
    const createdSeries = record(record((await call('createItem', { body: trackedSeries })).data).item);
    const editedSeries = { ...series, externalIdentityId: 'tt1000003' };
    vi.stubGlobal('fetch', async (input: string | URL) => {
      await call('changeItemByExternalId', {
        ...series,
        listType: 'tracking',
        body: { ...createdSeries, externalItemId: editedSeries.externalIdentityId },
      });
      await call('updateTrackingSeasonsByExternalId', {
        ...editedSeries,
        body: { hash: await trackerHash(editedSeries), seasons: customSeasons },
      });
      return metadataResponse(input);
    });
    await friendCall('refreshTrackingSeasonsByExternalId', { ...series, ownerShareCode: profile.userShareCode }, 404);
    expect((await call('getTrackingSeasonsByExternalId', series)).data).toMatchObject({ seasons: customSeasons });
    await call('deleteAllTrackedSeries');
    let reimported = false;
    vi.stubGlobal('fetch', async (input: string | URL) => {
      await call('deleteUserShare', { sharedWithUserShareCode: friendCode });
      await call('importUserExport', { body: (await call('getUserExport')).data });
      reimported = true;
      return metadataResponse(input);
    });
    await friendCall('createItem', { body: { ...trackedSeries, targetOwnerShareCode: profile.userShareCode } });
    expect(reimported).toBe(true);
    expect((await call('getTrackingSeasonsByExternalId', series)).data).toMatchObject({ seasons: [] });
    await call('deleteAllTrackedSeries');
    vi.stubGlobal('fetch', metadataResponse);
    await call('saveUserShare', { body: { sharedWithUserShareCode: friendCode, grants: [grant] } });
    await call('getUserShares');
    const owner = { listType: 'music', contentType: 'album', ownerUserShareCode: friendCode };
    const legacyPreferences = { books: true, upNext: true, wishlist: false, tracking: true };
    await call('updateUserSettings', {
      body: { defaultCollectionOwners: [owner], collectionFeaturePreferences: legacyPreferences },
    });
    expect((await call('getUserSettings')).data).toMatchObject({
      defaultCollectionOwners: [owner],
      collectionFeaturePreferences: { ...legacyPreferences, music: true },
    });

    for (const invalid of [
      { externalIdentitySource: 'isbn', externalIdentityId: '9780306406156' },
      { externalIdentitySource: 'openlibrary', externalIdentityId: 'OL123' },
    ]) {
      await call('itemExists', invalid, 400);
      await call('addTrackingItemByExternalId', { ...invalid, sourceListType: 'books' }, 400);
      await call('getTrackingSeasonsByExternalId', invalid, 400);
      await call('getCollectionItemShares', invalid, 400);
      await call('replaceCollectionItemShares', { ...invalid, body: { selections: [] } }, 400);
      await call('deleteCompletedTrackingItemByExternalId', { ...invalid, hash: 'unused' }, 400);
      await call('deleteItemByExternalId', { ...invalid, hash: 'unused' }, 400);
      await call('changeItemByExternalId', { ...invalid, body: { ...movie, hash: 'unused' } }, 400);
    }
    const compound = { ...identity, externalIdentityId: `catalog/${'日'.repeat(504)}` };
    const compoundMovie = { ...movie, IMDbId: undefined, externalItemId: compound.externalIdentityId, year: 2025 };
    const oversizedId = `${compound.externalIdentityId}x`;
    await rejectInput('createItem', { body: { ...compoundMovie, externalItemId: oversizedId } });
    await rejectInput('itemExists', { ...identity, externalIdentityId: oversizedId });
    await rejectInput('deleteItemByExternalId', { ...identity, externalIdentityId: oversizedId, hash: 'unused' });
    await rejectInput('deleteTrackingItemFromSource', { ...removeMovie, sourceExternalProvider: 'isbn' });
    await rejectInput('deleteCompletedTrackingItemFromSource', { ...removeMovie, sourceExternalItemId: oversizedId });
    expect((await call('createItem', { body: compoundMovie })).data).toMatchObject({ item: { year: '2025' } });
    expect(
      (await call('getMatchedItems', { body: { identities: [{ source: 'omdb', id: compound.externalIdentityId }] } }))
        .data
    ).toMatchObject([{ externalItemId: compound.externalIdentityId }]);
    const compoundHash = record((await call('itemExists', compound)).data).hash;
    const lookup = {
      ...identity,
      externalIdentityId: `catalog/${'語'.repeat(504)}`,
      externalIds: ['書', '紙', '日'].map((value) => ({ source: 'omdb', id: `catalog/${value.repeat(504)}` })),
      listType: 'library',
    };
    const expectedLookup = { exists: true, hash: compoundHash };
    expect((await call('itemExistsByIdentities', { body: lookup })).data).toEqual(expectedLookup);
    await call('itemExistsByIdentities', { body: { ...lookup, externalIds: [{ source: 'omdb', id: 'a/../b' }] } }, 400);
    await rejectInput('itemExistsByIdentities', {
      body: { ...lookup, externalIds: [{ source: 'omdb', id: oversizedId }] },
    });
    const legacyLookup = { ...lookup, externalIds: JSON.stringify(lookup.externalIds) };
    expect(new URLSearchParams(legacyLookup).toString().length).toBeGreaterThan(16 * 1024);
    const longReply = await client.request('tools/call', { name: 'itemExists', arguments: legacyLookup });
    expect(routes.splice(0)).toEqual([{ route: 'POST /api/v1/collection-items/exists', versioned: false }]);
    expect(longReply.structuredContent).toEqual({ status: 200, data: expectedLookup });
    await call('getCollectionItemShares', compound);
    const unsafeMovie = { ...compoundMovie, externalItemId: 'catalog//123' };
    await call('createItem', { body: unsafeMovie }, 400);
    await call('changeItemByExternalId', { ...compound, body: { ...unsafeMovie, hash: compoundHash } }, 400);
    const beforeInvalidImport = record((await call('getUserExport')).data);
    for (const alias of [
      { source: 'isbn', id: '9780306406158' },
      { source: 'openlibrary', id: 'bad//id' },
      { source: 'musicbrainz', id: 'legacy//123' },
      { source: 'imdb', id: '' },
    ]) {
      const externalIds = [alias];
      await call('itemExistsByIdentities', { body: { ...lookup, externalIds } }, 400);
      await call('createItem', { body: { ...compoundMovie, externalItemId: 'invalid-alias', externalIds } }, 400);
      await call(
        'changeItemByExternalId',
        { ...compound, body: { ...compoundMovie, hash: compoundHash, externalIds } },
        400
      );
      const original = record(array(beforeInvalidImport.collectionItems)[0]);
      await call(
        'importUserExport',
        { body: { ...beforeInvalidImport, collectionItems: [{ ...original, externalIds }] } },
        400
      );
    }
    const database = getDatabase();
    database
      .prepare(
        `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
       SELECT username_hash, canonical_item_id, 'omdb', 'legacy//123' FROM collection_items
       WHERE username_hash = ? AND external_item_id = ?`
      )
      .run(ownerHash, compound.externalIdentityId);
    await call('getUserExport', {}, 409);
    await call('addTrackingItemByExternalId', compound, 409);
    expect((await call('markAllMoviesAsCompleted')).data).toEqual({ changedCount: 0 });
    expect((await call('itemExists', { ...compound, listType: 'tracking' })).data).toEqual({ exists: false });
    expect(
      database
        .prepare(`DELETE FROM external_item_identities WHERE username_hash = ? AND external_item_id = 'legacy//123'`)
        .run(ownerHash).changes
    ).toBe(1);
    await call(
      'importUserExport',
      {
        body: {
          ...beforeInvalidImport,
          collectionItems: [
            { ...record(array(beforeInvalidImport.collectionItems)[0]), externalItemId: unsafeMovie.externalItemId },
          ],
        },
      },
      400
    );
    expect((await call('getUserExport')).data).toEqual(beforeInvalidImport);
    await rejectInput('getCollectionItemShares', { ...identity, externalIdentityId: unsafeMovie.externalItemId });
    const updated = await call('changeItemByExternalId', {
      ...compound,
      body: { ...compoundMovie, year: 2026, hash: compoundHash },
    });
    expect(updated.data).toMatchObject({ item: { year: '2026' } });
    await call('deleteItemByExternalId', { ...compound, hash: record(record(updated.data).item).hash });
    expect((await call('itemExists', compound)).data).toEqual({ exists: false });
    await call('createItem', { body: movie });
    await call('createItem', {
      body: { ...movie, title: 'Series', IMDbId: 'tt0000002', externalItemId: 'tt0000002', contentType: 'series' },
    });
    const hash = record((await call('itemExists', identity)).data).hash;
    await call('changeItemByExternalId', { ...identity, body: { ...movie, title: 'Changed', hash } });
    await call('deleteItemByExternalId', { ...identity, hash }, 409);
    const filters = { limit: 1, shared: 'mine', tags: ['#cinema'], genres: ['Drama'], favorite: true };
    const first = await call('searchItems', filters);
    const cursor = record(first.page).nextCursor;
    expect(cursor).toBeTypeOf('string');
    const second = await call('searchItems', { ...filters, cursor });
    expect(second.data).not.toEqual(first.data);
    expect(second.page).toMatchObject({ hasMore: false, nextCursor: null });
    await call('searchItems', { ...filters, cursor, favorite: false }, 400);
    expect(await call('searchItemsByFilters', { body: { ...filters, cursor } })).toEqual(second);
    await call('searchItemsByFilters', { body: { ...filters, cursor, favorite: false } }, 400);
    await friendCall('searchItemsByFilters', { body: { ...filters, cursor } }, 400);
    await call('searchItemsByFilters', { body: { search: 'x'.repeat(1024 * 1024) } }, 413);
    const identities = [
      { source: 'imdb', id: series.externalIdentityId },
      { source: 'imdb', id: movie.IMDbId },
    ];
    const ranked = await call('getMatchedItems', { body: { identities, limit: 1 } });
    expect(ranked.data).toMatchObject([{ title: 'Series' }]);
    const next = await call('getMatchedItems', {
      body: { identities, limit: 1, cursor: record(ranked.page).nextCursor },
    });
    expect(next.data).toMatchObject([{ title: 'Changed', userRate: 8.2, ownerShareCode: profile.userShareCode }]);
    await call('getItemSearchSuggestions', { query: 'Ch' });
    await call('getRandomItem');
    await call('getCollectionActivity', { year: 2026 });
    await call('getStatistics', { type: 'movie' });
    await call('replaceCollectionItemShares', { ...identity, body: { selections } });
    expect((await call('getCollectionItemShares', identity)).data).toContainEqual(
      expect.objectContaining({ permissions })
    );
    const movieOwner = { listType: 'library', contentType: 'movie', ownerUserShareCode: profile.userShareCode };
    const musicOwner = { ...owner, ownerUserShareCode: profile.userShareCode };
    await friendCall('updateUserSettings', { body: { defaultCollectionOwners: [movieOwner, musicOwner] } });
    await call('updateUserSettings', { body: { defaultCollectionOwners: [] } });
    await call('revokeIncomingUserShare', { ownerUserShareCode: friendCode });

    const tag = {
      tag: '#cinema',
      color: null,
      useForImageBorder: false,
      useForTextColor: false,
      useForImageBadge: false,
      weight: 1.5,
    };
    const otherTag = { ...tag, tag: '#other' };
    await call('updateTagManagement', { body: [tag, otherTag] });
    await call('updateTagManagement', { body: [tag] });
    expect((await call('getTagManagement')).data).toEqual([tag]);
    await call('updateTagManagement', { body: [otherTag, { ...otherTag, weight: 2 }] }, 400);
    expect((await call('getTagManagement')).data).toEqual([tag]);
    const longTag = '📺'.repeat(256);
    const longConfig = { ...tag, tag: longTag, color: '🎨'.repeat(64) };
    await call('renameTag', { body: { oldTag: '#cinema', newTag: longTag } });
    expect((await call('updateTagManagement', { body: [longConfig] })).data).toEqual([longConfig]);
    const tagExport = record((await call('getUserExport')).data);
    await call('importUserExport', { body: tagExport });
    await rejectInput('renameTag', { body: { oldTag: longTag, newTag: 'x'.repeat(257) } });
    for (const configs of [
      [{ ...tag, tag: 'x'.repeat(257) }],
      [{ ...tag, color: 'x'.repeat(65) }],
      Array.from({ length: 1001 }, (_, index) => ({ ...tag, tag: `#${index}` })),
    ]) {
      await rejectInput('updateTagManagement', { body: configs });
      await rejectInput('importUserExport', { body: { ...tagExport, tagManagement: configs } });
    }
    expect((await call('getTagManagement')).data).toEqual([longConfig]);
    await call('updateTagManagement', { body: [{ ...tag, tag: longTag }] });
    await call('renameTag', { body: { oldTag: longTag, newTag: '#screen' } });
    await call('getTagSuggestions');
    await call('getGenreSuggestions');
    await call('proxyExternalMetadataProviders');
    await call('proxyExternalMetadataSearch', { provider: 'omdb', s: 'Imported' });
    await call('proxyExternalMetadataItem', identity);
    await call('getBackgroundImages');
    expect((await call('proxyImage', { url: movie.image, variant: 'card' })).content[0]).toMatchObject({
      type: 'image',
      mimeType: 'image/png',
      data: Buffer.from('cached').toString('base64'),
    });
    await call('proxyAiAvailable');
    await call('proxyAiQuery', { body: { prompt: 'favorites', listType: 'library' } });
    await call('getPhotoImportAvailability');
    await call('recognizePhoto', {
      body: { contentType: 'album', imageBase64: Buffer.alloc(PHOTO_IMPORT_MAX_BYTES).toString('base64') },
    });
    const imported = await call('importCollectionItemsByImdbId', { body: { source: 'tt0000003' } });
    expect(imported.data).toMatchObject({ importedCount: 1 });
    const importedIdentity = { ...identity, externalIdentityId: 'tt0000003' };
    const importedItem = record((await call('itemExists', importedIdentity)).data);
    await call('deleteItemByExternalId', { ...importedIdentity, hash: importedItem.hash });
    await call('refreshImages');
    await call('refreshExternalRatings');

    const thirdEpisode = { season: 1, episode: 3 };
    const concurrentSeasonSave = (externalItemId: string, progress: 'none' | 'watch' | 'clear') => {
      vi.stubGlobal('fetch', async (input: string | URL) => {
        const target = [getDatabase(), ownerHash, 'omdb', externalItemId] as const;
        replaceTrackingSeasonsByExternalId(...target, customSeasons);
        if (progress !== 'none') replaceCompletedEpisodesByExternalId(...target, [thirdEpisode]);
        if (progress === 'clear') replaceCompletedEpisodesByExternalId(...target, []);
        return progress === 'none' ? Response.json({ data: { seasons: [] } }) : metadataResponse(input);
      });
    };
    const unicode = { ...identity, externalIdentityId: '日'.repeat(512) };
    const expandingTitle = 'İ'.repeat(1024);
    const unicodeTitle = '📺'.repeat(1024);
    const extraMovie = { ...identity, externalIdentityId: 'tt9000010' };
    const extraBody = {
      ...movie,
      IMDbId: undefined,
      externalItemId: extraMovie.externalIdentityId,
      title: unicodeTitle,
      tags: ['#Álom', '#Été', '#été', '#screen,blue'],
      genre: ['Életrajz', 'Drama, Film'],
      actors: 'Ödön',
    };
    const extraItem = record(record((await call('createItem', { body: extraBody })).data).item);
    const alphabetical = { orderBy: 'alphabet', orderDirection: 'desc', shared: 'mine', limit: 1 };
    const longPage = await call('searchItems', alphabetical);
    expect(longPage.data).toMatchObject([{ title: unicodeTitle }]);
    const longCursor = record(longPage.page).nextCursor;
    expect(String(longCursor).length).toBeGreaterThan(4096);
    const nextPage = await call('searchItems', { ...alphabetical, cursor: longCursor });
    expect(array(nextPage.data)).toHaveLength(1);
    expect(nextPage.data).not.toEqual(longPage.data);
    await rejectInput('searchItems', { cursor: 'x'.repeat(9217) });
    const oversizedSearch = async (args: object) => {
      const reply = await client.request('tools/call', { name: 'searchItems', arguments: args });
      expect(routes.splice(0)).toEqual([{ route: 'POST /api/v1/collection-items/search', versioned: false }]);
      expect(reply.isError).not.toBe(true);
      return record(reply.structuredContent);
    };
    expect((await oversizedSearch({ search: '日'.repeat(17000) })).data).toEqual([]);
    const unicodeTags = Array.from({ length: 68 }, (_, index) => `#${'日'.repeat(17)}${index}`);
    for (const count of [40, 68]) {
      const tags = ['#screen,blue', '#screen', ...unicodeTags.slice(0, count)];
      const search = { ...alphabetical, tags, listFormat: 'repeated' };
      const start = count === 40 ? await call('searchItems', search) : await oversizedSearch(search);
      expect(start.data).toEqual([extraItem]);
      const nextCursor = record(start.page).nextCursor;
      expect(String(nextCursor).length).toBeGreaterThan(4096);
      const continuation = await oversizedSearch({ ...search, cursor: nextCursor });
      expect(continuation.data).toEqual(nextPage.data);
      expect(continuation.page).toMatchObject({ limit: 1, hasMore: true, nextCursor: expect.any(String) });
      const last = await call('searchItemsByFilters', {
        body: { ...alphabetical, tags, cursor: record(continuation.page).nextCursor },
      });
      expect(last.data).toMatchObject([{ title: 'Changed' }]);
      expect(last.page).toEqual({ limit: 1, hasMore: false, nextCursor: null });
    }
    const unicodeFilters = { tags: ['#álom'], genres: ['életrajz'], search: 'ödön' };
    expect((await call('searchItems', unicodeFilters)).data).toEqual([extraItem]);
    expect((await call('searchItems', { tags: ['#screen,blue'] })).data).toEqual([extraItem]);
    expect((await call('searchItems', { genres: ['Drama, Film'] })).data).toEqual([extraItem]);
    expect(
      (await call('searchItemsByFilters', { body: { genres: ['Drama, Film'], tags: ['#screen,blue'] } })).data
    ).toEqual([extraItem]);
    expect(
      (await call('searchItems', { tags: ['#screen,blue', '#álom'], tagMode: 'all', genres: ['Drama, Film'] })).data
    ).toEqual([extraItem]);
    await rejectInput('searchItems', { listFormat: 'unknown' });
    expect(
      (
        await call('getMatchedItems', {
          body: { identities: [{ source: 'omdb', id: extraMovie.externalIdentityId }], filters: unicodeFilters },
        })
      ).data
    ).toEqual([extraItem]);
    const charts = record(record((await call('getStatistics')).data).charts);
    expect(charts.tagCounts).toContainEqual({ tag: '#Álom', count: 1 });
    expect(charts.tagCounts).toContainEqual({ tag: '#Été', count: 1 });
    expect(charts.tagCounts).not.toContainEqual({ tag: '#été', count: 1 });
    const exactCharts = record(record((await call('getStatistics', { exactTags: true })).data).charts);
    expect(exactCharts.tagCounts).toContainEqual({ tag: '#Été', count: 1 });
    expect(exactCharts.tagCounts).toContainEqual({ tag: '#été', count: 1 });
    expect(charts.genreCounts).toContainEqual({ genre: 'Életrajz', count: 1 });
    expect((await call('getTagSuggestions', { query: '#ál' })).data).toEqual({ tags: ['#Álom'] });
    expect((await call('getGenreSuggestions', { query: 'él' })).data).toEqual({ genres: ['Életrajz'] });
    expect((await call('getItemSearchSuggestions', { query: 'öd' })).data).toMatchObject({
      suggestions: [{ label: unicodeTitle }],
    });
    await rejectInput('changeItemByExternalId', { ...extraMovie, body: { ...extraItem, title: 'x'.repeat(1025) } });
    await call('changeItemByExternalId', { ...extraMovie, body: { ...extraItem, externalIds: [expandedAlias] } }, 400);
    await call('createItem', {
      body: {
        ...upNext,
        IMDbId: undefined,
        externalItemId: unicode.externalIdentityId,
        title: expandingTitle,
        listType: 'tracking',
        contentType: 'series',
      },
    });
    const titleHash = await trackerHash(unicode);
    for (const character of ['a', '📺']) {
      await rejectInput('updateTrackingSeasonsByExternalId', {
        ...unicode,
        body: { hash: titleHash, seasons: [{ season: 1, episodes: 3, titles: [character.repeat(1025)] }] },
      });
    }
    const titledSeasons = [{ season: 1, episodes: 3, titles: ['', '📺'.repeat(1024), 'a'.repeat(1024)] }];
    await call('updateTrackingSeasonsByExternalId', {
      ...unicode,
      body: { hash: titleHash, seasons: titledSeasons },
    });
    const progress = await call('updateTrackingCompletedEpisodesByExternalId', {
      ...unicode,
      body: { hash: await trackerHash(unicode), completedEpisodes: [thirdEpisode] },
    });
    const trackerLookup = {
      body: {
        ...lookup,
        listType: 'tracking',
        ownerShareCode: profile.userShareCode,
        externalIds: [{ source: 'omdb', id: unicode.externalIdentityId }],
      },
    };
    expect((await call('itemExistsByIdentities', trackerLookup)).data).toEqual({
      exists: true,
      hash: record(record(progress.data).item).hash,
    });
    await friendCall('itemExistsByIdentities', trackerLookup, 403);
    const setLegacyType = database.prepare(
      `UPDATE collection_items SET content_type = ?
       WHERE username_hash = ? AND external_item_id = ? AND list_type = 'tracking'`
    );
    expect(setLegacyType.run('movie', ownerHash, unicode.externalIdentityId).changes).toBe(1);
    await call('getUserExport', {}, 409);
    expect(setLegacyType.run('series', ownerHash, unicode.externalIdentityId).changes).toBe(1);
    const libraryOrder = async () =>
      array((await call('searchItems', { shared: 'mine' })).data).map((entry) => record(entry).externalItemId);
    const beforeRestore = await libraryOrder();
    expect(beforeRestore.length).toBeGreaterThanOrEqual(3);
    const unicodeExport = record((await call('getUserExport')).data);
    expect(unicodeExport.collectionItems).toContainEqual(
      expect.objectContaining({ title: expandingTitle, titleLower: expandingTitle.toLowerCase() })
    );
    const trackingKey = `omdb/${encodeURIComponent(unicode.externalIdentityId)}`;
    expect(record(unicodeExport.trackingData)[trackingKey]).toMatchObject({
      seasons: titledSeasons,
      completedEpisodes: [thirdEpisode],
    });
    await rejectInput('importUserExport', {
      body: {
        ...unicodeExport,
        trackingData: {
          [trackingKey]: { seasons: [{ season: 1, episodes: 1, titles: ['📺'.repeat(1025)] }], completedEpisodes: [] },
        },
      },
    });
    await call('importUserExport', { body: unicodeExport });
    expect(await libraryOrder()).toEqual(beforeRestore);
    expect(record((await call('getUserExport')).data).collectionItems).toContainEqual(
      expect.objectContaining({ title: unicodeTitle, externalItemId: extraMovie.externalIdentityId })
    );
    await call('deleteItemByExternalId', {
      ...extraMovie,
      hash: record((await call('itemExists', extraMovie)).data).hash,
    });
    expect((await call('getTrackingSeasonsByExternalId', unicode)).data).toMatchObject({
      seasons: titledSeasons,
      item: { title: expandingTitle, titleLower: expandingTitle.toLowerCase() },
    });
    expect((await call('getTrackingCompletedEpisodesByExternalId', unicode)).data).toMatchObject({
      completedEpisodes: [thirdEpisode],
    });
    concurrentSeasonSave(series.externalIdentityId, 'watch');
    await call('createItem', { body: trackedSeries });
    expect((await call('getTrackingSeasonsByExternalId', series)).data).toMatchObject({ seasons: customSeasons });
    expect((await call('getTrackingCompletedEpisodesByExternalId', series)).data).toMatchObject({
      completedEpisodes: [thirdEpisode],
    });
    await call('deleteTrackingSeasonsByExternalId', { ...series, hash: await trackerHash(series) });
    await call('markAllTrackingCompletedByExternalId', series, 409);
    expect((await call('getTrackingCompletedEpisodesByExternalId', series)).data).toMatchObject({
      completedEpisodes: [thirdEpisode],
    });
    await call('deleteTrackingSeasonsByExternalId', { ...series, hash: await trackerHash(series) });
    concurrentSeasonSave(series.externalIdentityId, 'none');
    expect((await call('markAllTrackingCompletedByExternalId', series)).data).toMatchObject({
      lastCompletedEpisode: thirdEpisode,
    });
    await call('deleteAllTrackingItems');
    await call('addTrackingItemByExternalId', { ...identity, completeSeries: true }, 400);
    await rejectInput('addTrackingItemByExternalId', { ...series, completeSeries: 'yes' });
    vi.stubGlobal('fetch', async () => Response.json({ data: { seasons: [] } }));
    await call('addTrackingItemByExternalId', { ...series, completeSeries: true }, 400);
    expect((await call('getTrackingSeasonsByExternalId', series)).data).toMatchObject({
      seasons: [],
      item: { watchedAt: null },
    });
    await call('deleteAllTrackingItems');
    concurrentSeasonSave(series.externalIdentityId, 'clear');
    await call('addTrackingItemByExternalId', { ...series, completeSeries: true }, 409);
    expect((await call('getTrackingCompletedEpisodesByExternalId', series)).data).toMatchObject({
      completedEpisodes: [],
      item: { watchedAt: null },
    });
    await call('deleteAllTrackingItems');
    concurrentSeasonSave(series.externalIdentityId, 'watch');
    expect((await call('markAllSeriesAsCompleted')).data).toEqual({ trackedCount: 1, progressChangedCount: 0 });
    expect((await call('getTrackingCompletedEpisodesByExternalId', series)).data).toMatchObject({
      completedEpisodes: [thirdEpisode],
      item: { watchedAt: null },
    });
    await call('deleteAllTrackingItems');
    concurrentSeasonSave(series.externalIdentityId, 'none');
    expect((await call('markAllSeriesAsCompleted')).data).toMatchObject({ trackedCount: 1, progressChangedCount: 1 });
    expect((await call('getTrackingCompletedEpisodesByExternalId', series)).data).toMatchObject({
      lastCompletedEpisode: thirdEpisode,
    });
    vi.stubGlobal('fetch', metadataResponse);
    await call('deleteAllTrackingItems');
    await call('addTrackingItemByExternalId', series);
    const beforeProviderRefresh = [{ season: 1, episode: 2 }];
    await call('updateTrackingCompletedEpisodesByExternalId', {
      ...series,
      body: { hash: await trackerHash(series), completedEpisodes: beforeProviderRefresh },
    });
    const refreshed = await call('refreshTrackingSeasonsByExternalId', series);
    expect(refreshed.data).toMatchObject({
      completedEpisodes: beforeProviderRefresh,
      item: { hash: await trackerHash(series) },
    });
    const seasons = [{ season: 1, episodes: 3 }];
    await call('updateTrackingSeasonsByExternalId', { ...series, body: { hash: await trackerHash(series), seasons } });
    expect((await call('getTrackingSeasonsByExternalId', series)).data).toMatchObject({ seasons });
    const completedEpisodes = [{ season: 1, episode: 2 }];
    await call('updateTrackingCompletedEpisodesByExternalId', {
      ...series,
      body: { hash: await trackerHash(series), completedEpisodes },
    });
    expect((await call('getTrackingCompletedEpisodesByExternalId', series)).data).toMatchObject({ completedEpisodes });
    const completedSeries = record((await call('markAllTrackingCompletedByExternalId', series)).data);
    expect(completedSeries).toMatchObject({ item: { watchedAt: expect.any(String) } });
    expect(completedSeries.completedEpisodes).toHaveLength(3);
    expect((await call('markAllTrackingCompletedByExternalId', series)).data).toEqual(completedSeries);
    expect((await call('markAllSeriesAsCompleted')).data).toEqual({ trackedCount: 0, progressChangedCount: 0 });
    expect((await call('addTrackingItemByExternalId', series)).data).toEqual({ item: completedSeries.item });
    expect((await call('getTrackingSeasonsByExternalId', series)).data).toMatchObject({ seasons });
    // Older versions could replace season counts without reconciling watched episodes.
    replaceTrackingSeasonsByExternalId(getDatabase(), ownerHash, 'omdb', series.externalIdentityId, [firstSeason]);
    const legacyHash = await trackerHash(series);
    await call('markAllTrackingCompletedByExternalId', series, 409);
    await call(
      'updateTrackingSeasonsByExternalId',
      { ...series, body: { hash: legacyHash, seasons: [firstSeason] } },
      409
    );
    await call(
      'updateTrackingCompletedEpisodesByExternalId',
      {
        ...series,
        body: { hash: legacyHash, completedEpisodes: [{ season: 1, episode: 1 }] },
      },
      409
    );
    expect((await call('markAllSeriesAsCompleted')).data).toEqual({ trackedCount: 0, progressChangedCount: 0 });
    const repairedBackup = record((await call('getUserExport')).data);
    expect(record(repairedBackup.trackingData)[`omdb/${series.externalIdentityId}`]).toMatchObject({
      seasons,
      completedEpisodes: completedSeries.completedEpisodes,
    });
    expect((await call('getTrackingSeasonsByExternalId', series)).data).toMatchObject({
      seasons: [firstSeason],
      item: { hash: legacyHash },
    });
    await call('importUserExport', { body: repairedBackup });
    expect((await call('getTrackingCompletedEpisodesByExternalId', series)).data).toMatchObject({
      completedEpisodes: completedSeries.completedEpisodes,
    });
    expect(
      (await call('deleteTrackingSeasonsByExternalId', { ...series, hash: await trackerHash(series) })).data
    ).toMatchObject({
      seasons: [],
      item: { watchedAt: null },
    });
    expect((await call('getTrackingCompletedEpisodesByExternalId', series)).data).toEqual({
      item: expect.objectContaining({ hash: await trackerHash(series) }),
      completedEpisodes: [],
      lastCompletedEpisode: null,
    });
    await call('updateTrackingSeasonsByExternalId', { ...series, body: { hash: await trackerHash(series), seasons } });
    await call('addTrackingItemByExternalId', identity);
    await call('deleteCompletedTrackingItemByExternalId', { ...identity, hash: await trackerHash(identity) });
    for (const item of [book, album]) {
      await call('createItem', { body: { ...movie, IMDbId: undefined, ...item } });
    }
    await call('getCollectionItemShares', {
      externalIdentitySource: 'musicbrainz',
      externalIdentityId: albumId,
      listType: 'music',
    });
    for (const media of ['Movies', 'Books', 'Music']) {
      expect((await call(`markAll${media}AsCompleted`)).data).toEqual({ changedCount: 1 });
    }
    await call('markAllSeriesAsCompleted');
    const trackingDates = (exportData: Record<string, unknown>) =>
      Object.fromEntries(
        array(exportData.collectionItems)
          .map(record)
          .filter((item) => item.listType === 'tracking')
          .map((item) => [item.contentType, item.watchedAt])
      );
    const dates = trackingDates(record((await call('getUserExport')).data));
    expect(dates).toEqual({
      movie: expect.any(String),
      book: expect.any(String),
      album: expect.any(String),
      series: expect.any(String),
    });
    expect((await call('markAllSeriesAsUncompleted')).data).toEqual({ changedCount: 1 });
    const exported = record((await call('getUserExport')).data);
    expect(trackingDates(exported)).toEqual({ ...dates, series: null });
    await rejectInput('deleteAllTrackingItems', { contentType: 'invalid' });
    await rejectInput('deleteAllTrackingItems', { contentType: 'series' });
    expect((await call('deleteAllTrackedSeries')).data).toEqual({ changedCount: 1 });
    expect(trackingDates(record((await call('getUserExport')).data))).toEqual({
      movie: dates.movie,
      book: dates.book,
      album: dates.album,
    });
    await call('importUserExport', { body: exported });
    expect(trackingDates(record((await call('getUserExport')).data))).toEqual({ ...dates, series: null });
    expect((await friendCall('getUserSettings')).data).toMatchObject({
      defaultCollectionOwners: [movieOwner, musicOwner],
    });
    expect((await call('getTagManagement')).data).toEqual([{ ...tag, tag: '#screen' }]);
    expect((await call('getCollectionItemShares', identity)).data).toMatchObject([
      { sharedWithUserShareCode: friendCode, readMode: 'selected', permissions },
    ]);
    expect((await call('getCollectionItemShares', { ...identity, listType: 'tracking' })).data).toMatchObject([
      { sharedWithUserShareCode: friendCode, readMode: 'none' },
    ]);
    const collectionItems = array(exported.collectionItems)
      .map(record)
      .map((item) =>
        item.listType === 'tracking' && item.contentType === 'movie' ? { ...item, watchedAt: null } : item
      );
    await call('importUserExport', { body: { ...exported, collectionItems } });
    expect((await call('markAllMoviesAsCompleted')).data).toEqual({ changedCount: 1 });
    expect((await call('markAllMoviesAsCompleted')).data).toEqual({ changedCount: 0 });
    for (const media of ['Movies', 'Books', 'Music']) {
      expect((await call(`markAll${media}AsUncompleted`)).data).toEqual({ changedCount: 1 });
    }
    await call('markAllMoviesAsCompleted');
    const backup = record((await call('getUserExport')).data);
    const unfinished = {
      ...movie,
      IMDbId: 'tt0000004',
      externalItemId: 'tt0000004',
      listType: 'tracking',
      favorite: false,
      watchedAt: null,
    };
    const legacyExport = {
      ...backup,
      userSettings: { collectionFeaturePreferences: legacyPreferences },
      collectionItems: [
        ...array(backup.collectionItems)
          .map(record)
          .filter((item) => item.listType !== 'library' || item.externalItemId !== movie.externalItemId),
        unfinished,
      ],
    };
    await call(
      'importUserExport',
      {
        body: {
          ...legacyExport,
          trackingData: { 'omdb/tt0000004': { seasons: [], completedEpisodes: [] } },
        },
      },
      400
    );
    await call('importUserExport', { body: legacyExport });
    expect((await call('getUserShares')).data).toMatchObject({
      outgoing: [{ sharedWithUserShareCode: friendCode, grants: [grant] }],
    });
    const recipientSettings = (await friendCall('getUserSettings')).data;
    expect(recipientSettings).toMatchObject({ defaultCollectionOwners: [musicOwner] });
    await friendCall('updateUserSettings', { body: recipientSettings });
    await call('replaceCollectionItemShares', { ...identity, listType: 'tracking', body: { selections } });
    const trackingOwner = { ...movieOwner, listType: 'tracking' };
    await friendCall('updateUserSettings', { body: { defaultCollectionOwners: [musicOwner, trackingOwner] } });
    expect((await call('getUserSettings')).data).toMatchObject({
      collectionFeaturePreferences: { ...legacyPreferences, music: true },
    });
    expect((await call('deleteAllCompletedMovies')).data).toEqual({ changedCount: 1 });
    const afterDeletion = (await friendCall('getUserSettings')).data;
    expect(afterDeletion).toMatchObject({ defaultCollectionOwners: [musicOwner] });
    await friendCall('updateUserSettings', { body: afterDeletion });
    await call('deleteUserShare', { sharedWithUserShareCode: friendCode });
    expect((await call('itemExists', { ...identity, listType: 'tracking' })).data).toEqual({ exists: false });
    await call('deleteCompletedTrackingItemByExternalId', {
      ...identity,
      externalIdentityId: unfinished.externalItemId,
      hash: await trackerHash({ ...identity, externalIdentityId: unfinished.externalItemId }),
    });
    expect(
      (await call('itemExists', { ...identity, listType: 'tracking', externalIdentityId: unfinished.externalItemId }))
        .data
    ).toMatchObject({ exists: true });
    expect((await call('searchItems', { listType: 'books' })).data).toMatchObject([{ ...book, plannedYear: 2026 }]);
    expect((await call('deleteAllBooksItems')).data).toEqual({ changedCount: 1 });
    expect((await call('deleteAllMusicItems')).data).toEqual({ changedCount: 1 });
    const providerMovie = { ...movie, externalItemId: 'catalog/123', listType: 'library', watchedAt: null };
    const importedMovie = { ...providerMovie, canonicalItemId: 'omdb:catalog/123' };
    await call('importUserExport', { body: { ...backup, collectionItems: [importedMovie], trackingData: {} } });
    const byAlias = { externalIdentitySource: 'imdb', externalIdentityId: movie.IMDbId };
    const aliasLookup = record((await call('itemExists', byAlias)).data);
    expect(aliasLookup.exists).toBe(true);
    expect(record((await call('getUserExport')).data).collectionItems).toMatchObject([importedMovie]);
    const renamed = await call('changeItemByExternalId', {
      ...byAlias,
      body: { ...providerMovie, IMDbId: 'tt7654321', hash: aliasLookup.hash },
    });
    expect(renamed.data).toMatchObject({ item: { canonicalItemId: 'imdb:tt7654321' } });
    await call('importUserExport', { body: (await call('getUserExport')).data });
    expect((await call('itemExists', byAlias)).data).toEqual({ exists: false });
    expect((await call('itemExists', { ...byAlias, externalIdentityId: 'tt7654321' })).data).toMatchObject({
      exists: true,
    });
    const bookIdentity = {
      externalIdentitySource: book.externalProvider,
      externalIdentityId: book.externalItemId,
      listType: 'tracking',
    };
    const importBook = async (progressCurrent: number, watchedAt: string | null, errorStatus?: number) => {
      const tracked = {
        ...movie,
        ...book,
        IMDbId: undefined,
        listType: 'tracking',
        favorite: false,
        progressCurrent,
        progressTotal: 10,
        watchedAt,
      };
      await call(
        'importUserExport',
        { body: { ...backup, collectionItems: [tracked], trackingData: {} } },
        errorStatus
      );
      return record(array(record((await call('getUserExport')).data).collectionItems)[0]);
    };
    const staleBook = await importBook(5, null);
    const currentBook = await importBook(9, null);
    expect(currentBook.hash).not.toBe(staleBook.hash);
    await call('changeItemByExternalId', { ...bookIdentity, body: { ...staleBook, title: 'Stale' } }, 409);
    expect(await importBook(11, null, 400)).toEqual(currentBook);
    const partial = { ...currentBook, progressCurrent: 6, progressTotal: undefined };
    const partialEdit = await call('changeItemByExternalId', { ...bookIdentity, body: partial });
    expect(partialEdit.data).toMatchObject({ item: { progressCurrent: 6, progressTotal: 10 } });
    await call(
      'changeItemByExternalId',
      {
        ...bookIdentity,
        body: {
          ...partial,
          hash: record(record(partialEdit.data).item).hash,
          progressCurrent: undefined,
          progressTotal: 5,
        },
      },
      400
    );
    for (const [progressCurrent, watchedAt] of [
      [10, null],
      [6, '2026-01-02'],
    ] as const) {
      const original = await importBook(progressCurrent, watchedAt);
      const body = { ...original, title: 'Edited title' };
      expect((await call('changeItemByExternalId', { ...bookIdentity, body })).data).toMatchObject({
        item: { title: body.title, progressCurrent, progressTotal: 10, watchedAt },
      });
    }
    await call('deleteAllTrackingItems');
    const originalTracker = record(
      record((await call('createItem', { body: { ...catalogMovie, listType: 'tracking' } })).data).item
    );
    const externalIds = [
      { source: 'imdb', id: 'tt1234567' },
      { source: 'openlibrary', id: 'OL123W' },
    ];
    const catalogTarget = { ...identity, externalIdentityId: catalogMovie.externalItemId };
    await call('createItem', { body: { ...catalogMovie, externalIds, listType: 'up-next' } });
    const moved = await call('addTrackingItemByExternalId', { ...catalogTarget, sourceListType: 'up-next' });
    expect(record(record(moved.data).item).hash).not.toBe(originalTracker.hash);
    await call(
      'changeItemByExternalId',
      { ...catalogTarget, listType: 'tracking', body: { ...originalTracker, title: 'Stale' } },
      409
    );
    expect(
      (
        await call('itemExists', {
          externalIdentitySource: 'imdb',
          externalIdentityId: 'tt1234567',
          listType: 'tracking',
        })
      ).data
    ).toMatchObject({ exists: true });
    await call('createItem', { body: { ...catalogMovie, externalIds, listType: 'wishlist' } });
    const catalogBackup = record((await call('getUserExport')).data);
    const catalogIdentity = { canonicalItemId: 'imdb:tt1234567', externalIds: expect.arrayContaining(externalIds) };
    expect((await call('searchItems', { listType: 'tracking', shared: 'mine' })).data).toMatchObject([catalogIdentity]);
    expect(catalogBackup.collectionItems).toMatchObject([catalogIdentity, catalogIdentity]);
    await call('importUserExport', { body: catalogBackup });
    expect(record((await call('getUserExport')).data).collectionItems).toMatchObject([
      catalogIdentity,
      catalogIdentity,
    ]);
    await call('createItem', { body: { ...catalogMovie, externalItemId: 'catalog/456', IMDbId: 'tt7654321' } });
    // A legacy OMDb alias implies the IMDb ID of the other catalog item.
    getDatabase()
      .prepare(
        `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
         VALUES (?, 'imdb:tt7654321', 'omdb', 'tt1234567')`
      )
      .run(hashText(account.body.username));
    await call('importUserExport', { body: (await call('getUserExport')).data });
    expect((await call('searchItems', { listType: 'tracking', shared: 'mine' })).data).toMatchObject([catalogIdentity]);
    await call('deleteUser');
    const legacyUser = 'mcp-legacy';
    const legacyToken = 'legacy test phrase';
    insertUser(getDatabase(), hashText(legacyUser), hashText(legacyToken), legacyUser);
    writeFileSync(join(directory, 'login.token'), `${legacyToken}\n`);
    await call('signIn', { body: { username: legacyUser } });
    expect((await call('getUserProfile')).data).toMatchObject({ username: legacyUser });
    await call('deleteUser');
    expect(responseErrors).toEqual([]);
    expect(covered).toEqual(new Set(operations.keys()));
  } finally {
    await Promise.all([client.close(), friendClient.close()]);
    await app.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
