import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { getDatabase } from '../core/database/database';
import { findCollectionItemByExternalId } from '../core/database/repositories/collection';
import { getApiItemHash } from '../core/database/repositories/collection/collection-mapper';
import { getUserShareCode } from '../core/database/repositories/user-repository';
import { insertLibraryShare, insertShare } from '../../test/mocks/share-mock';
import { replaceCollectionItemSelections, upsertShare } from '../core/database/repositories/share-repository';
import {
  deleteTrackingSeasonsByExternalId,
  replaceTrackingSeasonsByExternalId,
} from '../core/database/repositories/tracking-season-repository';
import type { CollectionItemRow } from '../core/database/repositories/collection/collection-model';
import { metadataServiceResponse } from '../../test/mocks/metadata-service-response-mock';

const insertUser = (usernameHash: string) => {
  getDatabase().prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run(usernameHash, 'token');
};

const albumId = 'f509c5ff-ad54-4dde-b61e-24f750965835';
const albumIdentity = { externalIdentitySource: 'musicbrainz', externalIdentityId: albumId };

const insertItem = (
  usernameHash: string,
  externalItemId: string,
  tags: string[],
  listType = 'up-next',
  contentType = 'series',
  provider = 'omdb'
) => {
  const db = getDatabase();
  const canonicalItemId = `${provider}:${externalItemId}`;
  const result = db
    .prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash, content_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      usernameHash,
      provider,
      externalItemId,
      canonicalItemId,
      listType,
      'Title',
      'title',
      '',
      '',
      '',
      'hash',
      contentType
    );
  const itemId = Number(result.lastInsertRowid);
  db.prepare(
    `INSERT OR IGNORE INTO external_item_identities
      (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
     VALUES (?, ?, ?, ?, ?)`
  ).run(usernameHash, canonicalItemId, provider === 'omdb' ? 'imdb' : provider, externalItemId, 'alias');
  if (listType === 'tracking') {
    db.prepare('INSERT INTO collection_item_tracker_state (item_id, completed_at) VALUES (?, ?)').run(itemId, null);
  }
  for (const tag of tags) {
    db.prepare('INSERT INTO collection_item_tags (item_id, tag) VALUES (?, ?)').run(itemId, tag);
  }
};

