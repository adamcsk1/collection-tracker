import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { CollectionItemChangeApiModel } from '@shared/models/api-model';
import { getDatabase } from '../core/database/database';
import { getItemHash, normalizeItem } from '../core/utils/collection-item-util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { insertLibraryShare } from '../../test/mocks/share-mock';
import { findCollectionItemByExternalId, insertCollectionItem } from '../core/database/repositories/collection';
import { getApiItemHash } from '../core/database/repositories/collection/collection-mapper';
import { replaceCollectionItemSelections, upsertShare } from '../core/database/repositories/share-repository';
import type { CollectionItemRow } from '../core/database/repositories/collection/collection-model';

const COMPLETED_TAG = '#completed';

const insertUser = (usernameHash = 'user') => {
  getDatabase()
    .prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)')
    .run(usernameHash, `${usernameHash}-token`);
};

const insertItem = (hash = 'abc123', usernameHash = 'user', listType = 'library') => {
  const db = getDatabase();
  insertUser(usernameHash);
  const result = db
    .prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash, content_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      usernameHash,
      'omdb',
      'tt-change',
      'imdb:tt-change',
      listType,
      'Old',
      'old',
      '',
      '',
      '',
      hash,
      listType === 'tracking' ? 'series' : 'movie'
    );
  db.prepare(
    `INSERT INTO external_item_identities
      (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
     VALUES (?, ?, ?, ?, ?)`
  ).run(usernameHash, 'imdb:tt-change', 'imdb', 'tt-change', 'alias');
  if (listType === 'tracking') {
    db.prepare('INSERT INTO collection_item_tracker_state (item_id, completed_at) VALUES (?, ?)').run(
      Number(result.lastInsertRowid),
      null
    );
  }
};

const updatedItem: CollectionItemChangeApiModel = {
  image: 'poster.jpg',
  title: 'Updated',
  genre: ['Drama'],
  IMDbId: 'tt-change',
  externalProvider: 'omdb',
  externalItemId: 'tt-change',
  tags: [],
  year: '2024',
  rate: '7.1',
  rottenTomatoesRate: '96%',
  metacriticRate: '85/100',
  userRate: 8.7,
  actors: 'Actor One, Actor Two',
  plot: 'Updated plot',
  contentType: 'movie',
  favorite: false,
};

const updatedItemHash = getItemHash(normalizeItem(updatedItem)!);
const trackerHash = (provider = 'omdb', externalItemId = 'tt-change') =>
  getApiItemHash(findCollectionItemByExternalId(getDatabase(), 'user', provider, externalItemId, 'tracking')!);

