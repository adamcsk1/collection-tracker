import { expect, it } from 'vitest';
import { insertShareTestCollectionItem, insertShareTestUser } from '../../../../../test/mocks/share-mock';
import { getDatabase } from '../../database';
import { getApiItemHash, toApiItem } from './collection-mapper';
import { findCollectionItemByExternalId } from './collection-read-repository';

it('binds tracker and revised alias hashes to row identity and revision', () => {
  const database = getDatabase();
  insertShareTestUser(database, 'viewer');
  insertShareTestCollectionItem(database, 'viewer', 'OL1W', 'books', 'book');
  const book = findCollectionItemByExternalId(database, 'viewer', 'openlibrary', 'OL1W', 'books')!;
  expect(getApiItemHash(book)).toBe(book.content_hash);
  expect(getApiItemHash({ ...book, tracking_revision: 1 })).not.toBe(book.content_hash);
  const tracker = { ...book, list_type: 'tracking' } as const;
  const hash = toApiItem(database, tracker).hash;
  expect(getApiItemHash(tracker)).toBe(hash);
  expect(getApiItemHash({ ...tracker, id: tracker.id + 1 })).not.toBe(hash);
  expect(getApiItemHash({ ...tracker, tracking_revision: tracker.tracking_revision + 1 })).not.toBe(hash);
  expect(getApiItemHash({ ...tracker, content_hash: 'edited' })).not.toBe(hash);
});

it('shows completion only to the viewer who tracked the shared work by alias', () => {
  const database = getDatabase();
  insertShareTestUser(database, 'owner');
  insertShareTestUser(database, 'viewer');
  insertShareTestCollectionItem(database, 'owner', 'OL1W', 'books', 'book');
  database
    .prepare(
      `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
     VALUES ('owner', 'openlibrary:OL1W', 'openlibrary', '9780306406157')`
    )
    .run();
  const trackerId = insertShareTestCollectionItem(database, 'viewer', '9780306406157', 'books', 'book');
  database.prepare("UPDATE collection_items SET list_type = 'tracking' WHERE id = ?").run(trackerId);
  database
    .prepare('INSERT INTO collection_item_tracker_state (item_id, completed_at) VALUES (?, CURRENT_TIMESTAMP)')
    .run(trackerId);
  const work = findCollectionItemByExternalId(database, 'owner', 'openlibrary', 'OL1W', 'books')!;

  expect(toApiItem(database, work, 'viewer')).toMatchObject({ watched: true, watchedAt: null });
  expect(toApiItem(database, work, 'owner')).toMatchObject({ watched: false, watchedAt: null });
});
