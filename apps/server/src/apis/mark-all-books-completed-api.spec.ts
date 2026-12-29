import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';
import { getDatabase } from '../core/database/database';
import { getUserShareCode } from '../core/database/repositories/user-repository';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { insertLibraryShare } from '../../test/mocks/share-mock';
import { replaceCollectionItemSelections, upsertShare } from '../core/database/repositories/share-repository';
import type { CollectionItemRow } from '../core/database/repositories/collection/collection-model';

const insertUser = (usernameHash = 'user') => {
  getDatabase().prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run(usernameHash, 'token');
};

const insertBookItem = (bookId: string, tags: string[] = ['#book'], listType = 'books', usernameHash = 'user') => {
  const db = getDatabase();
  const result = db
    .prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash, content_type)
       VALUES (?, 'openlibrary', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'book')`
    )
    .run(
      usernameHash,
      bookId,
      `openlibrary:${bookId}`,
      listType,
      'Title',
      'title',
      '',
      '',
      '',
      `${usernameHash}-${listType}-${bookId}`
    );
  const itemId = Number(result.lastInsertRowid);
  if (listType === 'tracking') {
    db.prepare('INSERT INTO collection_item_tracker_state (item_id, completed_at) VALUES (?, CURRENT_TIMESTAMP)').run(
      itemId
    );
  }
  for (const tag of tags) {
    db.prepare('INSERT INTO collection_item_tags (item_id, tag) VALUES (?, ?)').run(itemId, tag);
  }
  return itemId;
};

describe('mark-all-books-completed-api', () => {
  it('rejects repeated owner codes instead of completing the caller’s books', async () => {
    insertUser();
    insertBookItem('OL1W');
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', query: { ownerShareCode: ['other', 'other'] } },
      response
    );
    const { register } = await import('./mark-all-books-completed-api');
    register(app);
    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(400);
    expect(getDatabase().prepare('SELECT list_type FROM collection_items').pluck().all()).toEqual(['books']);
  });

  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('copies uncompleted library books to tracking', async () => {
    insertUser();
    insertBookItem('9780132350884', ['#book']);

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-books-completed-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ changedCount: 1 });

    const db = getDatabase();
    const trackerItem = db
      .prepare(
        `SELECT list_type FROM collection_items
         WHERE username_hash = ? AND external_item_id = ? AND list_type = ?`
      )
      .get('user', '9780132350884', 'tracking') as { list_type: string } | undefined;
    expect(trackerItem?.list_type).toBe('tracking');
  });

  it('returns 0 when all books are already completed', async () => {
    insertUser();
    insertBookItem('9780132350884', ['#book'], 'books');
    insertBookItem('9780132350884', ['#book'], 'tracking');

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-books-completed-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ changedCount: 0 });
  });

  it('returns 0 for an empty collection', async () => {
    insertUser();

    const response = mockResponse();
    const request: any = { usernameHash: 'user' };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-books-completed-api');
    register(app);

    await handlerPromise();
    expect(response.send).toHaveBeenCalledWith({ changedCount: 0 });
  });

  it('rejects shared ownerShareCode without books read grant', async () => {
    insertUser('user');
    insertUser('owner');
    insertLibraryShare(getDatabase(), 'owner', 'user', { canRead: true });
    insertBookItem('9780134685991', ['#book'], 'books', 'user');
    insertBookItem('9780201633610', ['#book'], 'books', 'owner');

    const response = mockResponse();
    const request: any = { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } };
    const { app, handlerPromise } = buildApp(request, response);

    const { register } = await import('./mark-all-books-completed-api');
    register(app);

    await handlerPromise();
    expect(response.code).toHaveBeenCalledWith(403);
    expect(response.send).toHaveBeenCalledWith();

    const rows = getDatabase()
      .prepare('SELECT username_hash, external_item_id, list_type FROM collection_items WHERE list_type = ?')
      .all('tracking');
    expect(rows).toEqual([]);
  });

  it('completes only selected shared books before yielding after authorization', async () => {
    insertUser('user');
    insertUser('owner');
    const selectedItemId = insertBookItem('9780132350884', [], 'books', 'owner');
    insertBookItem('9780134685991', [], 'books', 'owner');
    upsertShare(getDatabase(), 'owner', 'user', []);
    const selectedItem = getDatabase()
      .prepare('SELECT * FROM collection_items WHERE id = ?')
      .get(selectedItemId) as CollectionItemRow;
    replaceCollectionItemSelections(getDatabase(), 'owner', selectedItem, [
      {
        sharedWithUsernameHash: 'user',
        permissions: { canRead: true, canCreate: false, canUpdate: false, canDelete: false },
      },
    ]);
    const response = mockResponse();
    const { app, handlerPromise } = buildApp(
      { usernameHash: 'user', query: { ownerShareCode: getUserShareCode('owner') } },
      response
    );
    const { register } = await import('./mark-all-books-completed-api');
    register(app);

    const pending = handlerPromise();
    const rows = getDatabase()
      .prepare("SELECT external_item_id FROM collection_items WHERE username_hash = 'user' AND list_type = 'tracking'")
      .all();
    await pending;
    expect(response.send).toHaveBeenCalledWith({ changedCount: 1 });
    expect(rows).toEqual([{ external_item_id: '9780132350884' }]);
  });
});
