import { describe, expect, it } from 'vitest';
import { insertShare, insertShareTestCollectionItem, insertShareTestUser } from '../../../test/mocks/share-mock';
import { getDatabase } from '../database/database';
import { findCollectionItemByExternalId } from '../database/repositories/collection';
import { getApiItemHash } from '../database/repositories/collection/collection-mapper';
import { replaceCollectionItemSelections } from '../database/repositories/share-repository';
import { getUserShareCode } from '../database/repositories/user-repository';
import { clearTrackingCompletion, resolveTrackingSourceTarget } from './tracking-source-util';

describe('tracking source', () => {
  it('requires read access to the exact source even when another book is shared', () => {
    const db = getDatabase();
    insertShareTestUser(db, 'owner');
    insertShareTestUser(db, 'reader');
    insertShare(db, 'owner', 'reader', []);
    const selection = {
      sharedWithUsernameHash: 'reader',
      permissions: { canRead: true, canCreate: false, canUpdate: false, canDelete: false },
    };
    const shareBook = (externalItemId: string) => {
      const book = findCollectionItemByExternalId(db, 'owner', 'openlibrary', externalItemId, 'books')!;
      replaceCollectionItemSelections(db, 'owner', book, [selection]);
    };
    insertShareTestCollectionItem(db, 'owner', 'OL1W', 'books', 'book');
    insertShareTestCollectionItem(db, 'owner', 'OL2W', 'books', 'book');
    shareBook('OL2W');
    const request = {
      usernameHash: 'reader',
      params: { externalIdentitySource: 'openlibrary', externalIdentityId: 'OL1W' },
      query: {
        hash: 'stale',
        sourceOwnerShareCode: getUserShareCode('owner'),
        sourceExternalProvider: 'openlibrary',
        sourceExternalItemId: 'OL1W',
      },
    };
    expect(resolveTrackingSourceTarget(db, request)).toBe(404);
    const trackerId = insertShareTestCollectionItem(db, 'reader', 'OL1W', 'books', 'book');
    db.prepare("UPDATE collection_items SET list_type = 'tracking' WHERE id = ?").run(trackerId);
    db.prepare(
      `INSERT INTO collection_item_tracker_state (item_id, completed_at, progress_current, progress_total)
       VALUES (?, CURRENT_TIMESTAMP, 42, 100)`
    ).run(trackerId);
    expect(resolveTrackingSourceTarget(db, request)).toBe(403);
    shareBook('OL1W');
    expect(resolveTrackingSourceTarget(db, request)).toBe(409);
    request.query.hash = getApiItemHash(
      findCollectionItemByExternalId(db, 'reader', 'openlibrary', 'OL1W', 'tracking')!
    );
    const tracker = resolveTrackingSourceTarget(db, request);
    if (typeof tracker === 'number') throw new Error(`Unexpected status: ${tracker}`);
    expect(tracker.id).toBe(trackerId);
    expect(clearTrackingCompletion(db, { ...tracker, content_type: 'series' })).toBe(400);
    expect(clearTrackingCompletion(db, tracker)).toBe(204);
    expect(findCollectionItemByExternalId(db, 'reader', 'openlibrary', 'OL1W', 'tracking')).toMatchObject({
      watched_at: null,
      progress_current: 42,
      progress_total: 100,
    });
  });
});
