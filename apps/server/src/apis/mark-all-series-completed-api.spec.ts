import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { getDatabase } from '../core/database/database';
import { getUserShareCode } from '../core/database/repositories/user-repository';
import { insertLibraryShare } from '../../test/mocks/share-mock';
import { replaceCollectionItemSelections, upsertShare } from '../core/database/repositories/share-repository';
import type { CollectionItemRow } from '../core/database/repositories/collection/collection-model';
import { metadataServiceResponse } from '../../test/mocks/metadata-service-response-mock';
import { replaceTrackingSeasonsByExternalId } from '../core/database/repositories/tracking-season-repository';

const insertUser = (usernameHash = 'user') => {
  getDatabase().prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run(usernameHash, 'token');
};

const insertItem = (
  imdbId: string,
  tags: string[] = [],
  listType = 'library',
  usernameHash = 'user',
  contentType = 'series'
) => {
  const db = getDatabase();
  const result = db
    .prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash, content_type)
       VALUES (?, 'omdb', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      usernameHash,
      imdbId,
      `imdb:${imdbId}`,
      listType,
      'Title',
      'title',
      '',
      '',
      '',
      `${usernameHash}-${listType}-${imdbId}`,
      contentType
    );
  const itemId = Number(result.lastInsertRowid);
  if (listType === 'tracking') {
    db.prepare('INSERT INTO collection_item_tracker_state (item_id, completed_at) VALUES (?, NULL)').run(itemId);
  }
  for (const tag of tags) {
    db.prepare('INSERT INTO collection_item_tags (item_id, tag) VALUES (?, ?)').run(itemId, tag);
  }
  return itemId;
};

