import { TrackingSeasonMetadataModel } from '@shared/models/api-model';
import Database from 'better-sqlite3';
import { getApiItemHash } from './collection/collection-mapper';
import { findCollectionItemByExternalId } from './collection/collection-read-repository';
import { resolveCanonicalItemId } from './external-item-identity-repository';
import { episodesExistInSeasons, findCompletedEpisodesByExternalId } from './series-completed-episodes-repository';
import { TrackingSeasonRow } from './tracking-season-model';

export const hasSeriesTrackingData = (db: Database.Database, itemId: number): boolean =>
  !!db
    .prepare(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM series_tracking_seasons WHERE item_id = ?)
       OR EXISTS (SELECT 1 FROM series_completed_episodes WHERE item_id = ?)`
    )
    .get(itemId, itemId);

export const hasUnexportableSeriesTrackingData = (db: Database.Database, usernameHash: string): boolean =>
  !!db
    .prepare(
      `SELECT 1 FROM collection_items
       WHERE username_hash = ? AND (list_type != 'tracking' OR content_type != 'series')
         AND (EXISTS (SELECT 1 FROM series_tracking_seasons WHERE item_id = collection_items.id)
           OR EXISTS (SELECT 1 FROM series_completed_episodes WHERE item_id = collection_items.id))
       LIMIT 1`
    )
    .get(usernameHash);

const findTrackingItemId = (db: Database.Database, usernameHash: string, imdbId: string): number | null => {
  const row = db
    .prepare(
      `SELECT id
       FROM collection_items
       WHERE username_hash = ?
         AND list_type = ?
         AND (
           (external_provider = 'imdb' AND external_item_id = ?)
           OR EXISTS (
             SELECT 1
             FROM external_item_identities imdb_identity
             WHERE imdb_identity.username_hash = collection_items.username_hash
               AND imdb_identity.canonical_item_id = collection_items.canonical_item_id
               AND imdb_identity.external_provider = 'imdb'
               AND imdb_identity.external_item_id = ?
           )
         )`
    )
    .get(usernameHash, 'tracking', imdbId, imdbId) as { id: number } | undefined;
  return row?.id ?? null;
};

export const findExactTrackingSeriesId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string
): number | null => {
  const exactRow = db
    .prepare(
      `SELECT id
       FROM collection_items
       WHERE username_hash = ? AND external_provider = ? AND external_item_id = ? AND list_type = ? AND content_type = 'series'`
    )
    .get(usernameHash, externalProvider, externalItemId, 'tracking') as { id: number } | undefined;
  return exactRow?.id ?? null;
};

const findTrackingItemIdByExternalId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string
): number | null => {
  const exactId = findExactTrackingSeriesId(db, usernameHash, externalProvider, externalItemId);
  if (exactId !== null) return exactId;
  const canonicalItemId = resolveCanonicalItemId(db, usernameHash, externalProvider, externalItemId);
  const canonicalRow = db
    .prepare(
      `SELECT id
       FROM collection_items
       WHERE username_hash = ? AND canonical_item_id = ? AND list_type = ? AND content_type = 'series'`
    )
    .get(usernameHash, canonicalItemId, 'tracking') as { id: number } | undefined;
  return canonicalRow?.id ?? null;
};

const findTrackingSeasonsByItemId = (db: Database.Database, itemId: number | null): TrackingSeasonMetadataModel[] => {
  if (!itemId) return [];
  return (
    db
      .prepare(
        `SELECT season, episodes, episode_titles
            FROM series_tracking_seasons
            WHERE item_id = ?
            ORDER BY season`
      )
      .all(itemId) as TrackingSeasonRow[]
  ).map((row) => {
    const titles = row.episode_titles ? (JSON.parse(row.episode_titles) as string[]) : [];
    return { season: row.season, episodes: row.episodes, titles };
  });
};

export const findTrackingSeasons = (
  db: Database.Database,
  usernameHash: string,
  imdbId: string
): TrackingSeasonMetadataModel[] => {
  const itemId = findTrackingItemId(db, usernameHash, imdbId);
  return findTrackingSeasonsByItemId(db, itemId);
};

export const findTrackingSeasonsByExternalId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string
): TrackingSeasonMetadataModel[] => {
  const itemId = findTrackingItemIdByExternalId(db, usernameHash, externalProvider, externalItemId);
  return findTrackingSeasonsByItemId(db, itemId);
};

export const replaceTrackingSeasons = (
  db: Database.Database,
  usernameHash: string,
  imdbId: string,
  seasons: TrackingSeasonMetadataModel[]
): TrackingSeasonMetadataModel[] => {
  const itemId = findTrackingItemId(db, usernameHash, imdbId);
  if (!itemId) return [];

  const transaction = db.transaction(() => {
    db.prepare('DELETE FROM series_tracking_seasons WHERE item_id = ?').run(itemId);

    const insert = db.prepare(
      `INSERT INTO series_tracking_seasons (item_id, season, episodes, episode_titles)
       VALUES (?, ?, ?, ?)`
    );
    for (const season of seasons) {
      const titlesJson = season.titles?.length ? JSON.stringify(season.titles) : null;
      insert.run(itemId, season.season, season.episodes, titlesJson);
    }
  });

  transaction();
  return findTrackingSeasons(db, usernameHash, imdbId);
};

export const replaceTrackingSeasonsByExternalId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string,
  seasons: TrackingSeasonMetadataModel[]
): TrackingSeasonMetadataModel[] => {
  const itemId = findTrackingItemIdByExternalId(db, usernameHash, externalProvider, externalItemId);
  if (!itemId) return [];

  const transaction = db.transaction(() => {
    clearTrackingSeasons(db, itemId, !seasons.length);

    const insert = db.prepare(
      `INSERT INTO series_tracking_seasons (item_id, season, episodes, episode_titles)
       VALUES (?, ?, ?, ?)`
    );
    for (const season of seasons) {
      const titlesJson = season.titles?.length ? JSON.stringify(season.titles) : null;
      insert.run(itemId, season.season, season.episodes, titlesJson);
    }
  });

  transaction();
  return findTrackingSeasonsByExternalId(db, usernameHash, externalProvider, externalItemId);
};

export const initializeTrackingSeasonsByExternalId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string,
  originalItemId: number,
  originalHash: string,
  fetched: TrackingSeasonMetadataModel[]
): TrackingSeasonMetadataModel[] | null =>
  db
    .transaction(() => {
      const identity = [db, usernameHash, externalProvider, externalItemId] as const;
      const current = findCollectionItemByExternalId(...identity, 'tracking');
      if (current?.id !== originalItemId || current.content_type !== 'series') return [];
      // Custom seasons saved while the provider request was pending take precedence, even if it returned nothing.
      const saved = findTrackingSeasonsByItemId(db, originalItemId);
      if (saved.length) return saved;
      if (getApiItemHash(current) !== originalHash) return null;
      if (!episodesExistInSeasons(findCompletedEpisodesByExternalId(...identity), fetched)) return null;
      if (!fetched.length) return [];
      return replaceTrackingSeasonsByExternalId(...identity, fetched);
    })
    .immediate();

const clearTrackingSeasons = (db: Database.Database, itemId: number, explicitClear: boolean): void => {
  const { changes } = db.prepare('DELETE FROM series_tracking_seasons WHERE item_id = ?').run(itemId);
  // Even an empty clear cancels pending completion, including after a later manual season save.
  if (explicitClear)
    db.prepare(
      'UPDATE collection_items SET progress_revision = progress_revision + 1, tracking_revision = tracking_revision + ? WHERE id = ?'
    ).run(changes ? 0 : 1, itemId);
};

export const deleteTrackingSeasons = (db: Database.Database, usernameHash: string, imdbId: string): void => {
  const itemId = findTrackingItemId(db, usernameHash, imdbId);
  if (!itemId) return;
  db.prepare('DELETE FROM series_tracking_seasons WHERE item_id = ?').run(itemId);
};

export const deleteTrackingSeasonsByExternalId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string
): void => {
  const itemId = findTrackingItemIdByExternalId(db, usernameHash, externalProvider, externalItemId);
  if (!itemId) return;
  clearTrackingSeasons(db, itemId, true);
};
