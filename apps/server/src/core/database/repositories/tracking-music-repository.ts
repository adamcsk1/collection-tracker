import { CollectionItemApiModel, CollectionListTypeModel } from '@shared/models/api-model';
import Database from 'better-sqlite3';
import { debugLog } from '../../logger';
import { collectionItemProjection, CollectionItemRow } from './collection/collection-model';
import {
  findCollectionItemByExternalId,
  findCollectionItemByExternalIdOrCanonicalItemId,
  findTrackingCopiesForSources,
} from './collection/collection-read-repository';
import { completeTrackingCopies, copyItemToTracking } from './collection/collection-write-repository';

export const copyAlbumToCompletedByExternalId = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash: string,
  externalProvider: string,
  externalItemId: string,
  sourceListType: CollectionListTypeModel,
  deleteSource = false
): CollectionItemApiModel | null => {
  const sourceRow = findCollectionItemByExternalIdOrCanonicalItemId(
    db,
    sourceOwnerHash,
    externalProvider,
    externalItemId,
    sourceListType
  );
  if (sourceRow?.content_type !== 'album') return null;
  return copyItemToTracking(db, usernameHash, sourceRow, true, deleteSource)?.item ?? null;
};

export const copyAlbumToTrackingByExternalId = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash: string,
  externalProvider: string,
  externalItemId: string,
  sourceListType: CollectionListTypeModel,
  deleteSource = false
): CollectionItemApiModel | null => {
  const sourceRow = findCollectionItemByExternalIdOrCanonicalItemId(
    db,
    sourceOwnerHash,
    externalProvider,
    externalItemId,
    sourceListType
  );
  if (sourceRow?.content_type !== 'album') return null;
  return copyItemToTracking(db, usernameHash, sourceRow, false, deleteSource)?.item ?? null;
};

export const clearCompletedAlbumTrackingItem = (db: Database.Database, row: CollectionItemRow): boolean => {
  if (row.content_type !== 'album') return false;
  db.prepare('UPDATE collection_item_tracker_state SET completed_at = NULL WHERE item_id = ?').run(row.id);
  return true;
};

export const deleteCompletedAlbumByExternalId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string
): boolean => {
  const existingItem = findCollectionItemByExternalId(db, usernameHash, externalProvider, externalItemId, 'tracking');
  if (!existingItem) return false;
  return clearCompletedAlbumTrackingItem(db, existingItem);
};

export const markAllMusicAsCompleted = (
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
           AND content_type = 'album'
           AND NOT EXISTS (
             SELECT 1 FROM collection_items album_tracker
             INNER JOIN collection_item_tracker_state album_tracker_state
               ON album_tracker_state.item_id = album_tracker.id
              AND album_tracker_state.completed_at IS NOT NULL
             WHERE album_tracker.username_hash = ?
              AND (
                (album_tracker.canonical_item_id IS NOT NULL AND album_tracker.canonical_item_id = collection_items.canonical_item_id)
                OR (album_tracker.external_provider = collection_items.external_provider AND album_tracker.external_item_id = collection_items.external_item_id)
              )
              AND album_tracker.list_type = ?
           )`
    )
    .all(
      sourceOwnerHash,
      'music',
      ...(sourceItemIds ? [JSON.stringify(sourceItemIds)] : []),
      usernameHash,
      'tracking'
    ) as CollectionItemRow[];

  void debugLog(
    `markAllMusicAsCompleted candidates: requester=${usernameHash}, sourceOwner=${sourceOwnerHash}, count=${rows.length}`
  );

  return completeTrackingCopies(db, usernameHash, rows);
};

export const markAllMusicAsUncompleted = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash = usernameHash,
  sourceItemIds?: readonly number[]
): number => {
  const rows = findTrackingCopiesForSources(db, usernameHash, sourceOwnerHash, 'album', sourceItemIds).filter(
    (row) => row.watched_at !== null
  );

  void debugLog(
    `markAllMusicAsUncompleted candidates: requester=${usernameHash}, sourceOwner=${sourceOwnerHash}, count=${rows.length}`
  );

  const transaction = db.transaction(() => {
    for (const row of rows) {
      clearCompletedAlbumTrackingItem(db, row);
    }
  });
  transaction();
  return rows.length;
};
