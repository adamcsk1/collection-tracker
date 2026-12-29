import { describe, expect, it } from 'vitest';
import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { getDatabase } from '../core/database/database';
import { register } from './collection-items-search-api';

const search = async (body: unknown, query = {}) => {
  const response = mockResponse();
  const { app, handlerPromise } = buildApp({ usernameHash: 'viewer', body, query }, response);
  register(app);
  await handlerPromise();
  return response;
};

describe('collection-items-search-api', () => {
  process.env.COOKIE_SECRET = 'search-api-secret';

  it('applies activity, literal tag, and boolean filters only to owned items', async () => {
    getDatabase().exec(`
      INSERT INTO users (username_hash, user_token_hash) VALUES ('viewer', 'one'), ('other', 'two');
      INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, title, title_lower, year,
         description, image, content_hash, planned_year, favorite)
      VALUES
        ('viewer', 'omdb', 'tt1', 'omdb:tt1', 'Match', 'match', '', '', '', 'one', 2026, 0),
        ('viewer', 'omdb', 'tt2', 'omdb:tt2', 'Favorite', 'favorite', '', '', '', 'two', 2026, 1),
        ('viewer', 'omdb', 'tt3', 'omdb:tt3', 'Earlier', 'earlier', '', '', '', 'three', 2025, 0),
        ('other', 'omdb', 'tt4', 'omdb:tt4', 'Private', 'private', '', '', '', 'four', 2026, 0);
      INSERT INTO collection_item_tags (item_id, tag) SELECT id, '#red,blue' FROM collection_items;
    `);
    const response = await search({
      activityYear: 2026,
      activityStatus: 'planned',
      tags: ['#red,blue'],
      favorite: false,
    });
    expect(response.send).toHaveBeenCalledWith({
      data: [expect.objectContaining({ title: 'Match' })],
      page: { limit: 50, hasMore: false, nextCursor: null },
    });
  });

  it.each([
    null,
    [],
    'query',
    { listFormat: 'repeated' },
    { unknown: true },
    { tags: '#red,#blue' },
    { genres: ['Drama', null] },
    { tags: Array(101).fill('') },
    { genres: Array(101).fill('') },
    { favorite: 'false' },
    { limit: '10' },
    { limit: 101 },
    { limit: 1.5 },
    { cursor: 'x'.repeat(9217) },
    { orderBy: 'rating' },
    { activityYear: '2026', activityStatus: 'completed' },
    { activityYear: 2026 },
    { activityYear: 2026, activityStatus: 'planned', activityMonth: 1 },
  ])('rejects invalid search inputs (case %$)', async (body) => {
    expect((await search(body)).code).toHaveBeenCalledWith(400);
  });

  it('does not silently ignore filters in the query string', async () => {
    expect((await search({}, { shared: 'mine' })).code).toHaveBeenCalledWith(400);
  });

  it('returns the same invalid-cursor detail as GET', async () => {
    const response = await search({ cursor: 'malformed' });
    expect(response.code).toHaveBeenCalledWith(400);
    expect(response.send).toHaveBeenCalledWith({ error: 'Invalid cursor' });
  });
});