describe('add-tracking-item-api', () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    delete process.env.OMDB_API_KEY;
  });

  it.each([
    { sourceListType: 'up-next', ownerShareCode: ['other', 'other'] },
    { sourceListType: 'up-next', ownerShareCode: '' },
    { sourceListType: ['library', 'up-next'] },
    { sourceListType: 'invalid' },
    { sourceListType: 'up-next', completeSeries: 'true' },
    { sourceListType: 'up-next', completeSeries: 'yes' },
    { sourceListType: 'up-next', completeSeries: ['false', 'true'] },
  ])('does not move the caller’s item for an invalid source %j', async (query) => {
    insertUser('user');
    insertItem('user', 'tt-1', []);
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' }, query },
      response
    );
    const { register } = await import('./add-tracking-item-api');
    register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
    expect(getDatabase().prepare('SELECT list_type FROM collection_items').pluck().all()).toEqual(['up-next']);
  });

  it('moves an own watch later series to tracking and fetches metadata', async () => {
    process.env.OMDB_API_KEY = 'key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] }))
    );
    insertUser('user');
    insertItem('user', 'tt-1', ['#series', '#watchlist']);

    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' },
      query: { sourceListType: 'up-next' },
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        IMDbId: 'tt-1',
        listType: 'tracking',
        contentType: 'series',
        tags: ['#series', '#watchlist'],
      }),
    });
    expect(
      getDatabase()
        .prepare('SELECT 1 FROM collection_items WHERE username_hash = ? AND external_item_id = ? AND list_type = ?')
        .get('user', 'tt-1', 'up-next')
    ).toBeUndefined();
    expect(
      getDatabase()
        .prepare(
          `SELECT series_tracking_seasons.season, series_tracking_seasons.episodes
           FROM series_tracking_seasons
           INNER JOIN collection_items ON collection_items.id = series_tracking_seasons.item_id
            WHERE collection_items.external_item_id = ?`
        )
        .all('tt-1')
    ).toEqual([{ season: 1, episodes: 2 }]);
    const current = findCollectionItemByExternalId(getDatabase(), 'user', 'omdb', 'tt-1', 'tracking')!;
    expect(response.send).toHaveBeenCalledWith({ item: expect.objectContaining({ hash: getApiItemHash(current) }) });
  });

  it.each([
    { sourceType: 'series', trackerType: 'movie', shared: false },
    { sourceType: 'movie', trackerType: 'series', shared: true },
    { sourceType: 'book', trackerType: 'album', shared: false },
    { sourceType: 'album', trackerType: 'book', shared: false },
  ] as const)(
    'rejects a $sourceType move or copy onto a $trackerType without changing either row',
    async ({ sourceType, trackerType, shared }) => {
      insertUser('user');
      const owner = shared ? 'owner' : 'user';
      const db = getDatabase();
      if (shared) {
        insertUser(owner);
        insertShare(db, owner, 'user', [
          {
            listType: 'up-next',
            contentType: sourceType,
            readMode: 'all',
            canRead: true,
            canCreate: false,
            canUpdate: false,
            canDelete: false,
          },
        ]);
      }
      insertItem(owner, 'tt100001', [], 'up-next', sourceType);
      insertItem('user', 'tt100001', [], 'tracking', trackerType);
      const response = mockResponse();
      const { app, handlerPromise } = buildApp(
        {
          usernameHash: 'user',
          params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt100001' },
          query: {
            sourceListType: 'up-next',
            ownerShareCode: shared ? getUserShareCode(owner) : undefined,
            markCompleted: true,
          },
        },
        response
      );
      const { register } = await import('./add-tracking-item-api');
      register(app);
      await handlerPromise();
      expect(response.code).toHaveBeenCalledWith(409);
      expect(
        db.prepare('SELECT username_hash, list_type, content_type FROM collection_items ORDER BY id').all()
      ).toEqual([
        { username_hash: owner, list_type: 'up-next', content_type: sourceType },
        { username_hash: 'user', list_type: 'tracking', content_type: trackerType },
      ]);
      expect(db.prepare('SELECT completed_at FROM collection_item_tracker_state').all()).toEqual([
        { completed_at: null },
      ]);
    }
  );

  it.each([
    { externalIdentitySource: 'tmdb', externalIdentityId: '603' },
    { externalIdentitySource: 'isbn', externalIdentityId: '9780306406156' },
    { externalIdentitySource: 'openlibrary', externalIdentityId: 'OL123' },
  ])('returns 400 for invalid $externalIdentitySource identity', async (params) => {
    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params,
      query: { sourceListType: 'up-next' },
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('copies an own library series to tracking and fetches metadata', async () => {
    process.env.OMDB_API_KEY = 'key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] }))
    );
    insertUser('user');
    insertItem('user', 'tt-1', ['#series'], 'library');

    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' },
      query: {},
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        IMDbId: 'tt-1',
        listType: 'tracking',
        contentType: 'series',
        tags: ['#series'],
      }),
    });
    expect(
      getDatabase()
        .prepare('SELECT 1 FROM collection_items WHERE username_hash = ? AND external_item_id = ? AND list_type = ?')
        .get('user', 'tt-1', 'library')
    ).toEqual({ 1: 1 });
    expect(
      getDatabase()
        .prepare(
          `SELECT series_tracking_seasons.season, series_tracking_seasons.episodes
           FROM series_tracking_seasons
           INNER JOIN collection_items ON collection_items.id = series_tracking_seasons.item_id
            WHERE collection_items.external_item_id = ? AND collection_items.list_type = ?`
        )
        .all('tt-1', 'tracking')
    ).toEqual([{ season: 1, episodes: 2 }]);
  });

  it('fetches series metadata by default when the query flag is omitted', async () => {
    process.env.OMDB_API_KEY = 'key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] }))
    );
    insertUser('user');
    insertItem('user', 'tt-1', ['#series'], 'library');

    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' },
      query: {},
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(
      getDatabase()
        .prepare(
          `SELECT series_tracking_seasons.season, series_tracking_seasons.episodes
           FROM series_tracking_seasons
           INNER JOIN collection_items ON collection_items.id = series_tracking_seasons.item_id
            WHERE collection_items.external_item_id = ? AND collection_items.list_type = ?`
        )
        .all('tt-1', 'tracking')
    ).toEqual([{ season: 1, episodes: 2 }]);
  });

  it.each([false, true])('respects manual seasons during copying (cleared: %s)', async (cleared) => {
    insertUser('user');
    insertItem('user', 'tt-1', [], 'library');
    vi.stubGlobal('fetch', async () => {
      replaceTrackingSeasonsByExternalId(getDatabase(), 'user', 'omdb', 'tt-1', [{ season: 1, episodes: 3 }]);
      if (cleared) getDatabase().prepare('DELETE FROM series_tracking_seasons').run();
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' } },
      mockResponse()
    );
    const { register } = await import('./add-tracking-item-api');
    register(app);
    await handlerPromise();
    expect(getDatabase().prepare('SELECT episodes FROM series_tracking_seasons').all()).toEqual(
      cleared ? [] : [{ episodes: 3 }]
    );
  });

  it.each(['unchanged', 'clear', 'replacement', 'unavailable'])(
    'binds completion to the copied series: %s',
    async (change) => {
      insertUser('user');
      insertItem('user', 'tt-1', [], 'library');
      const db = getDatabase();
      const fetch = vi.fn(async () => {
        if (change === 'unavailable') return metadataServiceResponse({ seasons: [] });
        if (change === 'clear') deleteTrackingSeasonsByExternalId(db, 'user', 'omdb', 'tt-1');
        if (change === 'replacement') {
          db.prepare("DELETE FROM collection_items WHERE list_type = 'tracking'").run();
          insertItem('user', 'tt-1', [], 'tracking');
          replaceTrackingSeasonsByExternalId(db, 'user', 'omdb', 'tt-1', [{ season: 1, episodes: 3 }]);
          db.prepare(
            "INSERT INTO series_completed_episodes (item_id, season, episode) SELECT id, 1, 1 FROM collection_items WHERE list_type = 'tracking'"
          ).run();
        }
        return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
      });
      vi.stubGlobal('fetch', fetch);
      const response = mockResponse();
      const { app, handlerPromise } = buildApp(
        {
          usernameHash: 'user',
          params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' },
          query: { completeSeries: 'true' },
        },
        response
      );
      (await import('./add-tracking-item-api')).register(app);
      await handlerPromise();
      expect(fetch).toHaveBeenCalledOnce();
      if (change === 'unchanged')
        expect(response.send).toHaveBeenCalledWith({
          item: expect.objectContaining({ watchedAt: expect.any(String) }),
        });
      else if (change === 'unavailable') {
        expect(response.code).toHaveBeenCalledWith(400);
        expect(findCollectionItemByExternalId(db, 'user', 'omdb', 'tt-1', 'tracking')).toMatchObject({
          watched_at: null,
        });
      } else expect(response.code).toHaveBeenCalledWith(change === 'clear' ? 409 : 404);
      expect(db.prepare('SELECT episode FROM series_completed_episodes ORDER BY episode').pluck().all()).toEqual(
        change === 'unchanged' ? [1, 2] : change === 'replacement' ? [1] : []
      );
      if (change === 'clear') expect(db.prepare('SELECT * FROM series_tracking_seasons').all()).toEqual([]);
    }
  );

  it('does not initialize a replacement tracker with the same provider and ID', async () => {
    insertUser('user');
    insertItem('user', 'tt-1', [], 'library');
    const db = getDatabase();
    let originalId: unknown;
    vi.stubGlobal('fetch', async () => {
      originalId = db.prepare("DELETE FROM collection_items WHERE list_type = 'tracking' RETURNING id").pluck().get();
      insertItem('user', 'tt-1', [], 'tracking');
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' } },
      response
    );
    const { register } = await import('./add-tracking-item-api');
    register(app);
    await handlerPromise();
    expect(originalId).toBeTypeOf('number');
    expect(db.prepare("SELECT id FROM collection_items WHERE list_type='tracking'").pluck().get()).not.toBe(originalId);
    expect(db.prepare('SELECT * FROM series_tracking_seasons').all()).toEqual([]);
    expect(response.send).toHaveBeenCalledWith({ item: expect.objectContaining({ listType: 'tracking' }) });
  });

  it('copies a readable shared library series and keeps the shared source item', async () => {
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: true });
    insertItem('owner', 'tt-1', ['#series'], 'library');

    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' },
      query: { ownerShareCode: getUserShareCode('owner') },
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ IMDbId: 'tt-1', listType: 'tracking' }),
    });
    expect(
      getDatabase()
        .prepare(
          'SELECT username_hash, list_type FROM collection_items WHERE external_item_id = ? ORDER BY username_hash'
        )
        .all('tt-1')
    ).toEqual([
      { username_hash: 'owner', list_type: 'library' },
      { username_hash: 'user', list_type: 'tracking' },
    ]);
  });

  it.each(['library', 'up-next'])(
    'copies only a selected shared %s source and keeps the original',
    async (sourceListType) => {
      insertUser('user');
      insertUser('owner');
      insertItem('owner', 'tt-1', ['#series'], sourceListType);
      insertItem('owner', 'tt-2', ['#series'], sourceListType);
      upsertShare(getDatabase(), 'owner', 'user', []);
      const selectedItem = getDatabase()
        .prepare("SELECT * FROM collection_items WHERE username_hash = 'owner' AND external_item_id = 'tt-1'")
        .get() as CollectionItemRow;
      replaceCollectionItemSelections(getDatabase(), 'owner', selectedItem, [
        {
          sharedWithUsernameHash: 'user',
          permissions: { canRead: true, canCreate: false, canUpdate: false, canDelete: false },
        },
      ]);
      const { register } = await import('./add-tracking-item-api');

      const selectedResponse = mockResponse();
      const selectedApp = buildApp(
        {
          usernameHash: 'user',
          params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' },
          query: { ownerShareCode: getUserShareCode('owner'), sourceListType },
        },
        selectedResponse
      );
      register(selectedApp.app);
      await selectedApp.handlerPromise();
      expect(selectedResponse.send).toHaveBeenCalledWith({
        item: expect.objectContaining({ externalItemId: 'tt-1', listType: 'tracking' }),
      });
      expect(getDatabase().prepare('SELECT list_type FROM collection_items WHERE id = ?').get(selectedItem.id)).toEqual(
        {
          list_type: sourceListType,
        }
      );

      const hiddenResponse = mockResponse();
      const hiddenApp = buildApp(
        {
          usernameHash: 'user',
          params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-2' },
          query: { ownerShareCode: getUserShareCode('owner'), sourceListType },
        },
        hiddenResponse
      );
      register(hiddenApp.app);
      await hiddenApp.handlerPromise();
      expect(hiddenResponse.code).toHaveBeenCalledWith(403);
    }
  );

  it('returns 403 when copying from a shared library without read permission', async () => {
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: false });
    insertItem('owner', 'tt-1', ['#series'], 'library');

    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' },
      query: { ownerShareCode: getUserShareCode('owner') },
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
    expect(response.send).toHaveBeenCalledWith();
  });

  it('moves a watchlist movie to tracking', async () => {
    insertUser('user');
    insertItem('user', 'tt-1', ['#movie', '#watchlist'], 'up-next', 'movie');

    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' },
      query: { sourceListType: 'up-next' },
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ IMDbId: 'tt-1', listType: 'tracking', contentType: 'movie' }),
    });
    expect(
      getDatabase()
        .prepare('SELECT 1 FROM collection_items WHERE username_hash = ? AND external_item_id = ? AND list_type = ?')
        .get('user', 'tt-1', 'up-next')
    ).toBeUndefined();
  });

  it('copies an own music album to tracking as uncompleted', async () => {
    insertUser('user');
    insertItem('user', albumId, ['#album'], 'music', 'album', 'musicbrainz');

    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params: albumIdentity,
      query: { sourceListType: 'music', markCompleted: false },
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        externalItemId: albumId,
        listType: 'tracking',
        contentType: 'album',
        watched: false,
      }),
    });
    expect(
      getDatabase()
        .prepare(
          'SELECT list_type FROM collection_items WHERE username_hash = ? AND external_item_id = ? ORDER BY list_type'
        )
        .all('user', albumId)
    ).toEqual([{ list_type: 'music' }, { list_type: 'tracking' }]);
  });

  it('copies a readable shared music album to requester tracking as uncompleted', async () => {
    insertUser('user');
    insertUser('owner');
    insertShare(getDatabase(), 'owner', 'user', [
      {
        listType: 'music',
        contentType: 'album',
        canRead: true,
        canCreate: false,
        canUpdate: false,
        canDelete: false,
        readMode: 'all',
      },
    ]);
    insertItem('owner', albumId, ['#album'], 'music', 'album', 'musicbrainz');

    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params: albumIdentity,
      query: { sourceListType: 'music', ownerShareCode: getUserShareCode('owner'), markCompleted: false },
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ externalItemId: albumId, listType: 'tracking', watched: false }),
    });
    expect(
      getDatabase()
        .prepare(
          'SELECT username_hash, list_type FROM collection_items WHERE external_item_id = ? ORDER BY username_hash'
        )
        .all(albumId)
    ).toEqual([
      { username_hash: 'owner', list_type: 'music' },
      { username_hash: 'user', list_type: 'tracking' },
    ]);
  });

  it('moves an own up-next album to tracking as uncompleted', async () => {
    insertUser('user');
    insertItem('user', albumId, ['#album'], 'up-next', 'album', 'musicbrainz');

    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params: albumIdentity,
      query: { sourceListType: 'up-next', markCompleted: false },
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ externalItemId: albumId, listType: 'tracking', watched: false }),
    });
    expect(
      getDatabase()
        .prepare('SELECT list_type FROM collection_items WHERE username_hash = ? AND external_item_id = ?')
        .all('user', albumId)
    ).toEqual([{ list_type: 'tracking' }]);
  });

  it('removes watch later series when it already exists in tracking', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    insertUser('user');
    insertItem('user', 'tt-1', ['#series', '#watchlist']);
    insertItem('user', 'tt-1', ['#series'], 'tracking');

    const response = mockResponse();
    const request: any = {
      usernameHash: 'user',
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-1' },
      query: { sourceListType: 'up-next' },
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./add-tracking-item-api');
    register(app);

    await handlerPromise();
    expect(fetch).not.toHaveBeenCalled();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ IMDbId: 'tt-1', listType: 'tracking' }),
    });
    expect(
      getDatabase()
        .prepare('SELECT 1 FROM collection_items WHERE username_hash = ? AND external_item_id = ? AND list_type = ?')
        .get('user', 'tt-1', 'up-next')
    ).toBeUndefined();
  });
});