describe('change-api', () => {
  it.each([{ ownerShareCode: ['other', 'other'] }, { listType: ['library', 'tracking'] }])(
    'does not edit the caller’s library for an invalid scope %j',
    async (query) => {
      insertItem();
      const response = mockResponse();
      const { app, handlerPromise } = buildApp(
        {
          params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
          query,
          body: { ...updatedItem, hash: 'abc123' },
          usernameHash: 'user',
        },
        response
      );
      const { register } = await import('./change-api');
      register(app);
      await handlerPromise();
      expect(response.code).toHaveBeenCalledWith(400);
      expect(getDatabase().prepare('SELECT title FROM collection_items').pluck().get()).toBe('Old');
    }
  );

  it('includes a preserved planned year in the concurrency hash when an update omits it', async () => {
    const legacyHash = getItemHash(normalizeItem(updatedItem)!);
    const plannedHash = getItemHash(normalizeItem({ ...updatedItem, plannedYear: 2026 })!);
    insertItem(plannedHash);
    getDatabase().prepare('UPDATE collection_items SET planned_year = 2026').run();
    const { register } = await import('./change-api');
    const response = mockResponse();
    const request = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      usernameHash: 'user',
      body: { ...updatedItem, hash: plannedHash },
    };
    const { app, handlerPromise } = buildApp(request, response);
    register(app);
    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ plannedYear: 2026, hash: plannedHash }),
    });
    const staleResponse = mockResponse();
    const stale = buildApp({ ...request, body: { ...updatedItem, hash: legacyHash } }, staleResponse);
    register(stale.app);
    await stale.handlerPromise();
    expect(staleResponse.code).toHaveBeenCalledWith(409);
  });
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it.each([undefined, null, {}])('returns 400 when content is missing: %j', async (body) => {
    const response = mockResponse();
    const request = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body,
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 400 when hash is missing', async () => {
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { content: 'updated' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it.each([
    { externalIdentitySource: 'tmdb', externalIdentityId: '603' },
    { externalIdentitySource: 'isbn', externalIdentityId: '9780306406156' },
  ])('returns 400 for invalid $externalIdentitySource identity', async (params) => {
    const response = mockResponse();
    const request: any = {
      params,
      body: { ...updatedItem, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('updates an existing DB item when hash matches', async () => {
    insertItem();
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ title: 'Updated', hash: updatedItemHash }),
    });
    expect(
      getDatabase()
        .prepare(
          `SELECT collection_items.title,
             (SELECT value FROM collection_item_external_ratings WHERE item_id = collection_items.id AND source = 'rotten-tomatoes') AS rotten_tomatoes_rate,
             (SELECT value FROM collection_item_external_ratings WHERE item_id = collection_items.id AND source = 'metacritic') AS metacritic_rate
           FROM collection_items WHERE external_item_id = ?`
        )
        .get('tt-change')
    ).toEqual({
      title: 'Updated',
      rotten_tomatoes_rate: '96%',
      metacritic_rate: '85/100',
    });
  });

  it('updates an existing DB item when addressed by IMDb external identity', async () => {
    insertItem();
    getDatabase()
      .prepare('UPDATE collection_items SET canonical_item_id = ? WHERE username_hash = ? AND external_item_id = ?')
      .run('imdb:tt-change', 'user', 'tt-change');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'imdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ title: 'Updated', hash: updatedItemHash }),
    });
  });

  it('returns 409 when changing provider identity to an existing item', async () => {
    insertItem();
    getDatabase()
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('user', 'omdb', 'tt-other', 'imdb:tt-other', 'library', 'Other', 'other', '', '', '', 'other-hash');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, externalItemId: 'tt-other', hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
  });

  it('rejects an edit that joins previously separate identities across lists', async () => {
    insertItem();
    insertCollectionItem(
      getDatabase(),
      'user',
      'other',
      { ...updatedItem, IMDbId: undefined, externalItemId: 'other' },
      'wishlist'
    );
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      {
        usernameHash: 'user',
        params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
        body: { ...updatedItem, hash: 'abc123', externalIds: [{ source: 'omdb', id: 'other' }] },
      },
      response
    );
    const { register } = await import('./change-api');
    register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
    expect(
      getDatabase().prepare("SELECT content_hash FROM collection_items WHERE list_type='library'").pluck().get()
    ).toBe('abc123');
  });

  it('returns 409 when changing canonical identity to an existing item', async () => {
    insertItem();
    getDatabase()
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'user',
        'omdb',
        'tt-conflict',
        'imdb:tt-conflict',
        'library',
        'Conflict',
        'conflict',
        '',
        '',
        '',
        'conflict-hash'
      );
    getDatabase()
      .prepare(
        `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run('user', 'imdb:tt-conflict', 'omdb', 'tt-alias', 'alias');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: {
        ...updatedItem,
        externalItemId: 'tt-alias',
        hash: 'abc123',
      },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
  });

  it('updates a tracking item when listType is provided', async () => {
    insertItem('abc123', 'user', 'tracking');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { listType: 'tracking' },
      body: { ...updatedItem, contentType: 'series', hash: trackerHash() },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        title: 'Updated',
        listType: 'tracking',
        hash: trackerHash(),
        contentType: 'series',
        tags: [],
      }),
    });
  });

  it('updates a wishlist item when listType is provided', async () => {
    insertItem('abc123', 'user', 'wishlist');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { listType: 'wishlist' },
      body: { ...updatedItem, tags: ['#custom'], hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        title: 'Updated',
        listType: 'wishlist',
        tags: ['#custom'],
      }),
    });
  });

  it('updates a watch later item when listType is provided', async () => {
    insertItem('abc123', 'user', 'up-next');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { listType: 'up-next' },
      body: { ...updatedItem, tags: ['#custom'], hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        title: 'Updated',
        listType: 'up-next',
        tags: ['#custom'],
      }),
    });
  });

  it('returns 400 when updating a watch later item as favorite', async () => {
    insertItem('abc123', 'user', 'up-next');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { listType: 'up-next' },
      body: { ...updatedItem, favorite: true, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 400 when updating a wishlist item as favorite', async () => {
    insertItem('abc123', 'user', 'wishlist');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { listType: 'wishlist' },
      body: { ...updatedItem, favorite: true, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('preserves completed tag when updating a completed tracking item', async () => {
    insertItem('abc123', 'user', 'tracking');
    const db = getDatabase();
    const itemId = (
      db.prepare('SELECT id FROM collection_items WHERE external_item_id = ?').get('tt-change') as { id: number }
    ).id;
    db.prepare('INSERT INTO collection_item_tags (item_id, tag) VALUES (?, ?)').run(itemId, COMPLETED_TAG);
    db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, ?, ?)').run(itemId, 1, 1);
    db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, ?, ?)').run(itemId, 1, 1);
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { listType: 'tracking' },
      body: { ...updatedItem, contentType: 'series', hash: trackerHash() },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        contentType: 'series',
        tags: [],
        watchedAt: expect.any(String),
      }),
    });
  });

  it.each(['seasons', 'episodes'])('blocks conversion of a series with saved %s', async (data) => {
    insertItem('abc123', 'user', 'tracking');
    const db = getDatabase();
    const row = findCollectionItemByExternalId(db, 'user', 'omdb', 'tt-change', 'tracking')!;
    if (data === 'seasons')
      db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 1)').run(row.id);
    else db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 1)').run(row.id);
    const hash = trackerHash();
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      {
        params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
        query: { listType: 'tracking' },
        body: { ...updatedItem, contentType: 'movie', hash },
        usernameHash: 'user',
      },
      response
    );
    (await import('./change-api')).register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
    expect(trackerHash()).toBe(hash);
    expect(db.prepare('SELECT content_type FROM collection_items').pluck().get()).toBe('series');
  });

  it('updates a tracking item with a movie type', async () => {
    insertItem('abc123', 'user', 'tracking');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { listType: 'tracking' },
      body: { ...updatedItem, contentType: 'movie', hash: trackerHash() },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        contentType: 'movie',
      }),
    });
  });

  it('returns 400 when updating an item without a type tag', async () => {
    insertItem();
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, contentType: 'other', tags: ['#action'], hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('accepts a former virtual tag as a custom tag when updating an item', async () => {
    insertItem();
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, tags: ['#movie', '#unwatched'], hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ tags: ['#movie', '#unwatched'] }),
    });
  });

  it('accepts a former system tag name as a custom tag when updating an item', async () => {
    insertItem();
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, tags: ['#movie'], hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ tags: ['#movie'] }),
    });
  });

  it('updates a shared library item without exposing the owner’s private completion status', async () => {
    insertItem('abc123', 'owner');
    insertUser('user');
    insertCollectionItem(getDatabase(), 'owner', 'tracked', updatedItem, 'tracking');
    const library = findCollectionItemByExternalId(getDatabase(), 'owner', 'omdb', 'tt-change', 'library')!;
    insertLibraryShare(getDatabase(), 'owner', 'user', { canUpdate: true });
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const response = mockResponse();
    const request = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { ownerShareCode: getUserShareCode('owner') },
      body: { ...updatedItem, hash: getApiItemHash(library) },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ title: 'Updated', ownerShareCode: getUserShareCode('owner'), watched: false }),
    });
    expect(
      getDatabase()
        .prepare(
          "SELECT title FROM collection_items WHERE username_hash = ? AND external_item_id = ? AND list_type = 'library'"
        )
        .get('owner', 'tt-change')
    ).toEqual({ title: 'Updated' });
  });

  it('denies an unselected item and allows it after explicit selection', async () => {
    insertItem('abc123', 'owner');
    insertUser('user');
    getDatabase()
      .prepare(
        `INSERT INTO collection_items
         (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type,
          title, title_lower, year, contributors, description, image, content_hash)
         VALUES ('owner', 'omdb', 'anchor', 'omdb:anchor', 'library', 'movie',
                 'Anchor', 'anchor', '', '', '', '', 'anchor')`
      )
      .run();
    upsertShare(getDatabase(), 'owner', 'user', []);
    const anchor = getDatabase()
      .prepare("SELECT * FROM collection_items WHERE external_item_id = 'anchor'")
      .get() as CollectionItemRow;
    replaceCollectionItemSelections(getDatabase(), 'owner', anchor, [
      {
        sharedWithUsernameHash: 'user',
        permissions: { canRead: true, canCreate: false, canUpdate: true, canDelete: false },
      },
    ]);
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const request = {
      usernameHash: 'user',
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { ownerShareCode: getUserShareCode('owner') },
      body: { ...updatedItem, hash: 'abc123' },
    };
    const { register } = await import('./change-api');
    const deniedResponse = mockResponse();
    const deniedApp = buildApp(request, deniedResponse);
    register(deniedApp.app);
    await deniedApp.handlerPromise();
    expect(deniedResponse.code).toHaveBeenCalledWith(403);

    const target = getDatabase()
      .prepare("SELECT * FROM collection_items WHERE external_item_id = 'tt-change'")
      .get() as CollectionItemRow;
    replaceCollectionItemSelections(getDatabase(), 'owner', target, [{ sharedWithUsernameHash: 'user' }]);
    const allowedResponse = mockResponse();
    const allowedApp = buildApp(request, allowedResponse);
    register(allowedApp.app);
    await allowedApp.handlerPromise();
    expect(allowedResponse.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ title: 'Updated' }),
    });
  });

  it('rejects changing content type in a shared library', async () => {
    insertItem('abc123', 'owner');
    insertUser('user');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canUpdate: true });
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { ownerShareCode: getUserShareCode('owner') },
      body: { ...updatedItem, contentType: 'series', hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);
    await handlerPromise();

    expect(response.code).toHaveBeenCalledWith(403);
    expect(
      getDatabase().prepare('SELECT content_type FROM collection_items WHERE username_hash = ?').get('owner')
    ).toEqual({ content_type: 'movie' });
  });

  it('returns 403 when updating a shared library without update permission', async () => {
    insertItem('abc123', 'owner');
    insertUser('user');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: false });
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { ownerShareCode: getUserShareCode('owner') },
      body: { ...updatedItem, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
  });

  it('returns 403 when updating a shared internal collection item directly', async () => {
    insertItem('abc123', 'owner', 'up-next');
    insertUser('user');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: true });
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { ownerShareCode: getUserShareCode('owner'), listType: 'up-next' },
      body: { ...updatedItem, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
  });

  it('returns 404 when updating a shared watch later item', async () => {
    insertItem('abc123', 'owner', 'up-next');
    insertUser('user');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: true });
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { ownerShareCode: getUserShareCode('owner') },
      body: { ...updatedItem, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('returns 404 when updating a shared wishlist item', async () => {
    insertItem('abc123', 'owner', 'wishlist');
    insertUser('user');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: true });
    const { getUserShareCode } = await import('../core/database/repositories/user-repository');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      query: { ownerShareCode: getUserShareCode('owner') },
      body: { ...updatedItem, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('returns 400 when a normal item is changed to watch later', async () => {
    insertItem();
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, contentType: 'other', hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 400 when a normal item is changed to wishlist', async () => {
    insertItem();
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, favorite: 'yes', hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns 404 when a watch later item is changed to a normal item', async () => {
    insertItem('abc123', 'user', 'up-next');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('returns 404 when a wishlist item is changed to a normal item', async () => {
    insertItem('abc123', 'user', 'wishlist');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('returns 404 when a watch later item is changed to wishlist', async () => {
    insertItem('abc123', 'user', 'up-next');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, tags: ['#movie', '#wishlist'], hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('returns 404 when a wishlist item is changed to watch later', async () => {
    insertItem('abc123', 'user', 'wishlist');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, tags: ['#movie', '#watchlist'], hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('returns 404 when a watch later item is updated without listType', async () => {
    insertItem('abc123', 'user', 'up-next');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, tags: ['#movie', '#watchlist', '#custom'], hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('returns 404 when a wishlist item is updated without listType', async () => {
    insertItem('abc123', 'user', 'wishlist');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, tags: ['#movie', '#wishlist', '#custom'], hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('returns 409 when hash does not match', async () => {
    insertItem('correct-hash');
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, hash: 'wrong-hash' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
  });

  it('returns 409 when IMDb ID conflicts with another item', async () => {
    insertItem();
    const db = getDatabase();
    db.prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, title, title_lower, year, description, image, content_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run('user', 'imdb', 'tt-conflict', 'imdb:tt-conflict', 'Conflict', 'conflict', '', '', '', 'hash');

    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-change' },
      body: { ...updatedItem, IMDbId: 'tt-conflict', hash: 'abc123' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
  });

  it('returns 404 when item is missing', async () => {
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-missing' },
      body: { ...updatedItem, hash: 'abc123' },
      usernameHash: 'user',
    };
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./change-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
  });

  it('persists book reading progress on a tracking item', async () => {
    insertUser('user');
    const db = getDatabase();
    const result = db
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'user',
        'openlibrary',
        '9780306406157',
        'isbn:9780306406157',
        'tracking',
        'book',
        'Book',
        'book',
        '1965',
        '',
        '',
        'book-hash'
      );
    const itemId = Number(result.lastInsertRowid);
    db.prepare(
      'INSERT INTO collection_item_tracker_state (item_id, completed_at, progress_current, progress_total) VALUES (?, ?, ?, ?)'
    ).run(itemId, '2026-01-01 00:00:00', 10, 100);
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'isbn:9780306406157', 'isbn', '9780306406157', 'alias');

    const bookItem: CollectionItemChangeApiModel = {
      image: '',
      title: 'Book',
      genre: [],
      externalProvider: 'openlibrary',
      externalItemId: '9780306406157',
      tags: [],
      year: '1965',
      rate: '',
      rottenTomatoesRate: '',
      metacriticRate: '',
      userRate: null,
      actors: '',
      plot: '',
      contentType: 'book',
      favorite: false,
      progressCurrent: 55,
      progressTotal: 200,
    };
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'openlibrary', externalIdentityId: '9780306406157' },
      query: { listType: 'tracking' },
      body: { ...bookItem, hash: trackerHash(bookItem.externalProvider, bookItem.externalItemId) },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);
    const { register } = await import('./change-api');
    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        contentType: 'book',
        progressCurrent: 55,
        progressTotal: 200,
        watchedAt: null,
      }),
    });
    expect(
      db
        .prepare(
          'SELECT completed_at, progress_current, progress_total FROM collection_item_tracker_state WHERE item_id = ?'
        )
        .get(itemId)
    ).toEqual({ completed_at: null, progress_current: 55, progress_total: 200 });

    const savedHash = trackerHash(bookItem.externalProvider, bookItem.externalItemId);
    expect(savedHash).not.toBe(request.body.hash);
    expect(response.send).toHaveBeenCalledWith({ item: expect.objectContaining({ hash: savedHash }) });
    expect(db.prepare('SELECT content_hash FROM collection_items').pluck().get()).toBe(
      getItemHash(normalizeItem(bookItem)!)
    );
    const staleResponse = mockResponse();
    const stale = buildApp(request, staleResponse);
    register(stale.app);
    await stale.handlerPromise();
    expect(staleResponse.code).toHaveBeenCalledWith(409);
    const legacyResponse = mockResponse();
    const legacy = buildApp(
      { ...request, body: { ...bookItem, progressCurrent: undefined, progressTotal: undefined, hash: savedHash } },
      legacyResponse
    );
    register(legacy.app);
    await legacy.handlerPromise();
    expect(legacyResponse.send).toHaveBeenCalledWith({
      item: expect.objectContaining({ progressCurrent: 55, progressTotal: 200, hash: savedHash }),
    });
  });

  it.each([
    [{ progressCurrent: 6 }, 6, 10],
    [{ progressTotal: 12 }, 5, 12],
    [{ progressCurrent: null }, null, 10],
    [{ progressTotal: null }, 5, null],
    [{ progressCurrent: 11 }, 5, 10],
    [{ progressTotal: 4 }, 5, 10],
  ] as const)('merges and validates a partial progress edit %j', async (change, current, total) => {
    insertUser();
    const book = {
      ...updatedItem,
      IMDbId: undefined,
      externalProvider: 'openlibrary',
      externalItemId: 'OL1W',
      contentType: 'book',
    } as const;
    const original = insertCollectionItem(
      getDatabase(),
      'user',
      'hash',
      { ...book, progressCurrent: 5, progressTotal: 10 },
      'tracking'
    );
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      {
        params: { externalIdentitySource: book.externalProvider, externalIdentityId: book.externalItemId },
        query: { listType: 'tracking' },
        body: { ...book, ...change, hash: original.hash },
        usernameHash: 'user',
      },
      response
    );
    (await import('./change-api')).register(app);
    await handlerPromise();
    if (current === 5 && total === 10) expect(response.code).toHaveBeenCalledWith(400);
    else
      expect(response.send).toHaveBeenCalledWith({
        item: expect.objectContaining({ progressCurrent: current, progressTotal: total }),
      });
    expect(
      getDatabase().prepare('SELECT progress_current, progress_total FROM collection_item_tracker_state').get()
    ).toEqual({ progress_current: current, progress_total: total });
  });

  it('marks a tracking book completed when progress current equals total', async () => {
    insertUser('user');
    const db = getDatabase();
    const result = db
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'user',
        'openlibrary',
        '9780306406157',
        'isbn:9780306406157',
        'tracking',
        'book',
        'Book',
        'book',
        '1965',
        '',
        '',
        'book-hash'
      );
    const itemId = Number(result.lastInsertRowid);
    db.prepare(
      'INSERT INTO collection_item_tracker_state (item_id, completed_at, progress_current, progress_total) VALUES (?, ?, ?, ?)'
    ).run(itemId, null, 10, 100);
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'isbn:9780306406157', 'isbn', '9780306406157', 'alias');

    const bookItem: CollectionItemChangeApiModel = {
      image: '',
      title: 'Book',
      genre: [],
      externalProvider: 'openlibrary',
      externalItemId: '9780306406157',
      tags: [],
      year: '1965',
      rate: '',
      rottenTomatoesRate: '',
      metacriticRate: '',
      userRate: null,
      actors: '',
      plot: '',
      contentType: 'book',
      favorite: false,
      progressCurrent: 200,
      progressTotal: 200,
    };
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'openlibrary', externalIdentityId: '9780306406157' },
      query: { listType: 'tracking' },
      body: { ...bookItem, hash: trackerHash(bookItem.externalProvider, bookItem.externalItemId) },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);
    const { register } = await import('./change-api');
    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        contentType: 'book',
        progressCurrent: 200,
        progressTotal: 200,
        watchedAt: expect.any(String),
      }),
    });
    const trackerState = db
      .prepare(
        'SELECT completed_at, progress_current, progress_total FROM collection_item_tracker_state WHERE item_id = ?'
      )
      .get(itemId) as { completed_at: string | null; progress_current: number; progress_total: number };
    expect(trackerState.progress_current).toBe(200);
    expect(trackerState.progress_total).toBe(200);
    expect(trackerState.completed_at).toEqual(expect.any(String));
  });

  it('keeps existing book completion when progress stays complete', async () => {
    insertUser('user');
    const db = getDatabase();
    const result = db
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'user',
        'openlibrary',
        '9780306406157',
        'isbn:9780306406157',
        'tracking',
        'book',
        'Book',
        'book',
        '1965',
        '',
        '',
        'book-hash'
      );
    const itemId = Number(result.lastInsertRowid);
    db.prepare(
      'INSERT INTO collection_item_tracker_state (item_id, completed_at, progress_current, progress_total) VALUES (?, ?, ?, ?)'
    ).run(itemId, '2026-01-01 00:00:00', 100, 100);
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'isbn:9780306406157', 'isbn', '9780306406157', 'alias');

    const bookItem: CollectionItemChangeApiModel = {
      image: '',
      title: 'Book',
      genre: [],
      externalProvider: 'openlibrary',
      externalItemId: '9780306406157',
      tags: [],
      year: '1965',
      rate: '',
      rottenTomatoesRate: '',
      metacriticRate: '',
      userRate: null,
      actors: '',
      plot: '',
      contentType: 'book',
      favorite: false,
      progressCurrent: 100,
      progressTotal: 100,
    };
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'openlibrary', externalIdentityId: '9780306406157' },
      query: { listType: 'tracking' },
      body: { ...bookItem, hash: trackerHash(bookItem.externalProvider, bookItem.externalItemId) },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);
    const { register } = await import('./change-api');
    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        watchedAt: '2026-01-01 00:00:00',
        progressCurrent: 100,
        progressTotal: 100,
      }),
    });
    expect(
      db
        .prepare(
          'SELECT completed_at, progress_current, progress_total FROM collection_item_tracker_state WHERE item_id = ?'
        )
        .get(itemId)
    ).toEqual({ completed_at: '2026-01-01 00:00:00', progress_current: 100, progress_total: 100 });
  });

  it('clears book completion when progress becomes incomplete', async () => {
    insertUser('user');
    const db = getDatabase();
    const result = db
      .prepare(
        `INSERT INTO collection_items
          (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'user',
        'openlibrary',
        '9780306406157',
        'isbn:9780306406157',
        'tracking',
        'book',
        'Book',
        'book',
        '1965',
        '',
        '',
        'book-hash'
      );
    const itemId = Number(result.lastInsertRowid);
    db.prepare(
      'INSERT INTO collection_item_tracker_state (item_id, completed_at, progress_current, progress_total) VALUES (?, ?, ?, ?)'
    ).run(itemId, '2026-01-01 00:00:00', 100, 100);
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'isbn:9780306406157', 'isbn', '9780306406157', 'alias');

    const bookItem: CollectionItemChangeApiModel = {
      image: '',
      title: 'Book',
      genre: [],
      externalProvider: 'openlibrary',
      externalItemId: '9780306406157',
      tags: [],
      year: '1965',
      rate: '',
      rottenTomatoesRate: '',
      metacriticRate: '',
      userRate: null,
      actors: '',
      plot: '',
      contentType: 'book',
      favorite: false,
      progressCurrent: 100,
      progressTotal: 200,
    };
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'openlibrary', externalIdentityId: '9780306406157' },
      query: { listType: 'tracking' },
      body: { ...bookItem, hash: trackerHash(bookItem.externalProvider, bookItem.externalItemId) },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);
    const { register } = await import('./change-api');
    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({
      item: expect.objectContaining({
        progressCurrent: 100,
        progressTotal: 200,
        watchedAt: null,
      }),
    });
    expect(
      db
        .prepare(
          'SELECT completed_at, progress_current, progress_total FROM collection_item_tracker_state WHERE item_id = ?'
        )
        .get(itemId)
    ).toEqual({ completed_at: null, progress_current: 100, progress_total: 200 });
  });

  it('returns 400 when book progress current exceeds total', async () => {
    insertUser('user');
    const db = getDatabase();
    db.prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'user',
      'openlibrary',
      '9780306406157',
      'isbn:9780306406157',
      'tracking',
      'book',
      'Book',
      'book',
      '1965',
      '',
      '',
      'book-hash'
    );
    const bookItem: CollectionItemChangeApiModel = {
      image: '',
      title: 'Book',
      genre: [],
      externalProvider: 'openlibrary',
      externalItemId: '9780306406157',
      tags: [],
      year: '1965',
      rate: '',
      rottenTomatoesRate: '',
      metacriticRate: '',
      userRate: null,
      actors: '',
      plot: '',
      contentType: 'book',
      favorite: false,
      progressCurrent: 201,
      progressTotal: 200,
    };
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'openlibrary', externalIdentityId: '9780306406157' },
      query: { listType: 'tracking' },
      body: { ...bookItem, hash: trackerHash(bookItem.externalProvider, bookItem.externalItemId) },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);
    const { register } = await import('./change-api');
    register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });
});
