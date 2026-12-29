import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { getDatabase } from '../core/database/database';
import { getUserShareCode } from '../core/database/repositories/user-repository';
import { insertLibraryShare } from '../../test/mocks/share-mock';
import { replaceCollectionItemSelections, upsertShare } from '../core/database/repositories/share-repository';
import type { CollectionItemRow } from '../core/database/repositories/collection/collection-model';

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

describe('mark-all-series-uncompleted-api', () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('clears matching tracking watched progress and keeps tracker metadata', async () => {
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: true });
    insertItem('tt-shared', ['#series'], 'library', 'owner');
    const trackerItemId = insertItem('tt-shared', ['#series', '#completed'], 'tracking', 'user');
    insertItem('tt-own-only', ['#series'], 'library', 'user');
    const ownTrackerItemId = insertItem('tt-own-only', ['#series', '#completed'], 'tracking', 'user');
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, ?, ?)')
      .run(trackerItemId, 1, 2);
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, ?, ?)')
      .run(ownTrackerItemId, 1, 1);
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, ?, ?)')
      .run(trackerItemId, 1, 1);
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, ?, ?)')
      .run(ownTrackerItemId, 1, 1);

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-uncompleted-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ changedCount: 1 });
    expect(
      getDatabase()
        .prepare(
          'SELECT external_item_id FROM collection_items WHERE username_hash = ? AND list_type = ? ORDER BY external_item_id'
        )
        .all('user', 'tracking')
    ).toEqual([{ external_item_id: 'tt-own-only' }, { external_item_id: 'tt-shared' }]);
    expect(getDatabase().prepare('SELECT 1 FROM series_tracking_seasons WHERE item_id = ?').get(trackerItemId)).toEqual(
      {
        1: 1,
      }
    );
    expect(
      getDatabase().prepare('SELECT 1 FROM series_completed_episodes WHERE item_id = ?').get(trackerItemId)
    ).toBeUndefined();
    expect(
      getDatabase().prepare('SELECT 1 FROM series_completed_episodes WHERE item_id = ?').get(ownTrackerItemId)
    ).toEqual({ 1: 1 });
    expect(
      getDatabase().prepare('SELECT tag FROM collection_item_tags WHERE item_id = ? ORDER BY tag').all(ownTrackerItemId)
    ).toEqual([{ tag: '#completed' }, { tag: '#series' }]);
  });

  it('cancels pending completion without counting already empty trackers as changed', async () => {
    insertUser('user');
    insertItem('tt-1', ['#series'], 'library', 'user');
    const trackerItemId = insertItem('tt-1', ['#series'], 'tracking', 'user');
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, ?, ?)')
      .run(trackerItemId, 1, 2);
    const progress = getDatabase().prepare('SELECT progress_revision FROM collection_items WHERE id = ?').pluck();
    const before = progress.get(trackerItemId) as number;

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-uncompleted-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ changedCount: 0 });
    expect(progress.get(trackerItemId)).toBe(before + 1);
    expect(
      getDatabase().prepare('SELECT episodes FROM series_tracking_seasons WHERE item_id = ?').pluck().get(trackerItemId)
    ).toBe(2);
  });

  it('clears completed tracker state without watched episodes', async () => {
    insertUser('user');
    insertItem('tt-1', ['#series'], 'library', 'user');
    const trackerItemId = insertItem('tt-1', ['#series'], 'tracking', 'user');
    getDatabase()
      .prepare('UPDATE collection_item_tracker_state SET completed_at = ? WHERE item_id = ?')
      .run('2026-01-01 00:00:00', trackerItemId);

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-uncompleted-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ changedCount: 1 });
    expect(
      getDatabase()
        .prepare('SELECT completed_at FROM collection_item_tracker_state WHERE item_id = ?')
        .get(trackerItemId)
    ).toEqual({
      completed_at: null,
    });
  });

  it('clears tracker-only series progress when My Library is selected', async () => {
    insertUser('user');
    const trackerItemId = insertItem('tt-tracker-only', ['#series', '#completed'], 'tracking', 'user');
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, ?, ?)')
      .run(trackerItemId, 1, 2);
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, ?, ?)')
      .run(trackerItemId, 1, 1);

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: {} };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-uncompleted-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ changedCount: 1 });
    expect(getDatabase().prepare('SELECT 1 FROM series_tracking_seasons WHERE item_id = ?').get(trackerItemId)).toEqual(
      {
        1: 1,
      }
    );
    expect(
      getDatabase().prepare('SELECT 1 FROM series_completed_episodes WHERE item_id = ?').get(trackerItemId)
    ).toBeUndefined();
    expect(
      getDatabase().prepare('SELECT tag FROM collection_item_tags WHERE item_id = ? ORDER BY tag').all(trackerItemId)
    ).toEqual([{ tag: '#completed' }, { tag: '#series' }]);
  });

  it('does not clear unrelated tracker-only progress when a shared library is selected', async () => {
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: true });
    insertItem('tt-shared', ['#series'], 'library', 'owner');
    const trackerOnlyItemId = insertItem('tt-tracker-only', ['#series', '#completed'], 'tracking', 'user');
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, ?, ?)')
      .run(trackerOnlyItemId, 1, 1);

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-series-uncompleted-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ changedCount: 0 });
    expect(
      getDatabase().prepare('SELECT 1 FROM series_completed_episodes WHERE item_id = ?').get(trackerOnlyItemId)
    ).toEqual({ 1: 1 });
    expect(
      getDatabase()
        .prepare('SELECT tag FROM collection_item_tags WHERE item_id = ? ORDER BY tag')
        .all(trackerOnlyItemId)
    ).toEqual([{ tag: '#completed' }, { tag: '#series' }]);
  });

  it('clears only selected shared series progress before yielding after authorization', async () => {
    insertUser('user');
    insertUser('owner');
    const selectedItemId = insertItem('tt-selected', [], 'library', 'owner');
    insertItem('tt-hidden', [], 'library', 'owner');
    const selectedTrackerId = insertItem('tt-selected', [], 'tracking', 'user');
    const hiddenTrackerId = insertItem('tt-hidden', [], 'tracking', 'user');
    getDatabase()
      .prepare('UPDATE collection_item_tracker_state SET completed_at = ? WHERE item_id IN (?, ?)')
      .run('2026-01-01 00:00:00', selectedTrackerId, hiddenTrackerId);
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 2), (?, 1, 2)')
      .run(selectedTrackerId, hiddenTrackerId);
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 1), (?, 1, 1)')
      .run(selectedTrackerId, hiddenTrackerId);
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
    const { register } = await import('./mark-all-series-uncompleted-api');
    register(app);

    const pending = handlerPromise();
    const rows = getDatabase()
      .prepare('SELECT item_id, completed_at FROM collection_item_tracker_state ORDER BY item_id')
      .all();
    await pending;
    expect(response.send).toHaveBeenCalledWith({ changedCount: 1 });
    expect(rows).toEqual([
      { item_id: selectedTrackerId, completed_at: null },
      { item_id: hiddenTrackerId, completed_at: '2026-01-01 00:00:00' },
    ]);
    expect(getDatabase().prepare('SELECT item_id FROM series_completed_episodes ORDER BY item_id').all()).toEqual([
      { item_id: hiddenTrackerId },
    ]);
    expect(getDatabase().prepare('SELECT item_id FROM series_tracking_seasons ORDER BY item_id').all()).toEqual([
      { item_id: selectedTrackerId },
      { item_id: hiddenTrackerId },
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

    const { register } = await import('./mark-all-series-uncompleted-api');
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

    const { register } = await import('./mark-all-series-uncompleted-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
    expect(response.send).toHaveBeenCalledWith();
  });
});
