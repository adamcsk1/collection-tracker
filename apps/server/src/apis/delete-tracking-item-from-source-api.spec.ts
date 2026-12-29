import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { getDatabase } from '../core/database/database';
import { findCollectionItemByExternalId } from '../core/database/repositories/collection';
import { toApiItem } from '../core/database/repositories/collection/collection-mapper';
import { register } from './delete-tracking-item-from-source-api';

describe('delete-tracking-item-from-source-api', () => {
  const source = { sourceExternalProvider: 'omdb', sourceExternalItemId: 'series' };
  const tracker = () => {
    const database = getDatabase();
    return toApiItem(database, findCollectionItemByExternalId(database, 'user', 'omdb', 'series', 'tracking')!);
  };
  const remove = async (query: object) => {
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      {
        usernameHash: 'user',
        params: { externalIdentitySource: 'omdb', externalIdentityId: 'series' },
        query,
      },
      response
    );
    register(app);
    await handlerPromise();
    return response.code;
  };

  beforeEach(() => {
    const db = getDatabase();
    db.prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
    db.prepare(
      `INSERT INTO collection_items
       (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
       VALUES ('user', 'omdb', 'series', 'omdb:series', 'tracking', 'series', 'Title', 'title', '', '', '', 'hash'),
              ('user', 'omdb', 'series', 'omdb:series', 'library', 'series', 'Title', 'title', '', '', '', 'hash'),
              ('user', 'omdb', 'other', 'omdb:other', 'library', 'series', 'Other', 'other', '', '', '', 'hash')`
    ).run();
  });

  it.each([
    [source, 400],
    [{ ...source, hash: ['first', 'second'] }, 400],
    [{ hash: 'hash' }, 400],
    [{ hash: 'hash', sourceOwnerShareCode: 'owner' }, 400],
    [{ hash: 'hash', ...source, sourceExternalItemId: ['first', 'second'] }, 400],
    [{ hash: 'hash', ...source, sourceOwnerShareCode: '' }, 400],
    [{ hash: 'hash', ...source, ownerShareCode: 'other' }, 400],
    [{ hash: 'hash', ...source, sourceExternalItemId: 'missing' }, 404],
    [{ hash: 'hash', ...source, sourceExternalItemId: 'other' }, 409],
    [{ hash: 'stale', ...source }, 409],
  ] as const)('leaves the tracker intact for %j', async (query, status) => {
    expect(await remove(query)).toHaveBeenCalledWith(status);
    expect(getDatabase().prepare("SELECT 1 FROM collection_items WHERE list_type = 'tracking'").get()).toBeDefined();
  });

  it('rejects confirmation from before a partial episode save or a same-count progress change', async () => {
    const database = getDatabase();
    const itemId = findCollectionItemByExternalId(database, 'user', 'omdb', 'series', 'tracking')!.id;
    database.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 5)').run(itemId);
    const before = tracker();
    database.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 1)').run(itemId);
    expect(await remove({ hash: before.hash, ...source })).toHaveBeenCalledWith(409);
    const partial = tracker();
    database.prepare('UPDATE series_completed_episodes SET episode = 2 WHERE item_id = ?').run(itemId);
    expect(await remove({ hash: partial.hash, ...source })).toHaveBeenCalledWith(409);
    expect(database.prepare('SELECT episode FROM series_completed_episodes').pluck().all()).toEqual([2]);
  });

  it('rejects confirmation against a replacement tracker with identical content', async () => {
    const database = getDatabase();
    const original = tracker();
    database.prepare("DELETE FROM collection_items WHERE list_type = 'tracking'").run();
    database
      .prepare(
        `INSERT INTO collection_items
       (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
       VALUES ('user', 'omdb', 'series', 'omdb:series', 'tracking', 'series', 'Title', 'title', '', '', '', 'hash')`
      )
      .run();
    expect(await remove({ hash: original.hash, ...source })).toHaveBeenCalledWith(409);
    expect(tracker().hash).not.toEqual(original.hash);
  });

  it('removes only the tracker after rechecking the source and hash', async () => {
    expect(await remove({ hash: tracker().hash, ...source })).toHaveBeenCalledWith(204);
    expect(getDatabase().prepare('SELECT list_type FROM collection_items').pluck().all()).toEqual([
      'library',
      'library',
    ]);
  });
});