describe('mark-all-series-completed-api', () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    delete process.env.OMDB_API_KEY;
  });

  it('copies selected library series to tracking and marks fetched episodes watched', async () => {
    process.env.OMDB_API_KEY = 'key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] }))
    );
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: true });
    insertItem('tt-own', ['#series'], 'library', 'user');
    insertItem('tt-shared', ['#series'], 'library', 'owner');
    insertItem('tt-movie', ['#movie'], 'library', 'owner', 'movie');

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-completed-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ trackedCount: 1, progressChangedCount: 1 });
    expect(
      getDatabase()
        .prepare('SELECT username_hash, external_item_id, list_type FROM collection_items WHERE list_type = ?')
        .all('tracking')
    ).toEqual([{ username_hash: 'user', external_item_id: 'tt-shared', list_type: 'tracking' }]);
    expect(
      getDatabase()
        .prepare(
          `SELECT series_tracking_seasons.season, series_tracking_seasons.episodes
           FROM series_tracking_seasons
           INNER JOIN collection_items ON collection_items.id = series_tracking_seasons.item_id
           WHERE collection_items.external_item_id = ?`
        )
        .all('tt-shared')
    ).toEqual([{ season: 1, episodes: 2 }]);
    expect(
      getDatabase()
        .prepare(
          `SELECT watched_episodes.season, watched_episodes.episode
           FROM series_completed_episodes AS watched_episodes
           INNER JOIN collection_items ON collection_items.id = watched_episodes.item_id
           WHERE collection_items.external_item_id = ?
           ORDER BY watched_episodes.season, watched_episodes.episode`
        )
        .all('tt-shared')
    ).toEqual([
      { season: 1, episode: 1 },
      { season: 1, episode: 2 },
    ]);
    expect(
      getDatabase()
        .prepare(
          `SELECT collection_items.content_type, tracker_state.completed_at
           FROM collection_items
           INNER JOIN collection_item_tracker_state AS tracker_state ON tracker_state.item_id = collection_items.id
           WHERE collection_items.external_item_id = ? AND collection_items.list_type = ?`
        )
        .get('tt-shared', 'tracking')
    ).toEqual({ content_type: 'series', completed_at: expect.any(String) });
  });

  it('completes the saved custom season when the initial provider response is shorter', async () => {
    insertUser();
    insertItem('tt100001');
    const db = getDatabase();
    vi.stubGlobal('fetch', async () => {
      replaceTrackingSeasonsByExternalId(db, 'user', 'omdb', 'tt100001', [{ season: 1, episodes: 3 }]);
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    const { register } = await import('./mark-all-series-completed-api');
    register(app);
    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ trackedCount: 1, progressChangedCount: 1 });
    expect(db.prepare('SELECT episodes FROM series_tracking_seasons').pluck().all()).toEqual([3]);
    expect(db.prepare('SELECT episode FROM series_completed_episodes ORDER BY episode').pluck().all()).toEqual([
      1, 2, 3,
    ]);
  });

  it('skips cleared trackers and inconsistent legacy progress without losing watched episodes', async () => {
    insertUser();
    const db = getDatabase();
    const legacy = insertItem('tt100000', [], 'tracking');
    db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 1)').run(legacy);
    db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 3)').run(legacy);
    insertItem('tt100001');
    insertItem('tt100002');
    vi.stubGlobal('fetch', async () => {
      db.prepare(
        "INSERT INTO series_tracking_seasons (item_id, season, episodes) SELECT id, 1, 3 FROM collection_items WHERE list_type='tracking' AND id != ?"
      ).run(legacy);
      db.prepare('DELETE FROM series_tracking_seasons WHERE item_id != ?').run(legacy);
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    (await import('./mark-all-series-completed-api')).register(app);
    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ trackedCount: 2, progressChangedCount: 0 });
    expect(db.prepare('SELECT episodes FROM series_tracking_seasons').pluck().all()).toEqual([1]);
    expect(db.prepare('SELECT episode FROM series_completed_episodes').pluck().all()).toEqual([3]);
    expect(
      db.prepare('SELECT completed_at FROM collection_item_tracker_state WHERE completed_at IS NOT NULL').all()
    ).toEqual([]);
  });

  it('skips new and later targets whose watched episodes changed and were cleared during a fetch', async () => {
    insertUser();
    insertItem('tt100001');
    insertItem('tt100002');
    const db = getDatabase();
    vi.stubGlobal('fetch', async () => {
      db.exec(`
        INSERT OR IGNORE INTO series_tracking_seasons (item_id, season, episodes)
        SELECT id, 1, 2 FROM collection_items WHERE list_type = 'tracking';
        INSERT INTO series_completed_episodes (item_id, season, episode)
        SELECT id, 1, 1 FROM collection_items WHERE list_type = 'tracking';
        DELETE FROM series_completed_episodes;
      `);
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    (await import('./mark-all-series-completed-api')).register(app);
    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ trackedCount: 2, progressChangedCount: 0 });
    expect(db.prepare('SELECT * FROM series_completed_episodes').all()).toEqual([]);
    expect(db.prepare('SELECT completed_at FROM collection_item_tracker_state').pluck().all()).toEqual([null, null]);
  });

  it('preserves the revision when another request completed the series during metadata loading', async () => {
    insertUser();
    insertItem('tt100001');
    const db = getDatabase();
    const revision = db.prepare("SELECT tracking_revision FROM collection_items WHERE list_type = 'tracking'").pluck();
    let savedRevision: unknown;
    vi.stubGlobal('fetch', async () => {
      const itemId = db.prepare("SELECT id FROM collection_items WHERE list_type = 'tracking'").pluck().get();
      db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 1)').run(itemId);
      db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 1)').run(itemId);
      db.prepare("UPDATE collection_item_tracker_state SET completed_at = '2026-01-02' WHERE item_id = ?").run(itemId);
      savedRevision = revision.get();
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    const { register } = await import('./mark-all-series-completed-api');
    register(app);
    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ trackedCount: 1, progressChangedCount: 0 });
    expect(revision.get()).toBe(savedRevision);
    expect(db.prepare('SELECT completed_at FROM collection_item_tracker_state').pluck().get()).toBe('2026-01-02');
  });

  it('does not initialize or complete replacement or newly added series during a bulk fetch', async () => {
    insertUser();
    insertItem('tt100001');
    insertItem('tt100002');
    const db = getDatabase();
    const fetch = vi.fn(async () => {
      db.prepare("DELETE FROM collection_items WHERE list_type='tracking'").run();
      insertItem('tt100001', [], 'tracking');
      for (const externalItemId of ['tt100002', 'tt100003']) {
        const itemId = insertItem(externalItemId, [], 'tracking');
        db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 2, 8)').run(itemId);
      }
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    vi.stubGlobal('fetch', fetch);
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    const { register } = await import('./mark-all-series-completed-api');
    register(app);
    await handlerPromise();
    expect(fetch).toHaveBeenCalledOnce();
    expect(response.send).toHaveBeenCalledWith({ trackedCount: 2, progressChangedCount: 0 });
    expect(db.prepare('SELECT episodes FROM series_tracking_seasons').pluck().all()).toEqual([8, 8]);
    expect(db.prepare('SELECT * FROM series_completed_episodes').all()).toEqual([]);
    expect(db.prepare('SELECT completed_at FROM collection_item_tracker_state').pluck().all()).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('marks existing tracking episodes watched without fetching metadata again', async () => {
    process.env.OMDB_API_KEY = 'key';
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    insertUser('user');
    insertItem('tt-1', ['#series'], 'library', 'user');
    const trackerItemId = insertItem('tt-1', ['#series'], 'tracking', 'user');
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, ?, ?)')
      .run(trackerItemId, 1, 2);

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-completed-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ trackedCount: 0, progressChangedCount: 1 });
    expect(fetch).not.toHaveBeenCalled();
    expect(
      getDatabase()
        .prepare(
          `SELECT season, episode
           FROM series_completed_episodes
           WHERE item_id = ?
           ORDER BY season, episode`
        )
        .all(trackerItemId)
    ).toEqual([
      { season: 1, episode: 1 },
      { season: 1, episode: 2 },
    ]);
    expect(
      getDatabase()
        .prepare('SELECT completed_at FROM collection_item_tracker_state WHERE item_id = ?')
        .get(trackerItemId)
    ).toEqual({
      completed_at: expect.any(String),
    });
  });

  it('counts progress changed when only the completed timestamp changes', async () => {
    process.env.OMDB_API_KEY = 'key';
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    insertUser('user');
    insertItem('tt-1', ['#series'], 'library', 'user');
    const trackerItemId = insertItem('tt-1', ['#series'], 'tracking', 'user');
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, ?, ?)')
      .run(trackerItemId, 1, 2);
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, ?, ?), (?, ?, ?)')
      .run(trackerItemId, 1, 1, trackerItemId, 1, 2);
    const revision = getDatabase().prepare('SELECT tracking_revision FROM collection_items WHERE id = ?').pluck();
    const before = Number(revision.get(trackerItemId));

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-completed-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ trackedCount: 0, progressChangedCount: 1 });
    expect(revision.get(trackerItemId)).toBe(before + 1);
    expect(fetch).not.toHaveBeenCalled();
    expect(
      getDatabase()
        .prepare('SELECT completed_at FROM collection_item_tracker_state WHERE item_id = ?')
        .get(trackerItemId)
    ).toEqual({
      completed_at: expect.any(String),
    });
    await handlerPromise();
    expect(response.send).toHaveBeenLastCalledWith({ trackedCount: 0, progressChangedCount: 0 });
    expect(revision.get(trackerItemId)).toBe(before + 1);
  });

  it('marks tracker-only series watched when My Library is selected', async () => {
    process.env.OMDB_API_KEY = 'key';
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    insertUser('user');
    const trackerItemId = insertItem('tt-tracker-only', ['#series'], 'tracking', 'user');
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, ?, ?)')
      .run(trackerItemId, 1, 2);

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: {} };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-completed-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ trackedCount: 0, progressChangedCount: 1 });
    expect(fetch).not.toHaveBeenCalled();
    expect(
      getDatabase()
        .prepare(
          `SELECT season, episode
           FROM series_completed_episodes
           WHERE item_id = ?
           ORDER BY season, episode`
        )
        .all(trackerItemId)
    ).toEqual([
      { season: 1, episode: 1 },
      { season: 1, episode: 2 },
    ]);
    expect(
      getDatabase()
        .prepare('SELECT completed_at FROM collection_item_tracker_state WHERE item_id = ?')
        .get(trackerItemId)
    ).toEqual({
      completed_at: expect.any(String),
    });
  });

  it('does not mark unrelated tracker-only series watched when a shared library is selected', async () => {
    process.env.OMDB_API_KEY = 'key';
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: true });
    insertItem('tt-shared', ['#series'], 'library', 'owner');
    const trackerOnlyItemId = insertItem('tt-tracker-only', ['#series'], 'tracking', 'user');
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, ?, ?)')
      .run(trackerOnlyItemId, 1, 1);

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-completed-api');
    register(app);

    await handlerPromise();
    expect(
      getDatabase().prepare('SELECT 1 FROM series_completed_episodes WHERE item_id = ?').get(trackerOnlyItemId)
    ).toBeUndefined();
  });

  it('completes only selected shared series and leaves sibling tracking progress untouched', async () => {
    process.env.OMDB_API_KEY = 'key';
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    insertUser('user');
    insertUser('owner');
    const selectedItemId = insertItem('tt-selected', [], 'library', 'owner');
    insertItem('tt-hidden', [], 'library', 'owner');
    const selectedTrackerId = insertItem('tt-selected', [], 'tracking', 'user');
    const hiddenTrackerId = insertItem('tt-hidden', [], 'tracking', 'user');
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 2), (?, 1, 2)')
      .run(selectedTrackerId, hiddenTrackerId);
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 1)')
      .run(hiddenTrackerId);
    upsertShare(getDatabase(), 'owner', 'user', []);
    const selectedItem = getDatabase()
      .prepare('SELECT * FROM collection_items WHERE id = ?')
      .get(selectedItemId) as CollectionItemRow;
    replaceCollectionItemSelections(getDatabase(), 'owner', selectedItem, [
      {
        sharedWithUsernameHash: 'user',
        permissions: { canRead: true, canCreate: false, canUpdate: false, canDelete: false },
      },
    ]);
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } },
      response
    );
    const { register } = await import('./mark-all-series-completed-api');
    register(app);

    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ trackedCount: 0, progressChangedCount: 1 });
    expect(fetch).not.toHaveBeenCalled();
    expect(
      getDatabase().prepare('SELECT item_id, completed_at FROM collection_item_tracker_state ORDER BY item_id').all()
    ).toEqual([
      { item_id: selectedTrackerId, completed_at: expect.any(String) },
      { item_id: hiddenTrackerId, completed_at: null },
    ]);
    expect(
      getDatabase()
        .prepare('SELECT item_id, season, episode FROM series_completed_episodes ORDER BY item_id, episode')
        .all()
    ).toEqual([
      { item_id: selectedTrackerId, season: 1, episode: 1 },
      { item_id: selectedTrackerId, season: 1, episode: 2 },
      { item_id: hiddenTrackerId, season: 1, episode: 1 },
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

    const { register } = await import('./mark-all-series-completed-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(status);
    expect(response.send).toHaveBeenCalledWith();
  });

  it('returns 403 when the user cannot read the shared library', async () => {
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: false });

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-completed-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
    expect(response.send).toHaveBeenCalledWith();
  });
});
