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

export const copyBookToCompletedByExternalId = (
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
  if (sourceRow?.content_type !== 'book') return null;
  return copyItemToTracking(db, usernameHash, sourceRow, true, deleteSource)?.item ?? null;
};

export const clearCompletedBookTrackingItem = (db: Database.Database, row: CollectionItemRow): boolean => {
  if (row.content_type !== 'book') return false;
  db.prepare('UPDATE collection_item_tracker_state SET completed_at = NULL WHERE item_id = ?').run(row.id);
  return true;
};

export const deleteCompletedBookByExternalId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string
): boolean => {
  const existingItem = findCollectionItemByExternalId(db, usernameHash, externalProvider, externalItemId, 'tracking');
  if (!existingItem) return false;
  return clearCompletedBookTrackingItem(db, existingItem);
};

export const markAllBooksAsCompleted = (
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
           AND content_type = 'book'
           AND NOT EXISTS (
             SELECT 1 FROM collection_items book_tracker
             INNER JOIN collection_item_tracker_state book_tracker_state
               ON book_tracker_state.item_id = book_tracker.id
              AND book_tracker_state.completed_at IS NOT NULL
             WHERE book_tracker.username_hash = ?
              AND (
                (book_tracker.canonical_item_id IS NOT NULL AND book_tracker.canonical_item_id = collection_items.canonical_item_id)
                OR (book_tracker.external_provider = collection_items.external_provider AND book_tracker.external_item_id = collection_items.external_item_id)
              )
              AND book_tracker.list_type = ?
           )`
    )
    .all(
      sourceOwnerHash,
      'books',
      ...(sourceItemIds ? [JSON.stringify(sourceItemIds)] : []),
      usernameHash,
      'tracking'
    ) as CollectionItemRow[];

  void debugLog(
    `markAllBooksAsCompleted candidates: requester=${usernameHash}, sourceOwner=${sourceOwnerHash}, count=${rows.length}`
  );

  return completeTrackingCopies(db, usernameHash, rows);
};

export const markAllBooksAsUncompleted = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash = usernameHash,
  sourceItemIds?: readonly number[]
): number => {
  const rows = findTrackingCopiesForSources(db, usernameHash, sourceOwnerHash, 'book', sourceItemIds).filter(
    (row) => row.watched_at !== null
  );

  void debugLog(
    `markAllBooksAsUncompleted candidates: requester=${usernameHash}, sourceOwner=${sourceOwnerHash}, count=${rows.length}`
  );

  const transaction = db.transaction(() => {
    for (const row of rows) {
      clearCompletedBookTrackingItem(db, row);
    }
  });
  transaction();
  return rows.length;
};
