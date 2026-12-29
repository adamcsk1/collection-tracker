import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import type { CollectionItemChangeApiModel } from '@shared/models/api-model';
import { getDatabase } from '../core/database/database';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { insertLibraryShare } from '../../test/mocks/share-mock';
import { findCollectionItemByExternalId, insertCollectionItem } from '../core/database/repositories/collection';
import { getApiItemHash } from '../core/database/repositories/collection/collection-mapper';
import { replaceCollectionItemSelections, upsertShare } from '../core/database/repositories/share-repository';
import type { CollectionItemRow } from '../core/database/repositories/collection/collection-model';
import { metadataServiceResponse } from '../../test/mocks/metadata-service-response-mock';
import { replaceTrackingSeasonsByExternalId } from '../core/database/repositories/tracking-season-repository';

const insertUser = (usernameHash = 'user') => {
  getDatabase()
    .prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)')
    .run(usernameHash, `${usernameHash}-token`);
};

const item: CollectionItemChangeApiModel = {
  image: 'poster.jpg',
  title: 'Custom File',
  genre: ['Drama'],
  IMDbId: 'tt0000001',
  externalProvider: 'omdb',
  externalItemId: 'tt0000001',
  tags: [],
  year: '2024',
  rate: '7.1',
  rottenTomatoesRate: '96%',
  metacriticRate: '85/100',
  userRate: 8.7,
  actors: 'Actor One, Actor Two',
  plot: 'Plot',
  contentType: 'movie',
  favorite: false,
};

