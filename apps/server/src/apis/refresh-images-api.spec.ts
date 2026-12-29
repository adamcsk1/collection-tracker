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

const posterResponse = (providerItemId: string, poster: string) =>
  metadataServiceResponse(metadataServiceItem(providerItemId, { poster }));

vi.mock('../core/logger', () => ({
  debugLog: vi.fn(),
  errorLog: vi.fn(),
}));

let fetchAndCacheImageResult = true;

const insertUser = (usernameHash = 'user') => {
  getDatabase().prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run(usernameHash, 'token');
};

const insertItem = (imdbId: string, image: string, hash = 'hash', usernameHash = 'user', listType = 'library') => {
  const db = getDatabase();
  db.prepare(
    `INSERT INTO collection_items
      (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash)
     VALUES (?, 'omdb', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(usernameHash, imdbId, `imdb:${imdbId}`, listType, 'Title', 'title', '', '', image, hash);
};

const insertBookItem = (isbn: string, image: string, hash = 'hash', usernameHash = 'user') => {
  const db = getDatabase();
  db.prepare(
    `INSERT INTO collection_items
      (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type, title, title_lower, year, description, image, content_hash)
     VALUES (?, 'openlibrary', ?, ?, 'books', 'book', ?, ?, ?, ?, ?, ?)`
  ).run(usernameHash, isbn, `openlibrary:${isbn}`, 'Book Title', 'book title', '2021', '', image, hash);
};

describe('refresh-images-api', () => {
  beforeEach(() => {
    fetchAndCacheImageResult = true;
    process.env.OMDB_API_KEY = 'test-api-key';
  });

  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    delete process.env.OMDB_API_KEY;
  });

  it('rejects repeated owner codes before starting an image refresh', async () => {
    insertUser();
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', query: { ownerShareCode: ['other', 'other'] } },
      response
    );
    const { register } = await import('./refresh-images-api');
    register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
  });

  it('returns zero counts for an empty collection', async () => {
    insertUser();

    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: vi.fn(async () => fetchAndCacheImageResult),
    }));

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-images-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ count: 0, checked: 0, fixed: 0, errors: 0 });
  });

  it('returns success when all images are available', async () => {
    insertUser();
    insertItem('tt-1', 'https://images.example/poster1.jpg');
    insertItem('tt-2', 'https://images.example/poster2.jpg');

    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: vi.fn(async () => fetchAndCacheImageResult),
    }));

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-images-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ count: 2, checked: 2, fixed: 0, errors: 0 });
  });

  it('fetches OMDb and updates item when image is not available', async () => {
    insertUser();
    insertItem('tt-1', 'https://images.example/broken.jpg');

    fetchAndCacheImageResult = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => posterResponse('tt-1', 'https://images.example/new-poster.jpg'))
    );

    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: vi.fn(async () => fetchAndCacheImageResult),
    }));

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-images-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });

    const db = getDatabase();
    const row = db.prepare('SELECT image FROM collection_items WHERE external_item_id = ?').get('tt-1') as {
      image: string;
    };
    expect(row.image).toBe('https://images.example/new-poster.jpg');
  });

  it('checks each original image once when a new item shifts the next batch', async () => {
    insertUser();
    const images = Array.from({ length: 51 }, (_, index) => `https://images.test/${index}.jpg`);
    images.forEach((image, index) => insertItem(`tt${index}`, image));
    const checked: string[] = [];
    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: async (image: string) => {
        if (!checked.length) insertItem('tt999', 'new.jpg');
        checked.push(image);
        return true;
      },
    }));
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    const { register } = await import('./refresh-images-api');
    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 51, checked: 51, fixed: 0, errors: 0 });
    expect(checked.sort()).toEqual(images.sort());
  });

  it('does not overwrite book progress saved while a replacement poster is loading', async () => {
    insertUser();
    insertBookItem('OL123W', 'old.jpg');
    const database = getDatabase();
    database.prepare("UPDATE collection_items SET list_type = 'tracking'").run();
    database
      .prepare(
        'INSERT INTO collection_item_tracker_state (item_id, progress_current, progress_total) SELECT id, 5, 50 FROM collection_items'
      )
      .run();
    vi.doMock('../core/image/image-proxy', () => ({ fetchAndCacheImage: async () => false }));
    vi.stubGlobal('fetch', async () => {
      database.prepare('UPDATE collection_item_tracker_state SET progress_current = 15').run();
      return metadataServiceResponse(
        metadataServiceItem('OL123W', { contentType: 'book', poster: 'https://images.test/new.jpg' })
      );
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    const { register } = await import('./refresh-images-api');
    register(app);
    await handlerPromise();

    expect(database.prepare('SELECT progress_current FROM collection_item_tracker_state').pluck().get()).toBe(15);
    expect(database.prepare('SELECT image, content_hash FROM collection_items').get()).toEqual({
      image: 'old.jpg',
      content_hash: 'hash',
    });
    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 0, errors: 1 });
  });

  it('does not refresh an identical replacement after the original image check', async () => {
    insertUser();
    insertItem('tt-1', 'old.jpg');
    const database = getDatabase();
    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: async () => {
        database.prepare('DELETE FROM collection_items').run();
        insertItem('tt-1', 'old.jpg');
        return false;
      },
    }));
    vi.stubGlobal('fetch', async () => posterResponse('tt-1', 'https://images.test/new.jpg'));
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    const { register } = await import('./refresh-images-api');
    register(app);
    await handlerPromise();

    expect(database.prepare('SELECT image FROM collection_items').pluck().get()).toBe('old.jpg');
    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 0, errors: 1 });
  });

  it('does not update a shared poster after update access is revoked during the fetch', async () => {
    insertUser();
    insertUser('owner');
    const database = getDatabase();
    insertLibraryShare(database, 'owner', 'user', { canUpdate: true });
    insertItem('tt-1', 'old.jpg', 'hash', 'owner');
    vi.doMock('../core/image/image-proxy', () => ({ fetchAndCacheImage: async () => false }));
    vi.stubGlobal('fetch', async () => {
      database.prepare("UPDATE user_share_grants SET can_update = 0 WHERE content_type = 'movie'").run();
      return posterResponse('tt-1', 'https://images.test/new.jpg');
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } },
      response
    );
    const { register } = await import('./refresh-images-api');
    register(app);
    await handlerPromise();

    expect(database.prepare('SELECT image FROM collection_items').pluck().get()).toBe('old.jpg');
    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 0, errors: 1 });
  });

  it('increments errors when OMDb has no new poster', async () => {
    insertUser();
    insertItem('tt-1', 'https://images.example/broken.jpg');

    fetchAndCacheImageResult = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => posterResponse('tt-1', 'https://images.example/broken.jpg'))
    );

    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: vi.fn(async () => fetchAndCacheImageResult),
    }));

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-images-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 0, errors: 1 });
  });

  it('updates the image when the provider returns a different-cased item ID', async () => {
    insertUser();
    insertItem('tt-1', 'https://images.example/broken.jpg');

    fetchAndCacheImageResult = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => posterResponse('TT-1', 'https://images.example/wrong-poster.jpg'))
    );

    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: vi.fn(async () => fetchAndCacheImageResult),
    }));

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-images-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });
    expect(
      (
        getDatabase().prepare('SELECT image FROM collection_items WHERE external_item_id = ?').get('tt-1') as {
          image: string;
        }
      ).image
    ).toBe('https://images.example/wrong-poster.jpg');
  });

  it('increments errors when OMDb API key is missing', async () => {
    insertUser();
    insertItem('tt-1', 'https://images.example/broken.jpg');

    fetchAndCacheImageResult = false;
    delete process.env.OMDB_API_KEY;
    setAvailableExternalMetadataProviders(['openlibrary', 'musicbrainz']);

    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: vi.fn(async () => fetchAndCacheImageResult),
    }));

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-images-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 0, errors: 1 });
  });

  it('refreshes a shared library when the user has update permission and ignores non-library items', async () => {
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canUpdate: true });
    insertItem('tt-own', 'https://images.example/own.jpg', 'own-hash', 'user');
    insertItem('tt-shared', 'https://images.example/shared-broken.jpg', 'shared-hash', 'owner');
    insertItem(
      'tt-shared-watchlist',
      'https://images.example/owner-watchlist-broken.jpg',
      'watchlist-hash',
      'owner',
      'up-next'
    );
    insertBookItem('9780140328721', 'https://images.example/owner-book-broken.jpg', 'book-hash', 'owner');

    fetchAndCacheImageResult = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => posterResponse('tt-shared', 'https://images.example/shared-new.jpg'))
    );

    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: vi.fn(async () => fetchAndCacheImageResult),
    }));

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-images-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });

    const rows = getDatabase()
      .prepare(
        'SELECT username_hash, external_item_id, image, list_type FROM collection_items ORDER BY list_type, username_hash, external_item_id'
      )
      .all() as Array<{ username_hash: string; external_item_id: string; image: string; list_type: string }>;
    expect(rows).toEqual([
      {
        username_hash: 'owner',
        external_item_id: '9780140328721',
        image: 'https://images.example/owner-book-broken.jpg',
        list_type: 'books',
      },
      {
        username_hash: 'owner',
        external_item_id: 'tt-shared',
        image: 'https://images.example/shared-new.jpg',
        list_type: 'library',
      },
      {
        username_hash: 'user',
        external_item_id: 'tt-own',
        image: 'https://images.example/own.jpg',
        list_type: 'library',
      },
      {
        username_hash: 'owner',
        external_item_id: 'tt-shared-watchlist',
        image: 'https://images.example/owner-watchlist-broken.jpg',
        list_type: 'up-next',
      },
    ]);
  });

  it('rejects shared image refresh without update permission', async () => {
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: false });

    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: vi.fn(async () => fetchAndCacheImageResult),
    }));

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-images-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
  });

  it('refreshes only shared content types with update permission', async () => {
    insertUser('user');
    insertUser('owner');
    insertItem('tt-movie', 'movie.jpg', 'movie-hash', 'owner');
    insertItem('tt-series', 'series.jpg', 'series-hash', 'owner');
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
    const imageMock = vi.fn(async () => true);
    vi.doMock('../core/image/image-proxy', () => ({ fetchAndCacheImage: imageMock }));
    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-images-api');
    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 0, errors: 0 });
    expect(imageMock).toHaveBeenCalledOnce();
  });

  it('processes only explicitly selected shared items with update permission', async () => {
    insertUser('user');
    insertUser('owner');
    insertItem('tt-selected', 'selected-broken.jpg', 'selected-hash', 'owner');
    insertItem('tt-hidden', 'hidden-broken.jpg', 'hidden-hash', 'owner');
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
    const imageMock = vi.fn(async () => false);
    vi.doMock('../core/image/image-proxy', () => ({ fetchAndCacheImage: imageMock }));
    const fetchMock = vi.fn(async () => posterResponse('tt-selected', 'https://images.example/selected-new.jpg'));
    vi.stubGlobal('fetch', fetchMock);
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } },
      response
    );
    const { register } = await import('./refresh-images-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ count: 1, checked: 1, fixed: 1, errors: 0 });
    expect(imageMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(
      getDatabase().prepare('SELECT external_item_id, image FROM collection_items ORDER BY external_item_id').all()
    ).toEqual([
      { external_item_id: 'tt-hidden', image: 'hidden-broken.jpg' },
      { external_item_id: 'tt-selected', image: 'https://images.example/selected-new.jpg' },
    ]);
  });

  it('refreshes books and items across all lists for a personal library', async () => {
    insertUser();
    insertBookItem('9780140328721', 'https://images.example/broken-book.jpg');
    insertItem('tt-watchlist', 'https://images.example/broken-watchlist.jpg', 'watchlist-hash', 'user', 'up-next');

    fetchAndCacheImageResult = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('9780140328721')) {
          return metadataServiceResponse(
            metadataServiceItem('9780140328721', {
              contentType: 'book',
              title: 'Book Title',
              poster: 'https://covers.openlibrary.org/b/id/12345-L.jpg?default=false',
            })
          );
        }
        return posterResponse('tt-watchlist', 'https://images.example/watchlist-new.jpg');
      })
    );

    vi.doMock('../core/image/image-proxy', () => ({
      fetchAndCacheImage: vi.fn(async () => fetchAndCacheImageResult),
    }));

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-images-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ count: 2, checked: 2, fixed: 2, errors: 0 });

    const rows = getDatabase()
      .prepare('SELECT external_item_id, image, list_type FROM collection_items ORDER BY list_type, external_item_id')
      .all() as Array<{ external_item_id: string; image: string; list_type: string }>;
    expect(rows).toEqual([
      {
        external_item_id: '9780140328721',
        image: 'https://covers.openlibrary.org/b/id/12345-L.jpg?default=false',
        list_type: 'books',
      },
      {
        external_item_id: 'tt-watchlist',
        image: 'https://images.example/watchlist-new.jpg',
        list_type: 'up-next',
      },
    ]);
  });
});
