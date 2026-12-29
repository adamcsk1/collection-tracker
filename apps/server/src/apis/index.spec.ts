import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import fastify, { type FastifyInstance, type RouteOptions } from 'fastify';
import { load as parseYaml } from 'js-yaml';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashText } from '../core/crypto';
import { getDatabase } from '../core/database/database';
import { apiResponseHook } from '../core/utils/api-response-util';
import { registerAllApis } from '.';

const HTTP_METHODS = new Set(['delete', 'get', 'patch', 'post', 'put']);
const OPENAPI_PATH = resolve(process.cwd(), 'apps/server/public/server-api.yaml');

const asRecord = (value: unknown): Record<string, unknown> => {
  expect(value).toBeTypeOf('object');
  expect(value).not.toBeNull();
  expect(Array.isArray(value)).toBe(false);
  return value as Record<string, unknown>;
};

const getOpenApiDocument = (): Record<string, unknown> => asRecord(parseYaml(readFileSync(OPENAPI_PATH, 'utf8')));

const resolveJsonPointer = (document: unknown, pointer: string): unknown =>
  pointer
    .slice(2)
    .split('/')
    .map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'))
    .reduce<unknown>((value, segment) => asRecord(value)[segment], document);

const visitValues = (value: unknown, visitor: (candidate: Record<string, unknown>) => void): void => {
  if (Array.isArray(value)) {
    for (const item of value) visitValues(item, visitor);
    return;
  }
  if (typeof value !== 'object' || value === null) return;

  const record = value as Record<string, unknown>;
  visitor(record);
  for (const child of Object.values(record)) visitValues(child, visitor);
};

const getDocumentedOperations = (document: Record<string, unknown>): Set<string> => {
  const operations = new Set<string>();
  for (const [path, pathValue] of Object.entries(asRecord(document.paths))) {
    for (const method of Object.keys(asRecord(pathValue))) {
      if (HTTP_METHODS.has(method)) operations.add(`${method.toUpperCase()} /api/v1${path}`);
    }
  }
  return operations;
};

const normalizeRoutePath = (path: string): string => path.replace(/:([^/]+)/g, '{$1}');