describe('create-api', () => {
  afterEach(() => {
    delete process.env.OMDB_API_KEY;
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.clearAllMocks();
  });

  it.each([{ targetOwnerShareCode: ['other'] }, { targetOwnerShareCode: '' }, { listType: 'unknown' }])(
    'rejects invalid scope %j without creating in the caller’s library',
    async (scope) => {
      insertUser();
      const response = mockResponse();
      const { app, handlerPromise } = buildApp({ body: { ...item, ...scope }, usernameHash: 'user' }, response);
      const { register } = await import('./create-api');
      register(app);
      await handlerPromise();
      expect(response.code).toHaveBeenCalledWith(400);
      expect(getDatabase().prepare('SELECT id FROM collection_items').all()).toEqual([]);
    }
  );

  it('rejects malformed aliases before creating an item or any identities', async () => {
    insertUser();
    const response = mockResponse();
    const body = { ...item, externalIds: [{ source: 'isbn', id: '9780306406158' }] };
    const { app, handlerPromise } = buildApp({ body, usernameHash: 'user' }, response);
    (await import('./create-api')).register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
    expect(getDatabase().prepare('SELECT id FROM collection_items').all()).toEqual([]);
    expect(getDatabase().prepare('SELECT * FROM external_item_identities').all()).toEqual([]);
  });

  it('returns 400 when content is missing', async () => {
    const response = mockResponse();
    const request: any = { body: {}, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 400 when body is missing', async () => {
    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('creates a DB item and returns it', async () => {
    insertUser();
    const response = mockResponse();
    const request: any = { body: item, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ item: expect.objectContaining({ title: 'Custom File' }) });
    expect(
      getDatabase()
        .prepare(
          `SELECT collection_items.title,
             (SELECT value FROM collection_item_external_ratings WHERE item_id = collection_items.id AND source = 'rotten-tomatoes') AS rotten_tomatoes_rate,
             (SELECT value FROM collection_item_external_ratings WHERE item_id = collection_items.id AND source = 'metacritic') AS metacritic_rate
           FROM collection_items WHERE external_item_id = ?`
        )
        .get('tt0000001')
    ).toEqual({
      title: 'Custom File',
      rotten_tomatoes_rate: '96%',
      metacritic_rate: '85/100',
    });
  });

  it('stores canonical identity mappings from external IDs', async () => {
    insertUser();
    const response = mockResponse();
    const request: any = {
      body: {
        ...item,
        externalProvider: 'omdb',
        externalItemId: '603',
        IMDbId: undefined,
        externalIds: [{ source: 'imdb', id: 'tt0133093' }],
      },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(
      getDatabase()
        .prepare(
          'SELECT external_provider, external_item_id, canonical_item_id FROM collection_items WHERE external_provider = ?'
        )
        .get('omdb')
    ).toEqual({ external_provider: 'omdb', external_item_id: '603', canonical_item_id: 'imdb:tt0133093' });
    expect(
      getDatabase()
        .prepare(
          'SELECT external_provider, external_item_id, canonical_item_id FROM external_item_identities WHERE username_hash = ? AND canonical_item_id = ? ORDER BY external_provider, external_item_id'
        )
        .all('user', 'imdb:tt0133093')
    ).toEqual([
      { external_provider: 'imdb', external_item_id: 'tt0133093', canonical_item_id: 'imdb:tt0133093' },
      { external_provider: 'omdb', external_item_id: '603', canonical_item_id: 'imdb:tt0133093' },
    ]);
  });

  it('returns 409 when external IDs match an existing canonical item', async () => {
    insertUser();
    getDatabase()
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'user',
        'omdb',
        'tt0133093',
        'imdb:tt0133093',
        'The Matrix',
        'the matrix',
        '1999',
        'Plot',
        'img.jpg',
        'hash'
      );
    const response = mockResponse();
    const request: any = {
      body: {
        ...item,
        externalProvider: 'omdb',
        externalItemId: '603',
        IMDbId: undefined,
        externalIds: [{ source: 'imdb', id: 'tt0133093' }],
      },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
  });

  it('prefers submitted IMDb identity over an existing provider primary mapping', async () => {
    insertUser();
    getDatabase()
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'user',
        'omdb',
        'tt0133093',
        'imdb:tt0133093',
        'The Matrix',
        'the matrix',
        '1999',
        'Plot',
        'img.jpg',
        'hash'
      );
    getDatabase()
      .prepare(
        `INSERT OR REPLACE INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run('user', 'omdb:603', 'omdb', '603', 'primary');
    const response = mockResponse();
    const request: any = {
      body: {
        ...item,
        externalProvider: 'omdb',
        externalItemId: '603',
        IMDbId: undefined,
        externalIds: [{ source: 'imdb', id: 'tt0133093' }],
      },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
  });

  it('rejects aliases that would join two existing items in another list', async () => {
    insertUser();
    const db = getDatabase();
    insertCollectionItem(db, 'user', 'first', item);
    insertCollectionItem(db, 'user', 'second', { ...item, IMDbId: undefined, externalItemId: 'tt0000002' });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      {
        usernameHash: 'user',
        body: { ...item, listType: 'tracking', externalIds: [{ source: 'omdb', id: 'tt0000002' }] },
      },
      response
    );
    const { register } = await import('./create-api');
    register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
    expect(db.prepare('SELECT COUNT(*) FROM collection_items').pluck().get()).toBe(2);
  });

  it('upgrades existing canonical rows when adding stronger provider identity evidence', async () => {
    insertUser('fallback-user');
    getDatabase()
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'fallback-user',
        'omdb',
        '603',
        'omdb:603',
        'up-next',
        'Provider Movie',
        'provider movie',
        '1999',
        'Plot',
        'img.jpg',
        'old-hash'
      );
    getDatabase()
      .prepare(
        `INSERT OR REPLACE INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run('fallback-user', 'omdb:603', 'omdb', '603', 'primary');
    const response = mockResponse();
    const request: any = {
      body: {
        ...item,
        externalProvider: 'omdb',
        externalItemId: '603',
        IMDbId: undefined,
        externalIds: [{ source: 'imdb', id: 'tt0133093' }],
      },
      usernameHash: 'fallback-user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ canonicalItemId: 'imdb:tt0133093' }),
    });
    expect(
      getDatabase()
        .prepare('SELECT canonical_item_id FROM collection_items WHERE username_hash = ? AND list_type = ?')
        .get('fallback-user', 'up-next')
    ).toEqual({ canonical_item_id: 'imdb:tt0133093' });
    expect(
      getDatabase()
        .prepare(
          'SELECT canonical_item_id FROM external_item_identities WHERE username_hash = ? AND external_provider = ? AND external_item_id = ?'
        )
        .get('fallback-user', 'imdb', 'tt0133093')
    ).toEqual({ canonical_item_id: 'imdb:tt0133093' });
  });

  it('returns 409 instead of inserting when provider evidence resolves to a same-list primary item', async () => {
    insertUser();
    getDatabase()
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'user',
        'omdb',
        '603',
        'omdb:603',
        'Provider Movie',
        'provider movie',
        '1999',
        'Plot',
        'img.jpg',
        'old-hash'
      );
    getDatabase()
      .prepare(
        `INSERT OR REPLACE INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run('user', 'omdb:603', 'omdb', '603', 'primary');
    const response = mockResponse();
    const request: any = {
      body: {
        ...item,
        externalProvider: 'omdb',
        externalItemId: '603',
        IMDbId: undefined,
        externalIds: [{ source: 'imdb', id: 'tt0133093' }],
      },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();

    expect(response.code).toHaveBeenCalledWith(409);
    expect(
      getDatabase().prepare('SELECT COUNT(*) as count FROM collection_items WHERE username_hash = ?').get('user')
    ).toEqual({ count: 1 });
  });

  it('creates a watch later item using listType', async () => {
    insertUser();
    const response = mockResponse();
    const request: any = { body: { ...item, listType: 'up-next' }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ title: 'Custom File', listType: 'up-next', contentType: 'movie', tags: [] }),
    });
    expect(
      getDatabase().prepare('SELECT list_type FROM collection_items WHERE external_item_id = ?').get('tt0000001')
    ).toEqual({ list_type: 'up-next' });
  });

  it('creates a wishlist item using listType', async () => {
    insertUser();
    const response = mockResponse();
    const request: any = { body: { ...item, listType: 'wishlist' }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ title: 'Custom File', listType: 'wishlist', contentType: 'movie', tags: [] }),
    });
  });

  it('creates a tracking item using listType', async () => {
    insertUser();
    const response = mockResponse();
    const request: any = { body: { ...item, contentType: 'series', listType: 'tracking' }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        title: 'Custom File',
        listType: 'tracking',
        contentType: 'series',
        tags: [],
      }),
    });
  });

  it.each([false, true])('respects manual progress during creation (cleared: %s)', async (cleared) => {
    insertUser();
    const db = getDatabase();
    vi.stubGlobal('fetch', async () => {
      replaceTrackingSeasonsByExternalId(db, 'user', 'omdb', item.externalItemId, [{ season: 1, episodes: 3 }]);
      db.prepare(
        'INSERT INTO series_completed_episodes (item_id, season, episode) SELECT id, 1, 3 FROM collection_items'
      ).run();
      if (cleared) db.exec('DELETE FROM series_completed_episodes; DELETE FROM series_tracking_seasons');
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      {
        usernameHash: 'user',
        body: { ...item, contentType: 'series', listType: 'tracking' },
      },
      response
    );
    const { register } = await import('./create-api');
    register(app);
    await handlerPromise();
    const current = findCollectionItemByExternalId(db, 'user', 'omdb', item.externalItemId, 'tracking')!;
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ listType: 'tracking', hash: getApiItemHash(current) }),
    });
    expect(db.prepare('SELECT episodes FROM series_tracking_seasons').pluck().all()).toEqual(cleared ? [] : [3]);
    expect(db.prepare('SELECT episode FROM series_completed_episodes').pluck().all()).toEqual(cleared ? [] : [3]);
  });

  it.each(['revoke', 'deselect', 'replace'])(
    'skips pending initialization after a shared create (%s)',
    async (action) => {
      const { getUserShareCode } = await import('../core/database/repositories/user-repository');
      insertUser();
      insertUser('owner');
      const db = getDatabase();
      const series = { ...item, contentType: 'series', listType: 'tracking' } as const;
      upsertShare(db, 'owner', 'user', [
        {
          listType: 'tracking',
          contentType: 'series',
          canCreate: true,
          canRead: true,
          canUpdate: false,
          canDelete: false,
          readMode: 'all',
        },
      ]);
      vi.stubGlobal('fetch', async () => {
        if (action === 'deselect') {
          upsertShare(db, 'owner', 'user', []);
          const sibling = { ...series, IMDbId: 'tt0000002', externalItemId: 'tt0000002' };
          insertCollectionItem(db, 'owner', 'sibling', sibling, 'tracking');
          const row = findCollectionItemByExternalId(db, 'owner', 'omdb', sibling.externalItemId, 'tracking')!;
          replaceCollectionItemSelections(db, 'owner', row, [
            {
              sharedWithUsernameHash: 'user',
              permissions: { canRead: true, canCreate: true, canUpdate: false, canDelete: false },
            },
          ]);
        } else if (action === 'revoke') {
          upsertShare(db, 'owner', 'user', []);
        } else {
          db.prepare("DELETE FROM collection_items WHERE username_hash = 'owner'").run();
          insertCollectionItem(db, 'owner', 'replacement', series, 'tracking');
        }
        return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
      });
      const response = mockResponse();
      const { app, handlerPromise } = buildApp(
        {
          usernameHash: 'user',
          body: { ...series, targetOwnerShareCode: getUserShareCode('owner') },
        },
        response
      );
      const { register } = await import('./create-api');
      register(app);
      await handlerPromise();
      expect(response.send).toHaveBeenCalledWith({ item: expect.objectContaining({ listType: 'tracking' }) });
      expect(db.prepare('SELECT * FROM series_tracking_seasons').all()).toEqual([]);
      if (action === 'replace') {
        expect(db.prepare('SELECT content_hash FROM collection_items').pluck().get()).toBe('replacement');
        const replacement = findCollectionItemByExternalId(db, 'owner', 'omdb', item.externalItemId, 'tracking')!;
        expect(response.send).not.toHaveBeenCalledWith({
          item: expect.objectContaining({ hash: getApiItemHash(replacement) }),
        });
      } else if (action === 'revoke') {
        expect(db.prepare('SELECT * FROM user_share_grants').all()).toEqual([]);
      } else {
        expect(db.prepare('SELECT can_create FROM user_share_grants').pluck().all()).toEqual([1]);
      }
    }
  );

  it('stores fetched series metadata when requested', async () => {
    process.env.OMDB_API_KEY = 'key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(metadataServiceResponse({ seasons: [{ season: 1, episodes: 3 }] }))
    );
    insertUser();
    const response = mockResponse();
    const request: any = {
      body: { ...item, contentType: 'series', listType: 'tracking' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(
      getDatabase()
        .prepare(
          `SELECT series_tracking_seasons.season, series_tracking_seasons.episodes
           FROM series_tracking_seasons
           INNER JOIN collection_items ON collection_items.id = series_tracking_seasons.item_id
           WHERE collection_items.external_item_id = ?`
        )
        .all('tt0000001')
    ).toEqual([{ season: 1, episodes: 3 }]);
  });

  it('still creates a tracking item when metadata fetch fails', async () => {
    process.env.OMDB_API_KEY = 'key';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('OMDb unavailable')));
    insertUser();
    const response = mockResponse();
    const request: any = {
      body: { ...item, contentType: 'series', listType: 'tracking' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        title: 'Custom File',
        listType: 'tracking',
        contentType: 'series',
        tags: [],
      }),
    });
  });

  it('creates a tracking item with a movie type', async () => {
    insertUser();
    const response = mockResponse();
    const request: any = { body: { ...item, listType: 'tracking' }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        listType: 'tracking',
      }),
    });
  });

  it('marks a tracking book completed when created with full page progress', async () => {
    insertUser();
    const response = mockResponse();
    const request: any = {
      body: {
        image: '',
        title: 'Finished Book',
        genre: [],
        externalProvider: 'openlibrary',
        externalItemId: '9780140328721',
        externalIds: [{ source: 'isbn', id: '9780140328721' }],
        tags: [],
        year: '1988',
        rate: '',
        rottenTomatoesRate: '',
        metacriticRate: '',
        userRate: null,
        actors: 'Author',
        plot: 'Plot',
        contentType: 'book',
        favorite: false,
        listType: 'tracking',
        progressCurrent: 240,
        progressTotal: 240,
      },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        listType: 'tracking',
        contentType: 'book',
        progressCurrent: 240,
        progressTotal: 240,
        watchedAt: expect.any(String),
      }),
    });
  });

  it('returns 400 when creating an item without a type tag', async () => {
    const response = mockResponse();
    const request: any = { body: { ...item, contentType: 'other', tags: ['#action'] }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('accepts a former virtual tag as a custom tag when creating an item', async () => {
    insertUser();
    const response = mockResponse();
    const request: any = { body: { ...item, tags: ['#unwatched'] }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ item: expect.objectContaining({ tags: ['#unwatched'] }) });
  });

  it('accepts a former system tag name as a custom tag when creating an item', async () => {
    insertUser();
    const response = mockResponse();
    const request: any = { body: { ...item, tags: ['#movie'] }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ item: expect.objectContaining({ tags: ['#movie'] }) });
  });

  it('creates in a shared library and returns the creator’s own completion status', async () => {
    insertUser('owner');
    insertUser('user');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canCreate: true });
    insertCollectionItem(getDatabase(), 'user', 'tracked', item, 'tracking');
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const response = mockResponse();
    const request = { body: { ...item, targetOwnerShareCode: getUserShareCode('owner') }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ title: 'Custom File', watched: true }),
    });
    expect(
      getDatabase()
        .prepare('SELECT title FROM collection_items WHERE username_hash = ? AND external_item_id = ?')
        .get('owner', 'tt0000001')
    ).toEqual({ title: 'Custom File' });
  });

  it('atomically selects an item created through selected create access', async () => {
    insertUser('owner');
    insertUser('user');
    getDatabase()
      .prepare(
        `INSERT INTO collection_items
         (username_hash, external_provider, external_item_id, list_type, content_type,
          title, title_lower, year, contributors, description, image, content_hash)
         VALUES ('owner', 'imdb', 'anchor', 'library', 'movie', 'Anchor', 'anchor', '', '', '', '', 'anchor')`
      )
      .run();
    upsertShare(getDatabase(), 'owner', 'user', []);
    const anchorItem = getDatabase()
      .prepare("SELECT * FROM collection_items WHERE external_item_id = 'anchor'")
      .get() as CollectionItemRow;
    replaceCollectionItemSelections(getDatabase(), 'owner', anchorItem, [
      {
        sharedWithUsernameHash: 'user',
        permissions: { canRead: true, canCreate: true, canUpdate: false, canDelete: false },
      },
    ]);
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const response = mockResponse();
    const request: any = { body: { ...item, targetOwnerShareCode: getUserShareCode('owner') }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ item: expect.objectContaining({ title: 'Custom File' }) });
    expect(
      getDatabase()
        .prepare(
          `SELECT selection.owner_username_hash, selection.shared_with_username_hash
           FROM user_share_item_selections selection
           INNER JOIN collection_items item ON item.id = selection.collection_item_id
           WHERE item.external_item_id = ?`
        )
        .get('tt0000001')
    ).toEqual({ owner_username_hash: 'owner', shared_with_username_hash: 'user' });
  });

  it('returns 403 when creating in a shared library without create permission', async () => {
    insertUser('owner');
    insertUser('user');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: false });
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const response = mockResponse();
    const request: any = { body: { ...item, targetOwnerShareCode: getUserShareCode('owner') }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
  });

  it('returns 404 when the target shared library does not exist', async () => {
    insertUser('user');
    const response = mockResponse();
    const request: any = { body: { ...item, targetOwnerShareCode: 'missing-share-code' }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('returns 409 when an IMDb identity already exists', async () => {
    insertUser();
    getDatabase()
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('user', 'imdb', 'tt0000001', 'imdb:tt0000001', 'Existing', '', '', '', '', 'hash');
    const response = mockResponse();
    const request: any = { body: item, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
  });

  it('returns 400 when title is invalid', async () => {
    const response = mockResponse();
    const request: any = { body: { ...item, title: '' }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 400 when watch later is combined with favorite', async () => {
    const response = mockResponse();
    const request: any = { body: { ...item, listType: 'up-next', favorite: true }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 400 when wishlist is combined with favorite', async () => {
    const response = mockResponse();
    const request: any = { body: { ...item, listType: 'wishlist', favorite: true }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 400 when watch later is combined with wishlist', async () => {
    const response = mockResponse();
    const request: any = { body: { ...item, favorite: 'yes' }, usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 404 when creating into an unknown shared owner code', async () => {
    insertUser('user');
    const response = mockResponse();
    const request: any = {
      body: { ...item, listType: 'up-next', targetOwnerShareCode: 'missing-share-code' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('returns 403 when creating wishlist without grant for that scope', async () => {
    insertUser('owner');
    insertUser('user');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canCreate: true });
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const response = mockResponse();
    const request: any = {
      body: { ...item, listType: 'wishlist', targetOwnerShareCode: getUserShareCode('owner') },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./create-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
  });
});
