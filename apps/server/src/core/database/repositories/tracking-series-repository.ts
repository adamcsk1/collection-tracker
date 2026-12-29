import { CollectionItemApiModel, CollectionListTypeModel } from '@shared/models/api-model';
import Database from 'better-sqlite3';
import { debugLog } from '../../logger';
import { toApiItem } from './collection/collection-mapper';
import { findCollectionItemByImdbId, findTrackingCopiesForSources } from './collection/collection-read-repository';
import { collectionItemProjection, CollectionItemRow } from './collection/collection-model';
import { copyItemToTracking } from './collection/collection-write-repository';
import { deleteUnreferencedExternalItemIdentities } from './external-item-identity-repository';

const seriesContentCondition = `collection_items.content_type = 'series'`;

export const copySeriesRowToTracking = (
  db: Database.Database,
  usernameHash: string,
  sourceRow: CollectionItemRow,
  deleteSource = false
): { item: CollectionItemApiModel; created: boolean } | null => {
  if (sourceRow.content_type !== 'series') return null;
  const copied = copyItemToTracking(db, usernameHash, sourceRow, false, deleteSource);
  return copied && { item: copied.item, created: copied.created };
};

export const copySeriesToTracking = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash: string,
  imdbId: string,
  sourceListType: CollectionListTypeModel,
  deleteSource = false
): CollectionItemApiModel | null => {
  const sourceRow = findCollectionItemByImdbId(db, sourceOwnerHash, imdbId, sourceListType);
  if (!sourceRow) return null;
  return copySeriesRowToTracking(db, usernameHash, sourceRow, deleteSource)?.item ?? null;
};

export const markAllSeriesAsCompleted = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash = usernameHash,
  sourceItemIds?: readonly number[]
): CollectionItemApiModel[] => {
  const rows = db
    .prepare(
      `SELECT ${collectionItemProjection()} FROM collection_items
       WHERE username_hash = ?
          AND list_type = ?
            ${sourceItemIds ? 'AND id IN (SELECT value FROM json_each(?))' : ''}
           AND ${seriesContentCondition}
          AND NOT EXISTS (
            SELECT 1 FROM collection_items series_tracker
            WHERE series_tracker.username_hash = ?
               AND (
                 (series_tracker.canonical_item_id IS NOT NULL AND series_tracker.canonical_item_id = collection_items.canonical_item_id)
                 OR (series_tracker.external_provider = collection_items.external_provider AND series_tracker.external_item_id = collection_items.external_item_id)
               )
               AND series_tracker.list_type = ?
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
    `markAllSeriesAsCompleted candidates: requester=${usernameHash}, sourceOwner=${sourceOwnerHash}, count=${rows.length}`
  );

  const transaction = db.transaction(() => {
    const insertedItems: CollectionItemApiModel[] = [];
    for (const row of rows) {
      const copied = copySeriesRowToTracking(db, usernameHash, row);
      if (copied?.created) insertedItems.push(copied.item);
    }
    return insertedItems;
  });
  return transaction();
};

export const findTrackingItemsForLibrarySeries = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash = usernameHash,
  sourceItemIds?: readonly number[]
) => {
  const rows = findTrackingCopiesForSources(db, usernameHash, sourceOwnerHash, 'series', sourceItemIds);
  return rows.map((row) => ({
    ...toApiItem(db, row, usernameHash),
    itemId: row.id,
    progressRevision: row.progress_revision,
  }));
};

export const findOwnTrackingItems = (db: Database.Database, usernameHash: string) => {
  const rows = db
    .prepare(
      `SELECT ${collectionItemProjection()} FROM collection_items
       WHERE username_hash = ?
         AND list_type = ?
         AND ${seriesContentCondition}`
    )
    .all(usernameHash, 'tracking') as CollectionItemRow[];

  return rows.map((row) => ({
    ...toApiItem(db, row, usernameHash),
    itemId: row.id,
    progressRevision: row.progress_revision,
  }));
};

export const deleteAllTrackingItems = (db: Database.Database, usernameHash: string, contentType?: 'series'): number =>
  db.transaction(() => {
    const deleted = db
      .prepare(
        `DELETE FROM collection_items
         WHERE username_hash = ? AND list_type = 'tracking' AND (? IS NULL OR content_type = ?)
         RETURNING canonical_item_id`
      )
      .pluck()
      .all(usernameHash, contentType ?? null, contentType ?? null) as Array<string | null>;
    deleteUnreferencedExternalItemIdentities(db, usernameHash, deleted);
    return deleted.length;
  })();
