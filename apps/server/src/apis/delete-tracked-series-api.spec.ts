import { describe, expect, it } from 'vitest';
import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { getDatabase } from '../core/database/database';
import { register } from './delete-tracked-series-api';

describe('delete-tracked-series-api', () => {
  it('removes only the caller’s tracked series and their episodes', async () => {
    const db = getDatabase();
    db.prepare(
      "INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token'), ('other', 'other-token')"
    ).run();
    const insert = db.prepare(
      `INSERT INTO collection_items
       (username_hash, external_provider, external_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
       VALUES (?, 'omdb', ?, ?, ?, 'Title', 'title', '', '', '', 'hash')`
    );
    const seriesId = insert.run('user', 'series', 'tracking', 'series').lastInsertRowid;
    insert.run('user', 'series', 'library', 'series');
    insert.run('other', 'series', 'tracking', 'series');
    for (const media of ['movie', 'book', 'album']) insert.run('user', media, 'tracking', media);
    db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 5)').run(seriesId);
    db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 1)').run(seriesId);
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    register(app);
    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ changedCount: 1 });
    expect(db.prepare('SELECT id FROM collection_items WHERE id = ?').get(seriesId)).toBeUndefined();
    expect(db.prepare('SELECT COUNT(*) FROM collection_items').pluck().get()).toBe(5);
    expect(db.prepare('SELECT * FROM series_tracking_seasons').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM series_completed_episodes').all()).toEqual([]);
  });

  it('rejects unexpected filters', async () => {
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user', query: { ownerShareCode: 'other' } }, response);
    register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });
});