describe('registered API contract', () => {
  let app: FastifyInstance;
  let registeredOperations: Set<string>;

  beforeEach(async () => {
    vi.stubEnv('COOKIE_SECRET', 'contract-test-cookie-secret-value');
    vi.stubEnv('JWT_SECRET', 'contract-test-jwt-secret-value');
    vi.stubEnv('SALT', 'contract-test-salt');
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => new Response('ok'))
    );

    registeredOperations = new Set<string>();
    app = fastify();
    app.addHook('onRoute', (route: RouteOptions) => {
      const methods = Array.isArray(route.method) ? route.method : [route.method];
      for (const method of methods) {
        const normalizedMethod = method.toUpperCase();
        if (normalizedMethod !== 'HEAD' && normalizedMethod !== 'OPTIONS' && route.url.startsWith('/api/v1')) {
          registeredOperations.add(`${normalizedMethod} ${normalizeRoutePath(route.url)}`);
        }
      }
    });
    app.addHook('onSend', apiResponseHook);
    await app.register(fastifyCookie, { secret: process.env.COOKIE_SECRET });
    await app.register(fastifyRateLimit, { max: 120, timeWindow: '1 minute' });
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('keeps registered methods and paths in parity with OpenAPI', async () => {
    registerAllApis(app);
    await app.ready();

    expect(registeredOperations).toEqual(getDocumentedOperations(getOpenApiDocument()));
  });

  it('accepts only the supported write media type and preserves Fastify JSON validation', async () => {
    registerAllApis(app);
    const send = (version: string, payload: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/users/me/tags',
        headers: { 'content-type': `application/vnd.collection-tracker.write-v${version}+json` },
        payload,
      });
    for (const version of ['1', '2', '3', '5']) expect((await send(version, '[]')).statusCode).toBe(415);
    expect((await send('4', '[')).statusCode).toBe(400);
    expect((await send('4', '{"__proto__":{}}')).statusCode).toBe(400);
    expect((await send('4', '[]')).statusCode).toBe(401);
  });

  it.each([
    'tracking/series/all',
    'omdb/tt1234567/tracking/from-source',
    'omdb/tt1234567/tracking/completed/from-source',
  ])('protects the scoped delete route %s independently of direct deletes', async (path) => {
    registerAllApis(app);
    const response = await app.inject({ method: 'DELETE', url: `/api/v1/collection-items/${path}` });
    expect(response.statusCode).toBe(401);
  });

  it('keeps JSON search fields in sync with GET apart from query-only list encoding', () => {
    const document = getOpenApiDocument();
    const parameters = resolveJsonPointer(document, '#/paths/~1collection-items/get/parameters');
    if (!Array.isArray(parameters)) throw new Error('Missing collection search parameters');
    const fields = parameters.map(asRecord).filter((parameter) => parameter.name !== 'listFormat');
    expect(resolveJsonPointer(document, '#/components/schemas/CollectionItemsSearchRequest/properties')).toEqual(
      Object.fromEntries(fields.map((parameter) => [parameter.name, parameter.schema]))
    );
  });

  it('requires authentication and limits JSON searches to 1 MiB', async () => {
    registerAllApis(app);
    const search = (text: string) =>
      app.inject({ method: 'POST', url: '/api/v1/collection-items/search', payload: { search: text } });
    expect((await search('movie')).statusCode).toBe(401);
    const oversized = await search('x'.repeat(1024 * 1024));
    expect(oversized.statusCode).toBe(413);
    expect(oversized.headers['content-type']).toContain('application/problem+json');
  });

  it('requires authentication and limits JSON identity lookups to 1 MiB', async () => {
    registerAllApis(app);
    const lookup = (externalIdentityId: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/collection-items/exists',
        payload: { externalIdentitySource: 'omdb', externalIdentityId },
      });
    expect((await lookup('catalog/1')).statusCode).toBe(401);
    expect((await lookup('x'.repeat(1024 * 1024))).statusCode).toBe(413);
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/v1/collection-items/exists',
      headers: { 'content-type': 'application/json' },
      payload: '{"externalIds":[',
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.headers['content-type']).toContain('application/problem+json');
  });

  it('requires authentication for personal year activity', async () => {
    registerAllApis(app);
    await app.ready();
    const response = await app.inject({ method: 'GET', url: '/api/v1/collection-items/activity?year=2026' });
    expect(response.statusCode).toBe(401);
    expect(response.headers['content-type']).toContain('application/problem+json');
  });

  it('parses OpenAPI with resolvable local references and unique operation IDs', () => {
    const document = getOpenApiDocument();
    const operationIds: string[] = [];

    visitValues(document, (candidate) => {
      if (typeof candidate.$ref === 'string' && candidate.$ref.startsWith('#/')) {
        expect(resolveJsonPointer(document, candidate.$ref), candidate.$ref).toBeDefined();
      }
      if (typeof candidate.operationId === 'string') operationIds.push(candidate.operationId);
    });

    expect(operationIds).toHaveLength(getDocumentedOperations(document).size);
    expect(new Set(operationIds).size).toBe(operationIds.length);
  });

  it('requires read permission for first-time item share selections only', () => {
    const schemas = asRecord(asRecord(getOpenApiDocument().components).schemas);
    const requestProperties = asRecord(asRecord(schemas.CollectionItemShareSelectionPermissions).properties);
    const responseProperties = asRecord(asRecord(schemas.CollectionItemSharePermissions).properties);

    expect(asRecord(requestProperties.canRead)).toEqual({ type: 'boolean', const: true });
    expect(asRecord(responseProperties.canRead)).toEqual({ type: 'boolean' });
  });

  it('documents image queue unavailability with retry guidance', () => {
    const document = getOpenApiDocument();
    const imageProxy = asRecord(asRecord(asRecord(document.paths)['/images/proxy']).get);
    const serviceUnavailable = asRecord(asRecord(asRecord(document.components).responses).ServiceUnavailable);

    expect(asRecord(asRecord(imageProxy.responses)['503'])).toEqual({
      $ref: '#/components/responses/ServiceUnavailable',
    });
    expect(asRecord(asRecord(serviceUnavailable.headers)['Retry-After'])).toBeDefined();
  });

  it('applies response envelopes to actual public and protected routes', async () => {
    registerAllApis(app);
    await app.ready();

    const healthResponse = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(healthResponse.statusCode).toBe(200);
    expect(healthResponse.json()).toEqual({
      data: { status: expect.stringMatching(/^(error|ok|warn)$/) },
    });

    const unauthorizedHealthResponse = await app.inject({ method: 'GET', url: '/api/v1/users/me/health' });
    expect(unauthorizedHealthResponse.statusCode).toBe(401);

    const unauthorizedResponse = await app.inject({ method: 'GET', url: '/api/v1/users/me/settings' });
    expect(unauthorizedResponse.statusCode).toBe(401);
    expect(unauthorizedResponse.headers['content-type']).toContain('application/problem+json');
    expect(unauthorizedResponse.json()).toEqual({
      type: 'about:blank',
      title: 'Unauthorized',
      status: 401,
      code: 'HTTP_401',
      instance: '/api/v1/users/me/settings',
    });
  });

  it('preserves an actual successful sign-in as an empty 204 response', async () => {
    const username = 'contract-user';
    const token = 'contract-token';
    getDatabase()
      .prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)')
      .run(hashText(username), hashText(token));
    registerAllApis(app);
    await app.ready();

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/sign-in',
      headers: { 'user-agent': 'contract-test' },
      payload: { username, token },
    });

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    expect(response.headers['set-cookie']).toHaveLength(2);
  });
});
