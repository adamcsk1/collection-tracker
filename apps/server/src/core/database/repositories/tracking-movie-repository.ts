import { CollectionItemApiModel, CollectionListTypeModel } from '@shared/models/api-model';
import Database from 'better-sqlite3';
import { debugLog } from '../../logger';
import {
  findCollectionItemByExternalId,
  findCollectionItemByImdbId,
  findTrackingCopiesForSources,
} from './collection/collection-read-repository';
import {
  completeTrackingCopies,
  copyItemToTracking,
  deleteCollectionItemByExternalId,
} from './collection/collection-write-repository';
import { collectionItemProjection, CollectionItemRow } from './collection/collection-model';
import { deleteUnreferencedExternalItemIdentities } from './external-item-identity-repository';

const movieContentCondition = `content_type = 'movie'`;

export const copyLibraryMovieToCompleted = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash: string,
  imdbId: string
): CollectionItemApiModel | null => copyMovieToCompleted(db, usernameHash, sourceOwnerHash, imdbId, 'library', false);

export const copyMovieToCompleted = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash: string,
  imdbId: string,
  sourceListType: CollectionListTypeModel,
  deleteSource = false
): CollectionItemApiModel | null => {
  const sourceRow = findCollectionItemByImdbId(db, sourceOwnerHash, imdbId, sourceListType);
  if (sourceRow?.content_type !== 'movie') return null;
  return copyItemToTracking(db, usernameHash, sourceRow, true, deleteSource)?.item ?? null;
};

export const clearCompletedTrackingItem = (
  db: Database.Database,
  usernameHash: string,
  row: CollectionItemRow
): boolean => {
  if (row.content_type !== 'movie' || row.watched_at === null) return false;
  deleteCollectionItemByExternalId(db, usernameHash, row.external_provider, row.external_item_id ?? '', 'tracking');
  return true;
};

export const deleteCompletedItem = (db: Database.Database, usernameHash: string, imdbId: string): boolean => {
  const existingItem = findCollectionItemByImdbId(db, usernameHash, imdbId, 'tracking');
  if (!existingItem) return false;
  return clearCompletedTrackingItem(db, usernameHash, existingItem);
};

export const deleteCompletedItemByExternalId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string
): boolean => {
  const existingItem = findCollectionItemByExternalId(db, usernameHash, externalProvider, externalItemId, 'tracking');
  if (!existingItem) return false;
  return clearCompletedTrackingItem(db, usernameHash, existingItem);
};

export const deleteAllCompletedItems = (db: Database.Database, usernameHash: string): number =>
  db.transaction(() => {
    const deleted = db
      .prepare(
        `DELETE FROM collection_items
         WHERE username_hash = ? AND list_type = 'tracking' AND content_type = 'movie'
           AND EXISTS (
             SELECT 1 FROM collection_item_tracker_state
             WHERE item_id = collection_items.id AND completed_at IS NOT NULL
           )
         RETURNING canonical_item_id`
      )
      .pluck()
      .all(usernameHash) as Array<string | null>;
    deleteUnreferencedExternalItemIdentities(db, usernameHash, deleted);
    return deleted.length;
  })();

export const markAllMoviesAsCompleted = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash = usernameHash,
  sourceItemIds?: readonly number[]
): number => {
  const rows = db
    .prepare(
      `SELECT ${collectionItemProjection()} FROM collection_items
       WHERE username_hash = ?
          AND list_type = ?
            ${sourceItemIds ? 'AND id IN (SELECT value FROM json_each(?))' : ''}
           AND ${movieContentCondition}
           AND NOT EXISTS (
             SELECT 1 FROM collection_items movie_tracker
             LEFT JOIN collection_item_tracker_state tracker_state ON tracker_state.item_id = movie_tracker.id
             WHERE movie_tracker.username_hash = ?
              AND (
                (movie_tracker.canonical_item_id IS NOT NULL AND movie_tracker.canonical_item_id = collection_items.canonical_item_id)
                OR (movie_tracker.external_provider = collection_items.external_provider AND movie_tracker.external_item_id = collection_items.external_item_id)
              )
              AND movie_tracker.list_type = ?
              AND (movie_tracker.content_type <> 'movie' OR tracker_state.completed_at IS NOT NULL)
           )`
    )
    .all(
      sourceOwnerHash,
      'library',
      ...(sourceItemIds ? [JSON.stringify(sourceItemIds)] : []),
      usernameHash,
      'tracking'
    ) as CollectionItemRow[];

  void debugLog(
    `markAllMoviesAsCompleted candidates: requester=${usernameHash}, sourceOwner=${sourceOwnerHash}, count=${rows.length}`
  );

  return completeTrackingCopies(db, usernameHash, rows);
};

export const markAllMoviesAsUncompleted = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash = usernameHash,
  sourceItemIds?: readonly number[]
): number => {
  const rows = findTrackingCopiesForSources(db, usernameHash, sourceOwnerHash, 'movie', sourceItemIds).filter(
    (row) => row.watched_at !== null
  );

  void debugLog(
    `markAllMoviesAsUncompleted candidates: requester=${usernameHash}, sourceOwner=${sourceOwnerHash}, count=${rows.length}`
  );

  const transaction = db.transaction(() => {
    for (const row of rows) {
      clearCompletedTrackingItem(db, usernameHash, row);
    }
  });
  transaction();
  return rows.length;
};
