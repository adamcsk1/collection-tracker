import { describe, expect, it } from 'vitest';
import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { trackerHash } from '../../test/mocks/tracker-hash-mock';
import { insertLibraryShare } from '../../test/mocks/share-mock';
import { getDatabase } from '../core/database/database';
import { getUserShareCode } from '../core/database/repositories/user-repository';
import { register } from './delete-tracking-completed-item-from-source-api';

describe('delete-tracking-completed-item-from-source-api', () => {
  const clear = async (query: object) => {
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      {
        usernameHash: 'user',
        params: { externalIdentitySource: 'omdb', externalIdentityId: 'tracked' },
        query,
      },
      response
    );
    register(app);
    await handlerPromise();
    return response.code;
  };

  it.each([
    {},
    { sourceExternalProvider: 'omdb' },
    { hash: 'hash' },
    { sourceExternalProvider: 'omdb', sourceExternalItemId: 'tracked' },
  ])('rejects missing or unexpected fields %j', async (query) => {
    expect(await clear(query)).toHaveBeenCalledWith(400);
  });

  it('rejects series completion deletion even through a valid source', async () => {
    const database = getDatabase();
    database.exec(`
      INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token');
      INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
      VALUES ('user', 'omdb', 'tracked', 'omdb:tracked', 'library', 'series', '', '', '', '', '', 'hash'),
             ('user', 'omdb', 'tracked', 'omdb:tracked', 'tracking', 'series', '', '', '', '', '', 'hash');
      INSERT INTO collection_item_tracker_state (item_id, completed_at)
        SELECT id, CURRENT_TIMESTAMP FROM collection_items WHERE list_type = 'tracking';
    `);
    expect(
      await clear({ sourceExternalProvider: 'omdb', sourceExternalItemId: 'tracked', hash: trackerHash('tracked') })
    ).toHaveBeenCalledWith(400);
    expect(database.prepare('SELECT completed_at FROM collection_item_tracker_state').pluck().get()).toBeTruthy();
  });

  it('requires a readable, unambiguous source when undoing completion through a shared movie', async () => {
    const db = getDatabase();
    db.prepare(
      "INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token'), ('owner', 'owner-token')"
    ).run();
    db.prepare(
      `INSERT INTO collection_items
       (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash)
       VALUES ('owner', 'omdb', 'source', 'omdb:source', 'library', '', '', '', '', '', 'hash'),
              ('user', 'omdb', 'source', 'omdb:source', 'wishlist', '', '', '', '', '', 'hash'),
              ('user', 'omdb', 'tracked', 'omdb:tracked', 'tracking', '', '', '', '', '', 'hash')`
    ).run();
    db.prepare(
      `INSERT INTO collection_item_tracker_state (item_id, completed_at)
       SELECT id, CURRENT_TIMESTAMP FROM collection_items WHERE list_type = 'tracking'`
    ).run();
    db.prepare(
      `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
       VALUES ('owner', 'omdb:source', 'omdb', 'tracked')`
    ).run();
    const source = {
      hash: trackerHash('tracked'),
      sourceOwnerShareCode: getUserShareCode('owner'),
      sourceExternalProvider: 'omdb',
      sourceExternalItemId: 'source',
    };
    insertLibraryShare(db, 'owner', 'user');
    expect(await clear(source)).toHaveBeenCalledWith(409);
    db.prepare("DELETE FROM collection_items WHERE list_type = 'wishlist'").run();
    db.prepare('DELETE FROM user_share_grants').run();
    expect(await clear(source)).toHaveBeenCalledWith(403);
    expect(db.prepare('SELECT completed_at FROM collection_item_tracker_state').pluck().get()).toBeTruthy();
    insertLibraryShare(db, 'owner', 'user');
    expect(await clear({ ...source, hash: 'stale' })).toHaveBeenCalledWith(409);
    expect(await clear(source)).toHaveBeenCalledWith(204);
    expect(db.prepare("SELECT 1 FROM collection_items WHERE list_type = 'tracking'").get()).toBeUndefined();
  });
});
