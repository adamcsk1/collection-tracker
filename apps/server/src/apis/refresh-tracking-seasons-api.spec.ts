import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { insertTrackingItem } from '../../test/mocks/tracking-item-mock';
import { getDatabase } from '../core/database/database';
import { getUserShareCode } from '../core/database/repositories/user-repository';
import { insertShare } from '../../test/mocks/share-mock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { metadataServiceResponse } from '../../test/mocks/metadata-service-response-mock';

describe('refresh-tracking-seasons-api', () => {
  afterEach(() => {
    delete process.env.OMDB_API_KEY;
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('returns progress saved before refresh alongside the new tracker revision', async () => {
    const itemId = insertTrackingItem();
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 2)')
      .run(itemId);
    process.env.OMDB_API_KEY = 'key';
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        metadataServiceResponse({ seasons: [{ season: 1, episodes: 2, titles: ['Pilot', 'Episode 2'] }] })
      );
    vi.stubGlobal('fetch', fetchMock);
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-series' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-tracking-seasons-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith(
      expect.objectContaining({
        seasons: [{ season: 1, episodes: 2, titles: ['Pilot', 'Episode 2'] }],
        completedEpisodes: [{ season: 1, episode: 2 }],
        item: expect.objectContaining({ IMDbId: 'tt-series', hash: expect.any(String) }),
      })
    );
  });

  it('refreshes metadata through the stored provider when addressed by IMDb identity', async () => {
    insertTrackingItem();
    getDatabase()
      .prepare('UPDATE collection_items SET canonical_item_id = ? WHERE username_hash = ? AND external_item_id = ?')
      .run('imdb:tt-series', 'user', 'tt-series');
    process.env.OMDB_API_KEY = 'key';
    const fetchMock = vi
      .fn()
      .mockResolvedValue(metadataServiceResponse({ seasons: [{ season: 1, episodes: 1, titles: ['Pilot'] }] }));
    vi.stubGlobal('fetch', fetchMock);
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'imdb', externalIdentityId: 'tt-series' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-tracking-seasons-api');
    register(app);

    await handlerPromise();
    expect(fetchMock.mock.calls[0][0].toString()).toContain('/v1/omdb/items/tt-series/seasons');
    expect(response.send).toHaveBeenCalledWith(
      expect.objectContaining({ seasons: [{ season: 1, episodes: 1, titles: ['Pilot'] }] })
    );
  });

  it('refreshes only shared owner metadata with exact update permission', async () => {
    const viewerItemId = insertTrackingItem('user');
    const ownerItemId = insertTrackingItem('owner');
    getDatabase()
      .prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, ?, ?), (?, ?, ?)')
      .run(viewerItemId, 1, 9, ownerItemId, 1, 2);
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 9), (?, 1, 2)')
      .run(viewerItemId, ownerItemId);
    insertShare(getDatabase(), 'owner', 'user', [
      {
        listType: 'tracking',
        contentType: 'series',
        canRead: true,
        canCreate: false,
        canUpdate: true,
        canDelete: false,
        readMode: 'all',
      },
    ]);
    process.env.OMDB_API_KEY = 'key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(metadataServiceResponse({ seasons: [{ season: 1, episodes: 3, titles: ['Pilot'] }] }))
    );
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-series' },
      query: { ownerShareCode: getUserShareCode('owner') },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-tracking-seasons-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith(
      expect.objectContaining({ completedEpisodes: [{ season: 1, episode: 2 }] })
    );
    expect(
      getDatabase().prepare('SELECT season, episodes FROM series_tracking_seasons WHERE item_id = ?').all(ownerItemId)
    ).toEqual([{ season: 1, episodes: 3 }]);
    expect(
      getDatabase().prepare('SELECT season, episodes FROM series_tracking_seasons WHERE item_id = ?').all(viewerItemId)
    ).toEqual([{ season: 1, episodes: 9 }]);
  });

  it.each([
    'missing provider',
    'upstream failure',
    'empty response',
    'partial flag',
    'missing season',
    'shorter season',
  ])('preserves all saved metadata, completion and progress on %s', async (failure) => {
    const itemId = insertTrackingItem();
    const db = getDatabase();
    db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 1), (?, 2, 3)').run(
      itemId,
      itemId
    );
    db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 1), (?, 2, 3)').run(
      itemId,
      itemId
    );
    const snapshot = () => ({
      seasons: db.prepare('SELECT * FROM series_tracking_seasons ORDER BY season').all(),
      episodes: db.prepare('SELECT * FROM series_completed_episodes ORDER BY season').all(),
      state: db.prepare('SELECT * FROM collection_item_tracker_state').get(),
      revision: db.prepare('SELECT tracking_revision FROM collection_items').pluck().get(),
    });
    const before = snapshot();
    if (failure === 'missing provider') {
      const { setAvailableExternalMetadataProviders } =
        await import('../core/external-metadata/external-metadata-provider-factory');
      setAvailableExternalMetadataProviders([]);
    }
    vi.stubGlobal('fetch', async () => {
      if (failure === 'upstream failure') return metadataServiceResponse(null, 503);
      if (failure === 'empty response') return metadataServiceResponse({ seasons: [] });
      const seasons = [{ season: 1, episodes: 1 }];
      if (failure !== 'missing season') seasons.push({ season: 2, episodes: failure === 'shorter season' ? 2 : 3 });
      return metadataServiceResponse({ seasons, partial: failure === 'partial flag' });
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-series' } },
      response
    );
    (await import('./refresh-tracking-seasons-api')).register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(502);
    expect(snapshot()).toEqual(before);
  });

  it.each([false, true])(
    'rejects stale refresh after progress changes (season also edited: %s)',
    async (editSeason) => {
      const itemId = insertTrackingItem();
      const db = getDatabase();
      db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 2, 2)').run(itemId);
      const episode = editSeason ? 4 : 2;
      vi.stubGlobal('fetch', async () => {
        if (editSeason) db.prepare('UPDATE series_tracking_seasons SET episodes = 4 WHERE item_id = ?').run(itemId);
        db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 2, ?)').run(
          itemId,
          episode
        );
        return metadataServiceResponse({ seasons: [{ season: 2, episodes: 2, titles: ['Stale'] }] });
      });
      const response = mockResponse();
      const { app, handlerPromise } = buildApp(
        { usernameHash: 'user', params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-series' } },
        response
      );
      (await import('./refresh-tracking-seasons-api')).register(app);
      await handlerPromise();
      expect(response.code).toHaveBeenCalledWith(409);
      expect(db.prepare('SELECT season, episodes, episode_titles FROM series_tracking_seasons').get()).toEqual({
        season: 2,
        episodes: episode,
        episode_titles: null,
      });
      expect(db.prepare('SELECT season, episode FROM series_completed_episodes').get()).toEqual({ season: 2, episode });
    }
  );

  it('does not refresh an edited series through its former primary identity', async () => {
    const itemId = insertTrackingItem();
    const db = getDatabase();
    vi.stubGlobal('fetch', async () => {
      db.prepare("UPDATE collection_items SET external_item_id = 'edited' WHERE id = ?").run(itemId);
      db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 2, 8)').run(itemId);
      db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 2, 1)').run(itemId);
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      {
        usernameHash: 'user',
        params: { externalIdentitySource: 'imdb', externalIdentityId: 'tt-series' },
      },
      response
    );
    const { register } = await import('./refresh-tracking-seasons-api');
    register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(404);
    expect(db.prepare('SELECT season, episodes FROM series_tracking_seasons').all()).toEqual([
      { season: 2, episodes: 8 },
    ]);
    expect(db.prepare('SELECT season, episode FROM series_completed_episodes').all()).toEqual([
      { season: 2, episode: 1 },
    ]);
  });

  it('keeps owner seasons when update permission is revoked during refresh', async () => {
    insertTrackingItem('user');
    const ownerItemId = insertTrackingItem('owner');
    const db = getDatabase();
    db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 3)').run(ownerItemId);
    insertShare(db, 'owner', 'user', [
      {
        listType: 'tracking',
        contentType: 'series',
        readMode: 'all',
        canRead: true,
        canCreate: false,
        canUpdate: true,
        canDelete: false,
      },
    ]);
    vi.stubGlobal('fetch', async () => {
      insertShare(db, 'owner', 'user', []);
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      {
        usernameHash: 'user',
        params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-series' },
        query: { ownerShareCode: getUserShareCode('owner') },
      },
      response
    );
    const { register } = await import('./refresh-tracking-seasons-api');
    register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
    expect(db.prepare('SELECT episodes FROM series_tracking_seasons').pluck().all()).toEqual([3]);
  });

  it('rejects shared owner refresh without exact update permission', async () => {
    insertTrackingItem('user');
    insertTrackingItem('owner');
    insertShare(getDatabase(), 'owner', 'user', [
      {
        listType: 'tracking',
        contentType: 'series',
        canRead: true,
        canCreate: false,
        canUpdate: false,
        canDelete: false,
        readMode: 'all',
      },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-series' },
      query: { ownerShareCode: getUserShareCode('owner') },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-tracking-seasons-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns 400 when external provider is unsupported', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'tmdb', externalIdentityId: '603' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-tracking-seasons-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sets watched timestamp after refreshed metadata changes completion status', async () => {
    const itemId = insertTrackingItem();
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, ?, ?)')
      .run(itemId, 1, 1);
    process.env.OMDB_API_KEY = 'key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(metadataServiceResponse({ seasons: [{ season: 1, episodes: 1, titles: ['Pilot'] }] }))
    );
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-series' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-tracking-seasons-api');
    register(app);

    await handlerPromise();
    expect(
      getDatabase().prepare('SELECT completed_at FROM collection_item_tracker_state WHERE item_id = ?').get(itemId)
    ).toEqual({
      completed_at: expect.any(String),
    });
  });

  it('clears watched timestamp when refreshed metadata adds unwatched episodes', async () => {
    const itemId = insertTrackingItem();
    getDatabase()
      .prepare('UPDATE collection_item_tracker_state SET completed_at = ? WHERE item_id = ?')
      .run('2025-01-01 00:00:00', itemId);
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, ?, ?)')
      .run(itemId, 1, 1);
    process.env.OMDB_API_KEY = 'key';
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          metadataServiceResponse({ seasons: [{ season: 1, episodes: 2, titles: ['Pilot', 'Episode 2'] }] })
        )
    );
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-series' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-tracking-seasons-api');
    register(app);

    await handlerPromise();
    expect(
      getDatabase().prepare('SELECT completed_at FROM collection_item_tracker_state WHERE item_id = ?').get(itemId)
    ).toEqual({
      completed_at: null,
    });
  });

  it('rejects metadata that would discard progress even when saved seasons are missing', async () => {
    const itemId = insertTrackingItem();
    getDatabase()
      .prepare('UPDATE collection_item_tracker_state SET completed_at = ? WHERE item_id = ?')
      .run('2025-01-01 00:00:00', itemId);
    getDatabase()
      .prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, ?, ?), (?, ?, ?)')
      .run(itemId, 1, 1, itemId, 1, 3);
    process.env.OMDB_API_KEY = 'key';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(metadataServiceResponse({ seasons: [{ season: 1, episodes: 1, titles: ['Pilot'] }] }))
    );
    const response = mockResponse();
    const request: any = {
      params: { externalIdentitySource: 'omdb', externalIdentityId: 'tt-series' },
      usernameHash: 'user',
    };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./refresh-tracking-seasons-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(502);
    expect(
      getDatabase()
        .prepare('SELECT season, episode FROM series_completed_episodes WHERE item_id = ? ORDER BY season, episode')
        .all(itemId)
    ).toEqual([
      { season: 1, episode: 1 },
      { season: 1, episode: 3 },
    ]);
    expect(
      getDatabase().prepare('SELECT completed_at FROM collection_item_tracker_state WHERE item_id = ?').get(itemId)
    ).toEqual({
      completed_at: '2025-01-01 00:00:00',
    });
  });
});
