import type { UserExportApiResponseModel } from '@shared/models/api-model';
import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { getDatabase } from '../core/database/database';
import { afterEach, describe, expect, it, vi } from 'vitest';

const insertItem = (
  imdbId: string,
  listType: 'library' | 'tracking',
  title: string,
  year: string,
  ratings: [string, string, string],
  userRate: number,
  image: string,
  contentHash: string,
  completedAt: string | null = null,
  contentType: 'movie' | 'series' = listType === 'library' ? 'movie' : 'series'
): number => {
  const db = getDatabase();
  const result = db
    .prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, user_rate, contributors, description, image, content_hash, content_type)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      'user',
      'omdb',
      imdbId,
      `imdb:${imdbId}`,
      listType,
      title,
      title.toLowerCase(),
      year,
      userRate,
      'Actor',
      'Plot',
      image,
      contentHash,
      contentType
    );
  const itemId = Number(result.lastInsertRowid);
  const insertRating = db.prepare(
    'INSERT INTO collection_item_external_ratings (item_id, source, value) VALUES (?, ?, ?)'
  );
  insertRating.run(itemId, 'imdb', ratings[0]);
  insertRating.run(itemId, 'rotten-tomatoes', ratings[1]);
  insertRating.run(itemId, 'metacritic', ratings[2]);
  db.prepare(
    `INSERT INTO external_item_identities
      (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
     VALUES (?, ?, ?, ?, ?)`
  ).run('user', `imdb:${imdbId}`, 'imdb', imdbId, 'alias');
  if (listType === 'tracking') {
    db.prepare('INSERT INTO collection_item_tracker_state (item_id, completed_at) VALUES (?, ?)').run(
      itemId,
      completedAt
    );
  }
  return itemId;
};

const exportUserData = async (): Promise<UserExportApiResponseModel> => {
  const response = mockResponse();
  const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
  (await import('./export-api')).register(app);
  await handlerPromise();
  return response.send.mock.calls[0][0];
};

const importUserData = async (body: UserExportApiResponseModel) => {
  const response = mockResponse();
  const { app, handlerPromise } = buildApp({ usernameHash: 'user', body }, response);
  (await import('./import-api')).register(app);
  await handlerPromise();
  expect(response.send).toHaveBeenCalledWith(
    expect.objectContaining({ importedCollectionItems: body.collectionItems.length })
  );
};

