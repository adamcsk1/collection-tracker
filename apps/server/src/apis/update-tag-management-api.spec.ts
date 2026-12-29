import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { getDatabase } from '../core/database/database';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('update-tag-management-api', () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('returns 400 when body is not an array', async () => {
    const response = mockResponse();
    const request: any = { body: { tag: '#a' }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./update-tag-management-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 400 when body contains invalid item shape', async () => {
    const response = mockResponse();
    const request: any = {
      body: [
        {
          tag: '#a',
          color: '#111111',
          useForImageBorder: 'true',
          useForTextColor: false,
          useForImageBadge: false,
          weight: 1,
        },
      ],
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./update-tag-management-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 400 when body contains non-object item', async () => {
    const response = mockResponse();
    const request: any = {
      body: [null],
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./update-tag-management-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('accepts former system tag management', async () => {
    const response = mockResponse();
    const request: any = {
      body: [
        {
          tag: '#favorite',
          color: '#111111',
          useForImageBorder: true,
          useForTextColor: false,
          useForImageBadge: false,
          weight: 1,
        },
      ],
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);
    getDatabase().prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('user', 'token');

    const { register } = await import('./update-tag-management-api');
    register(app);

    await handlerPromise();
    expect(response.code).not.toHaveBeenCalledWith(400);
    expect(response.send).toHaveBeenCalledWith(request.body);
  });

  it('updates user tag management and returns updated entries', async () => {
    const response = mockResponse();
    const request: any = {
      body: [
        {
          tag: '#a',
          color: '#111111',
          useForImageBorder: true,
          useForTextColor: false,
          useForImageBadge: false,
          weight: 1,
        },
      ],
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);
    const db = getDatabase();
    db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('user', 'token');

    const { register } = await import('./update-tag-management-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith(request.body);
    expect(db.prepare('SELECT COUNT(*) as count FROM tag_configs WHERE username_hash = ?').get('user')).toEqual({
      count: 1,
    });
  });

  it.each(['duplicate', 'tag', 'color', 'count'] as const)(
    'rejects invalid %s before changing the existing configuration',
    async (invalid) => {
      const db = getDatabase();
      db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('user', 'token');
      db.prepare(
        `INSERT INTO tag_configs (username_hash, tag, color, use_for_image_border, use_for_text_color, use_for_image_badge, weight)
       VALUES ('user', '#old', NULL, 0, 0, 0, 1)`
      ).run();
      const tag = {
        tag: '#new',
        color: null,
        useForImageBorder: true,
        useForTextColor: false,
        useForImageBadge: false,
        weight: 1,
      };
      const response = mockResponse();
      const bodies = {
        duplicate: [tag, { ...tag, weight: 2 }],
        tag: [{ ...tag, tag: 'x'.repeat(257) }],
        color: [{ ...tag, color: 'x'.repeat(65) }],
        count: Array.from({ length: 1001 }, (_, index) => ({ ...tag, tag: `#${index}` })),
      };
      const { app, handlerPromise } = buildApp({ usernameHash: 'user', body: bodies[invalid] }, response);
      const { register } = await import('./update-tag-management-api');
      register(app);

      await handlerPromise();
      expect(response.code).toHaveBeenCalledWith(400);
      expect(db.prepare('SELECT tag FROM tag_configs').all()).toEqual([{ tag: '#old' }]);
    }
  );

  it('accepts null color values', async () => {
    const response = mockResponse();
    const request: any = {
      body: [
        {
          tag: '#a',
          color: null,
          useForImageBorder: true,
          useForTextColor: false,
          useForImageBadge: false,
          weight: 1,
        },
      ],
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);
    const db = getDatabase();
    db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('user', 'token');

    const { register } = await import('./update-tag-management-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith(request.body);
  });
});
