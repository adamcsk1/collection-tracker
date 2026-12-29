import { beforeEach, describe, expect, it } from 'vitest';
import { getDatabase } from '../database';
import { trackerHash } from '../../../../test/mocks/tracker-hash-mock';
import {
  deleteTrackingSeasons,
  deleteTrackingSeasonsByExternalId,
  findExactTrackingSeriesId,
  findTrackingSeasons,
  findTrackingSeasonsByExternalId,
  hasSeriesTrackingData,
  hasUnexportableSeriesTrackingData,
  initializeTrackingSeasonsByExternalId,
  replaceTrackingSeasons,
  replaceTrackingSeasonsByExternalId,
} from './tracking-season-repository';

const usernameHash = 'series-user';
const imdbId = 'tt1234567';

const insertTrackingSeries = (): void => {
  const db = getDatabase();
  db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run(usernameHash, 'token');
  db.prepare(
    `INSERT INTO collection_items
     (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower,
      year, contributors, description, image, content_hash, content_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    usernameHash,
    'imdb',
    imdbId,
    `imdb:${imdbId}`,
    'tracking',
    'Series',
    'series',
    '2026',
    '',
    '',
    '',
    'series-hash',
    'series'
  );
  db.prepare(
    `INSERT INTO external_item_identities
     (username_hash, external_provider, external_item_id, canonical_item_id, source_confidence)
     VALUES (?, ?, ?, ?, ?)`
  ).run(usernameHash, 'omdb', imdbId, `imdb:${imdbId}`, 'alias');
};

describe('tracking-season-repository', () => {
  beforeEach(() => {
    insertTrackingSeries();
  });

  it('only flags misplaced series rows belonging to the exporting account', () => {
    const db = getDatabase();
    replaceTrackingSeasons(db, usernameHash, imdbId, [{ season: 1, episodes: 2 }]);
    expect(hasUnexportableSeriesTrackingData(db, usernameHash)).toBe(false);
    db.prepare("UPDATE collection_items SET list_type = 'library'").run();
    expect(hasUnexportableSeriesTrackingData(db, usernameHash)).toBe(true);
    expect(hasUnexportableSeriesTrackingData(db, 'other')).toBe(false);
  });

  it('stores, reads, and deletes season metadata through IMDb identity', () => {
    const db = getDatabase();
    const itemId = findExactTrackingSeriesId(db, usernameHash, 'imdb', imdbId)!;
    expect(hasSeriesTrackingData(db, itemId)).toBe(false);

    expect(
      replaceTrackingSeasons(db, usernameHash, imdbId, [
        { season: 1, episodes: 2, titles: ['Pilot', 'Finale'] },
        { season: 2, episodes: 1 },
      ])
    ).toEqual([
      { season: 1, episodes: 2, titles: ['Pilot', 'Finale'] },
      { season: 2, episodes: 1, titles: [] },
    ]);
    expect(findTrackingSeasons(db, usernameHash, imdbId)).toHaveLength(2);
    expect(hasSeriesTrackingData(db, itemId)).toBe(true);

    deleteTrackingSeasons(db, usernameHash, imdbId);

    expect(findTrackingSeasons(db, usernameHash, imdbId)).toEqual([]);
    db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 1)').run(itemId);
    expect(hasSeriesTrackingData(db, itemId)).toBe(true);
  });

  it('uses the first saved seasons on initialization but still allows an explicit replacement', () => {
    const db = getDatabase();
    const itemId = findExactTrackingSeriesId(db, usernameHash, 'imdb', imdbId)!;
    const custom = [{ season: 1, episodes: 3, titles: ['First', 'Second', 'Third'] }];
    const fetched = [{ season: 1, episodes: 2, titles: [] }];
    const target = [db, usernameHash, 'imdb', imdbId, itemId, trackerHash(imdbId, usernameHash, 'imdb')] as const;
    expect(initializeTrackingSeasonsByExternalId(...target, custom)).toEqual(custom);
    expect(initializeTrackingSeasonsByExternalId(...target, fetched)).toEqual(custom);
    expect(initializeTrackingSeasonsByExternalId(...target, [])).toEqual(custom);
    expect(replaceTrackingSeasonsByExternalId(db, usernameHash, 'omdb', imdbId, fetched)).toEqual(fetched);
  });

  it('distinguishes missing metadata from a conflict with legacy watched episodes', () => {
    const database = getDatabase();
    const identity = [database, usernameHash, 'imdb', imdbId] as const;
    const itemId = findExactTrackingSeriesId(...identity)!;
    const initialize = () =>
      initializeTrackingSeasonsByExternalId(...identity, itemId, trackerHash(imdbId, usernameHash, 'imdb'), []);
    expect(initialize()).toEqual([]);
    database.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 3)').run(itemId);
    expect(initialize()).toBeNull();
  });

  it.each(['delete', 'replace'])('cancels pending initialization on an explicit empty %s', (action) => {
    const db = getDatabase();
    const identity = [db, usernameHash, 'imdb', imdbId] as const;
    const itemId = findExactTrackingSeriesId(...identity)!;
    const hash = trackerHash(imdbId, usernameHash, 'imdb');
    const revision = db.prepare('SELECT progress_revision FROM collection_items WHERE id = ?').pluck();
    const before = revision.get(itemId);
    if (action === 'delete') deleteTrackingSeasonsByExternalId(...identity);
    else replaceTrackingSeasonsByExternalId(...identity, []);
    expect(revision.get(itemId)).not.toBe(before);
    expect(initializeTrackingSeasonsByExternalId(...identity, itemId, hash, [{ season: 1, episodes: 3 }])).toBeNull();
    expect(findTrackingSeasonsByExternalId(...identity)).toEqual([]);
  });

  it('does not initialize through a retained alias or a different physical row', () => {
    const db = getDatabase();
    const itemId = findExactTrackingSeriesId(db, usernameHash, 'imdb', imdbId)!;
    const seasons = [{ season: 1, episodes: 3 }];
    expect(findExactTrackingSeriesId(db, usernameHash, 'omdb', imdbId)).toBeNull();
    const hash = trackerHash(imdbId, usernameHash, 'imdb');
    expect(initializeTrackingSeasonsByExternalId(db, usernameHash, 'omdb', imdbId, itemId, hash, seasons)).toEqual([]);
    expect(initializeTrackingSeasonsByExternalId(db, usernameHash, 'imdb', imdbId, itemId + 1, hash, seasons)).toEqual(
      []
    );
    expect(findTrackingSeasons(db, usernameHash, imdbId)).toEqual([]);
  });

  it('does not initialize seasons on a movie that took the series identity during a fetch', () => {
    const db = getDatabase();
    const itemId = findExactTrackingSeriesId(db, usernameHash, 'imdb', imdbId)!;
    db.prepare("UPDATE collection_items SET content_type = 'movie'").run();
    for (const provider of ['omdb', 'imdb']) {
      expect(
        initializeTrackingSeasonsByExternalId(db, usernameHash, provider, imdbId, itemId, 'old', [
          { season: 1, episodes: 3 },
        ])
      ).toEqual([]);
    }
    expect(db.prepare('SELECT * FROM series_tracking_seasons').all()).toEqual([]);
  });

  it('resolves canonical aliases for season metadata operations', () => {
    const db = getDatabase();

    expect(replaceTrackingSeasonsByExternalId(db, usernameHash, 'omdb', imdbId, [{ season: 3, episodes: 1 }])).toEqual([
      { season: 3, episodes: 1, titles: [] },
    ]);
    expect(findTrackingSeasonsByExternalId(db, usernameHash, 'omdb', imdbId)).toHaveLength(1);

    deleteTrackingSeasonsByExternalId(db, usernameHash, 'omdb', imdbId);

    expect(findTrackingSeasonsByExternalId(db, usernameHash, 'omdb', imdbId)).toEqual([]);
  });

  it('returns empty results and no-ops when tracking identities do not exist', () => {
    const db = getDatabase();

    expect(findTrackingSeasons(db, usernameHash, 'missing')).toEqual([]);
    expect(findTrackingSeasonsByExternalId(db, usernameHash, 'omdb', 'tt9999999')).toEqual([]);
    expect(replaceTrackingSeasons(db, usernameHash, 'missing', [])).toEqual([]);
    expect(replaceTrackingSeasonsByExternalId(db, usernameHash, 'omdb', 'tt9999999', [])).toEqual([]);

    deleteTrackingSeasons(db, usernameHash, 'missing');
    deleteTrackingSeasonsByExternalId(db, usernameHash, 'omdb', 'tt9999999');
  });
});
