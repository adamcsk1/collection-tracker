import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { getDatabase } from '../core/database/database';
import { getUserShareCode } from '../core/database/repositories/user-repository';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertLibraryShare, insertShare } from '../../test/mocks/share-mock';
import { replaceCollectionItemSelections, upsertShare } from '../core/database/repositories/share-repository';
import type { CollectionItemRow } from '../core/database/repositories/collection/collection-model';
import { metadataServiceItem, metadataServiceResponse } from '../../test/mocks/metadata-service-response-mock';
import { setAvailableExternalMetadataProviders } from '../core/external-metadata/external-metadata-provider-factory';

const ratingsResponse = (
  providerItemId: string,
  imdbRating: string,
  extraRatings: { source: string; value: string }[] = []
) =>
  metadataServiceResponse(
    metadataServiceItem(providerItemId, {
      ratings: [{ source: 'Internet Movie Database', value: imdbRating }, ...extraRatings],
    })
  );

vi.mock('../core/logger', () => ({
  debugLog: vi.fn(),
  errorLog: vi.fn(),
}));

const insertUser = (usernameHash = 'user') => {
  getDatabase().prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run(usernameHash, 'token');
};

const insertItem = (
  imdbId: string,
  hash = 'hash',
  usernameHash = 'user',
  imdbRate = '7.0',
  rottenTomatoesRate = '',
  metacriticRate = '',
  listType = 'library'
) => {
  const db = getDatabase();
  const result = db
    .prepare(
      `INSERT INTO collection_items
       (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash)
       VALUES (?, 'omdb', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(usernameHash, imdbId, `imdb:${imdbId}`, listType, 'Title', 'title', '', '', '', hash);
  const itemId = Number(result.lastInsertRowid);
  const insertRating = db.prepare(
    'INSERT INTO collection_item_external_ratings (item_id, source, value) VALUES (?, ?, ?)'
  );
  for (const [source, value] of [
    ['imdb', imdbRate],
    ['rotten-tomatoes', rottenTomatoesRate],
    ['metacritic', metacriticRate],
  ]) {
    if (value) insertRating.run(itemId, source, value);
  }
};

const insertBookItem = (isbn: string, hash = 'hash', usernameHash = 'user', listType = 'books') => {
  getDatabase()
    .prepare(
      `INSERT INTO collection_items
       (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
       VALUES (?, 'openlibrary', ?, ?, ?, 'book', ?, ?, ?, ?, ?, ?)`
    )
    .run(usernameHash, isbn, `openlibrary:${isbn}`, listType, 'Book Title', 'book title', '2021', '', '', hash);
};

const getRatings = (imdbId: string) =>
  getDatabase()
    .prepare(
      `SELECT ratings.source, ratings.value
       FROM collection_item_external_ratings AS ratings
       INNER JOIN collection_items ON collection_items.id = ratings.item_id
       WHERE collection_items.external_item_id = ?
       ORDER BY ratings.source`
    )
    .all(imdbId);

describe('refresh-external-ratings-api', () => {
  beforeEach(() => {
    process.env.OMDB_API_KEY = 'test-api-key';
  });

  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    delete process.env.OMDB_API_KEY;
  });

  it('returns zero counts for an empty collection', async () => {
    insertUser();

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ count: 0, checked: 0, fixed: 0, errors: 0 });
  });

  it('refreshes IMDb, Rotten Tomatoes, and Metacritic ratings', async () => {
    insertUser();
    insertItem('tt-1');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        ratingsResponse('tt-1', '8.4', [
          { source: 'Rotten Tomatoes', value: '96%' },
          { source: 'Metacritic', value: '85/100' },
        ])
      )
    );

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });
    expect(getRatings('tt-1')).toEqual([
      { source: 'imdb', value: '8.4' },
      { source: 'metacritic', value: '85/100' },
      { source: 'rotten-tomatoes', value: '96%' },
    ]);
  });

  it.each(['edited', 'replaced', 'deleted', 'unshared'])('skips an item %s during a ratings fetch', async (action) => {
    insertUser();
    insertUser('owner');
    const database = getDatabase();
    insertLibraryShare(database, 'owner', 'user', { canUpdate: true });
    insertItem('tt-1', 'hash', 'owner');
    vi.stubGlobal('fetch', async () => {
      if (action === 'edited') {
        database.prepare("UPDATE collection_items SET title = 'Edited', content_hash = 'new'").run();
      } else if (action === 'unshared') {
        database.prepare("UPDATE user_share_grants SET can_update = 0 WHERE content_type = 'movie'").run();
      } else {
        database.prepare('DELETE FROM collection_items').run();
        if (action === 'replaced') insertItem('tt-1', 'hash', 'owner');
      }
      return ratingsResponse('tt-1', '9.0');
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } },
      response
    );
    const { register } = await import('./refresh-external-ratings-api');
    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 0, errors: 1 });
    expect(getRatings('tt-1')).toEqual(action === 'deleted' ? [] : [{ source: 'imdb', value: '7.0' }]);
    if (action === 'edited') {
      expect(database.prepare('SELECT title, content_hash FROM collection_items').get()).toEqual({
        title: 'Edited',
        content_hash: 'new',
      });
    }
  });

  it('skips an edited item in a later batch and still visits every other original item', async () => {
    insertUser();
    for (let index = 1; index <= 51; index++) insertItem(`tt${index}`);
    const database = getDatabase();
    let fetched = 0;
    vi.stubGlobal('fetch', async () => {
      if (!fetched) {
        database.prepare("UPDATE collection_items SET content_hash = 'edited' WHERE external_item_id = 'tt1'").run();
        insertItem('tt52');
      }
      return ratingsResponse(`tt${51 - fetched++}`, '9.0');
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    const { register } = await import('./refresh-external-ratings-api');
    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 51, checked: 51, fixed: 50, errors: 1 });
    expect(fetched).toBe(50);
    expect(getRatings('tt1')).toEqual([{ source: 'imdb', value: '7.0' }]);
    expect(getRatings('tt52')).toEqual([{ source: 'imdb', value: '7.0' }]);
  });

  it('does not update unchanged ratings', async () => {
    insertUser();
    insertItem('tt-1', 'hash', 'user', '8.4', '96%', '85/100');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        ratingsResponse('tt-1', '8.4', [
          { source: 'Rotten Tomatoes', value: '96%' },
          { source: 'Metacritic', value: '85/100' },
        ])
      )
    );

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 0, errors: 0 });
  });

  it('increments errors when OMDb API key is missing', async () => {
    insertUser();
    insertItem('tt-1');
    delete process.env.OMDB_API_KEY;
    setAvailableExternalMetadataProviders(['openlibrary', 'musicbrainz']);

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 0, errors: 1 });
  });

  it('increments errors when OMDb has no item', async () => {
    insertUser();
    insertItem('tt-1');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        json: async () => ({}),
      }))
    );

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 0, errors: 1 });
  });

  it('updates ratings when the provider returns a different-cased item ID', async () => {
    insertUser();
    insertItem('tt-1');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ratingsResponse('TT-1', '9.9', [{ source: 'Rotten Tomatoes', value: '100%' }]))
    );

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });
    expect(getRatings('tt-1')).toEqual([
      { source: 'imdb', value: '9.9' },
      { source: 'rotten-tomatoes', value: '100%' },
    ]);
  });

  it('refreshes a shared library when the user has update permission and ignores non-library items', async () => {
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canUpdate: true });
    insertItem('tt-own', 'own-hash', 'user');
    insertItem('tt-shared', 'shared-hash', 'owner');
    insertItem('tt-shared-watchlist', 'watchlist-hash', 'owner', '7.0', '', '', 'up-next');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ratingsResponse('tt-shared', '9.0', [{ source: 'Rotten Tomatoes', value: '99%' }]))
    );

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });
    expect(
      getDatabase()
        .prepare(
          `SELECT collection_items.username_hash, collection_items.list_type, ratings.source, ratings.value
           FROM collection_items
           INNER JOIN collection_item_external_ratings AS ratings ON ratings.item_id = collection_items.id
           ORDER BY collection_items.username_hash, collection_items.list_type, ratings.source`
        )
        .all()
    ).toEqual([
      { username_hash: 'owner', list_type: 'library', source: 'imdb', value: '9.0' },
      { username_hash: 'owner', list_type: 'library', source: 'rotten-tomatoes', value: '99%' },
      { username_hash: 'owner', list_type: 'up-next', source: 'imdb', value: '7.0' },
      { username_hash: 'user', list_type: 'library', source: 'imdb', value: '7.0' },
    ]);
  });

  it.each([
    ['missing-owner-code', 404],
    [['other', 'other'], 400],
  ] as const)('rejects invalid library owner %j', async (ownerShareCode, status) => {
    insertUser('user');

    const response = mockResponse();
    const request = { usernameHash: 'user', query: { ownerShareCode } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.code).toHaveBeenCalledWith(status);
  });

  it('rejects shared ratings refresh without update permission', async () => {
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: false });

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.code).toHaveBeenCalledWith(403);
  });

  it('refreshes ratings across all list types for a personal library', async () => {
    insertUser();
    insertItem('tt-watchlist', 'hash', 'user', '7.0', '', '', 'up-next');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ratingsResponse('tt-watchlist', '8.0'))
    );

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });
    expect(getRatings('tt-watchlist')).toEqual([{ source: 'imdb', value: '8.0' }]);
  });

  it('skips books and does not call external metadata for them', async () => {
    insertUser();
    insertBookItem('9780140328721');
    insertItem('tt-movie', 'movie-hash');
    const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
      ratingsResponse(String(input).includes('tt-movie') ? 'tt-movie' : 'unknown', '8.0')
    );
    vi.stubGlobal('fetch', fetchMock);

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('tt-movie');
    expect(getRatings('tt-movie')).toEqual([{ source: 'imdb', value: '8.0' }]);
    expect(getRatings('9780140328721')).toEqual([]);
  });

  it('refreshes ratings only for shared content types with update permission', async () => {
    insertUser('user');
    insertUser('owner');
    insertItem('tt-movie', 'movie-hash', 'owner');
    insertItem('tt-series', 'series-hash', 'owner');
    getDatabase()
      .prepare("UPDATE collection_items SET content_type = 'series' WHERE external_item_id = ?")
      .run('tt-series');
    insertShare(getDatabase(), 'owner', 'user', [
      {
        listType: 'library',
        contentType: 'movie',
        canRead: true,
        canCreate: false,
        canUpdate: true,
        canDelete: false,
        readMode: 'all',
      },
    ]);
    const fetchMock = vi.fn(async () => ratingsResponse('tt-movie', '8.0'));
    vi.stubGlobal('fetch', fetchMock);
    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-external-ratings-api');
    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(getRatings('tt-series')).toEqual([{ source: 'imdb', value: '7.0' }]);
  });

  it('processes only explicitly selected shared items with update permission', async () => {
    insertUser('user');
    insertUser('owner');
    insertItem('tt-selected', 'selected-hash', 'owner');
    insertItem('tt-hidden', 'hidden-hash', 'owner');
    upsertShare(getDatabase(), 'owner', 'user', []);
    const selectedItem = getDatabase()
      .prepare("SELECT * FROM collection_items WHERE external_item_id = 'tt-selected'")
      .get() as CollectionItemRow;
    replaceCollectionItemSelections(getDatabase(), 'owner', selectedItem, [
      {
        sharedWithUsernameHash: 'user',
        permissions: { canRead: true, canCreate: false, canUpdate: true, canDelete: false },
      },
    ]);
    const fetchMock = vi.fn(async () => ratingsResponse('tt-selected', '9.0'));
    vi.stubGlobal('fetch', fetchMock);
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } },
      response
    );
    const { register } = await import('./refresh-external-ratings-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(getRatings('tt-selected')).toEqual([{ source: 'imdb', value: '9.0' }]);
    expect(getRatings('tt-hidden')).toEqual([{ source: 'imdb', value: '7.0' }]);
  });
});