describe('export-api', () => {
  afterEach(() => {
    vi.doUnmock('../core/utils/collection-limits-const');
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('returns all user-owned data', async () => {
    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);
    const db = getDatabase();

    db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('user', 'token');
    const featurePreferences = {
      books: true,
      wishlist: false,
      upNext: true,
      tracking: true,
    };
    db.prepare(
      'INSERT INTO user_settings (username_hash, theme, animated_background, language, collection_feature_preferences) VALUES (?, ?, ?, ?, ?)'
    ).run('user', 'dark', 0, 'en', JSON.stringify(featurePreferences));
    const libraryItemId = insertItem('tt123', 'library', 'Movie', '2020', ['8.0', '90', '85'], 9, 'img.jpg', 'hash1');
    const seriesItemId = insertItem(
      'tt456',
      'tracking',
      'Series',
      '2021',
      ['7.5', '80', '75'],
      8,
      'img2.jpg',
      'hash2',
      '2026-04-05 00:00:00'
    );
    insertItem(
      'tt789',
      'tracking',
      'Tracker Movie',
      '2022',
      ['9.0', '95', '90'],
      10,
      'img3.jpg',
      'hash3',
      '2026-01-01 00:00:00',
      'movie'
    );
    db.prepare('INSERT INTO collection_item_tags (item_id, tag) VALUES (?, ?)').run(libraryItemId, '#owned');
    db.prepare(
      'INSERT INTO tag_configs (username_hash, tag, color, use_for_image_border, use_for_text_color, use_for_image_badge, weight) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('user', '#owned', '#111111', 1, 0, 0, 1);
    db.prepare(
      'INSERT INTO series_tracking_seasons (item_id, season, episodes, episode_titles) VALUES (?, ?, ?, ?)'
    ).run(seriesItemId, 1, 10, JSON.stringify(['Episode 1']));
    db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, ?, ?)').run(
      seriesItemId,
      1,
      1
    );

    const { register } = await import('./export-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      type: 'collection-tracker-export',
      version: 11,
      userSettings: {
        theme: 'dark',
        animatedBackground: false,
        language: 'en',
        collectionFeaturePreferences: { ...featurePreferences, music: true },
      },
      collectionItems: expect.arrayContaining([
        expect.objectContaining({
          IMDbId: 'tt123',
          listType: 'library',
          title: 'Movie',
          tags: ['#owned'],
          canonicalItemId: 'imdb:tt123',
          externalIds: expect.arrayContaining([
            { source: 'imdb', id: 'tt123' },
            { source: 'omdb', id: 'tt123' },
          ]),
          progressCurrent: null,
          progressTotal: null,
        }),
        expect.objectContaining({
          IMDbId: 'tt789',
          listType: 'tracking',
          title: 'Tracker Movie',
          canonicalItemId: 'imdb:tt789',
          progressCurrent: null,
          progressTotal: null,
        }),
        expect.objectContaining({
          IMDbId: 'tt456',
          listType: 'tracking',
          title: 'Series',
          watchedAt: '2026-04-05 00:00:00',
          canonicalItemId: 'imdb:tt456',
          progressCurrent: null,
          progressTotal: null,
        }),
      ]),
      tagManagement: [
        {
          tag: '#owned',
          color: '#111111',
          useForImageBorder: true,
          useForTextColor: false,
          useForImageBadge: false,
          weight: 1,
        },
      ],
      trackingData: {
        'omdb/tt456': {
          seasons: [{ season: 1, episodes: 10, titles: ['Episode 1'] }],
          completedEpisodes: [{ season: 1, episode: 1 }],
        },
      },
    });
  });

  it('replaces an obsolete canonical ID when its alias is no longer present', async () => {
    const db = getDatabase();
    db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('user', 'token');
    insertItem('tt123', 'library', 'Movie', '2020', ['8.0', '90', '85'], 9, '', 'hash');
    db.prepare("UPDATE collection_items SET external_item_id = 'catalog/123'").run();
    db.prepare('DELETE FROM external_item_identities').run();
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    const { register } = await import('./export-api');
    register(app);
    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith(
      expect.objectContaining({ collectionItems: [expect.objectContaining({ canonicalItemId: 'omdb:catalog/123' })] })
    );
  });

  it('rejects a backup above the combined identity budget instead of truncating it', async () => {
    vi.doMock('../core/utils/collection-limits-const', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../core/utils/collection-limits-const')>()),
      MAX_FULL_IMPORT_EXTERNAL_IDENTITIES: 3,
    }));
    getDatabase().prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
    insertItem('tt123', 'library', 'First', '2020', ['8.0', '90', '85'], 9, '', 'first');
    insertItem('tt456', 'library', 'Second', '2021', ['8.0', '90', '85'], 9, '', 'second');
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    (await import('./export-api')).register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(413);
    expect(response.send).toHaveBeenCalledWith();
  });

  it('round-trips legacy progress beyond saved counts without altering live season metadata', async () => {
    const db = getDatabase();
    db.prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
    const itemId = insertItem('tt123', 'tracking', 'Series', '2020', ['8.0', '90', '85'], 9, '', 'first');
    db.prepare(
      'INSERT INTO series_tracking_seasons (item_id, season, episodes, episode_titles) VALUES (?, 2, 1, ?)'
    ).run(itemId, '["Title"]');
    db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 2, 3), (?, 1, 2)').run(
      itemId,
      itemId
    );
    const backup = await exportUserData();
    expect(backup.trackingData['omdb/tt123']).toEqual({
      seasons: [
        { season: 1, episodes: 2, titles: [] },
        { season: 2, episodes: 3, titles: ['Title'] },
      ],
      completedEpisodes: [
        { season: 1, episode: 2 },
        { season: 2, episode: 3 },
      ],
    });
    expect(db.prepare('SELECT season, episodes FROM series_tracking_seasons').all()).toEqual([
      { season: 2, episodes: 1 },
    ]);
    await importUserData(backup);
    expect((await exportUserData()).trackingData).toEqual(backup.trackingData);
  });

  it.each([
    ['primary', 'catalog//123'],
    ['primary', 'catalog/123/'],
    ['alias', 'legacy//123'],
    ['isbn', '9780306406158'],
  ])('refuses unrestorable legacy %s %s without rewriting identities', async (kind, id) => {
    const db = getDatabase();
    db.prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
    const itemId = insertItem('tt123', 'tracking', 'Series', '2020', ['8.0', '90', '85'], 9, '', 'first');
    if (kind === 'primary') db.prepare('UPDATE collection_items SET external_item_id = ? WHERE id = ?').run(id, itemId);
    else
      db.prepare(
        `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
         VALUES ('user', 'imdb:tt123', ?, ?)`
      ).run(kind === 'isbn' ? 'isbn' : 'omdb', id);
    const snapshot = () => [
      db.prepare('SELECT * FROM collection_items').all(),
      db.prepare('SELECT * FROM external_item_identities').all(),
    ];
    const before = snapshot();
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    (await import('./export-api')).register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(409);
    expect(snapshot()).toEqual(before);
  });

  it('refuses oversized legacy data without truncating it or returning an unrestorable backup', async () => {
    const db = getDatabase();
    db.prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
    const title = 'x'.repeat(1025);
    insertItem('tt123', 'library', title, '2020', ['8.0', '90', '85'], 9, '', 'first');
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ usernameHash: 'user' }, response);
    (await import('./export-api')).register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(413);
    expect(db.prepare('SELECT title FROM collection_items').pluck().get()).toBe(title);
  });

  it('round-trips legacy alias collisions and split primaries without rewriting the live account', async () => {
    const db = getDatabase();
    db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('user', 'token');
    const addMovie = (id: string, list: 'library' | 'tracking') =>
      insertItem(
        id,
        list,
        id,
        '2020',
        ['8.0', '90', '85'],
        9,
        '',
        id,
        list === 'tracking' ? '2026-01-02' : null,
        'movie'
      );
    addMovie('tt1000010', 'library');
    addMovie('tt1000011', 'tracking');
    db.prepare(
      "UPDATE external_item_identities SET canonical_item_id = 'imdb:tt1000011' WHERE external_item_id = 'tt1000010'"
    ).run();
    const stronger = addMovie('tt1234567', 'library');
    const weaker = addMovie('tt0000000', 'tracking');
    db.prepare("UPDATE collection_items SET external_item_id = 'catalog/123' WHERE id IN (?, ?)").run(stronger, weaker);
    db.prepare("UPDATE collection_items SET canonical_item_id = 'omdb:catalog/123' WHERE id = ?").run(weaker);
    db.prepare("DELETE FROM external_item_identities WHERE external_item_id = 'tt0000000'").run();
    db.prepare(
      `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
       VALUES ('user', 'imdb:tt1000010', 'omdb', 'tt1000010'),
              ('user', 'omdb:catalog/123', 'omdb', 'catalog/123'),
              ('user', 'imdb:tt1234567', 'openlibrary', 'OL123W')`
    ).run();
    const insertAlias = db.prepare(
      `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
       VALUES ('user', ?, 'omdb', ?)`
    );
    const aliases = Array.from({ length: 20 }, (_, index) => `catalog/alias-${index}`);
    for (const [index, alias] of aliases.entries()) {
      insertAlias.run(index < 10 ? 'omdb:catalog/123' : 'imdb:tt1234567', alias);
    }
    const snapshot = () => db.prepare('SELECT * FROM external_item_identities ORDER BY external_item_id').all();
    const before = snapshot();
    const body = await exportUserData();
    expect(snapshot()).toEqual(before);
    expect(db.prepare('SELECT canonical_item_id FROM collection_items WHERE id = ?').pluck().get(weaker)).toBe(
      'omdb:catalog/123'
    );
    await importUserData(body);
    expect(
      db
        .prepare("SELECT external_item_id FROM external_item_identities WHERE canonical_item_id = 'imdb:tt1234567'")
        .pluck()
        .all()
    ).toEqual(expect.arrayContaining(aliases));
    expect(
      db.prepare('SELECT external_item_id, canonical_item_id FROM collection_items ORDER BY external_item_id').all()
    ).toEqual([
      { external_item_id: 'catalog/123', canonical_item_id: 'imdb:tt1234567' },
      { external_item_id: 'catalog/123', canonical_item_id: 'imdb:tt1234567' },
      { external_item_id: 'tt1000010', canonical_item_id: 'imdb:tt1000010' },
      { external_item_id: 'tt1000011', canonical_item_id: 'imdb:tt1000011' },
    ]);
    expect(snapshot()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          external_provider: 'imdb',
          external_item_id: 'tt1000010',
          canonical_item_id: 'imdb:tt1000010',
        }),
        expect.objectContaining({ external_item_id: 'OL123W', canonical_item_id: 'imdb:tt1234567' }),
      ])
    );
    expect(db.prepare('SELECT completed_at FROM collection_item_tracker_state').pluck().all()).toEqual([
      '2026-01-02',
      '2026-01-02',
    ]);
  });

  it.each(['library', 'tracking'] as const)(
    'keeps the explicit IMDb mapping in %s when another alias implies the same ID',
    async (listType) => {
      const db = getDatabase();
      db.prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
      const ratings: [string, string, string] = ['8.0', '90', '85'];
      const original = insertItem('tt123', listType, 'Original', '2020', ratings, 8, '', 'original', null, 'movie');
      db.prepare("UPDATE collection_items SET external_item_id = 'catalog/123' WHERE id = ?").run(original);
      const otherList = listType === 'library' ? 'tracking' : 'library';
      insertItem('tt456', otherList, 'Other', '2021', ratings, 7, '', 'other', null, 'movie');
      db.prepare(
        `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
         VALUES ('user', 'imdb:tt456', 'omdb', 'tt123')`
      ).run();

      await importUserData(await exportUserData());
      expect(
        db
          .prepare("SELECT canonical_item_id FROM collection_items WHERE external_item_id = 'catalog/123'")
          .pluck()
          .get()
      ).toBe('imdb:tt123');
      expect(
        db
          .prepare("SELECT canonical_item_id FROM external_item_identities WHERE external_item_id = 'tt123'")
          .pluck()
          .all()
      ).toEqual(['imdb:tt123']);
    }
  );

  it.each(['library', 'wishlist'])('keeps a linked edition in %s when repairing a split primary', async (listType) => {
    const db = getDatabase();
    db.prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
    db.prepare(
      `INSERT INTO collection_items
       (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash)
       VALUES ('user', 'omdb', 'catalog/456', 'omdb:catalog/123', ?, 'Other', 'other', '', '', '', 'other'),
              ('user', 'omdb', 'catalog/123', 'omdb:catalog/123', 'tracking', 'Old', 'old', '', '', '', 'old'),
              ('user', 'omdb', 'catalog/123', 'imdb:tt1234567', 'wishlist', 'New', 'new', '', '', '', 'new')`
    ).run(listType);
    db.prepare(
      `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
       VALUES ('user', 'omdb:catalog/123', 'omdb', 'catalog/123'),
              ('user', 'omdb:catalog/123', 'omdb', 'catalog/456'),
              ('user', 'omdb:catalog/123', 'omdb', 'alt'),
              ('user', 'imdb:tt1234567', 'imdb', 'tt1234567'),
              ('user', 'imdb:tt1234567', 'openlibrary', 'OL123W')`
    ).run();
    await importUserData(await exportUserData());
    expect(
      db.prepare('SELECT canonical_item_id FROM collection_items ORDER BY external_item_id').pluck().all()
    ).toEqual(['imdb:tt1234567', 'imdb:tt1234567', listType === 'wishlist' ? 'omdb:catalog/456' : 'imdb:tt1234567']);
    expect(db.prepare("SELECT 1 FROM external_item_identities WHERE external_item_id = 'alt'").get()).toBeDefined();
  });

  it('restores a maximum length title whose lowercase cache doubles in size', async () => {
    getDatabase().prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('user', 'token')").run();
    const title = 'İ'.repeat(1024);
    insertItem('tt123', 'library', title, '2020', ['8.0', '90', '85'], 9, '', 'hash');
    const backup = await exportUserData();
    expect(backup.collectionItems[0].titleLower).toHaveLength(2048);
    await importUserData(backup);
    expect((await exportUserData()).collectionItems[0]).toMatchObject({ title, titleLower: title.toLowerCase() });
  });

  it('returns empty data when user has no data', async () => {
    const response = mockResponse();
    const request: any = { usernameHash: 'empty-user' };
    const { app, handlerPromise } = buildApp(request, response);
    const db = getDatabase();
    db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('empty-user', 'token');

    const { register } = await import('./export-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({
      type: 'collection-tracker-export',
      version: 11,
      userSettings: {},
      collectionItems: [],
      tagManagement: [],
      trackingData: {},
    });
  });
});
