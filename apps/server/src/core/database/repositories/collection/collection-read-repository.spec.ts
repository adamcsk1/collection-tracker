import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDatabase } from '../../database';
import {
  findAllCollectionItemsByUser,
  findCollectionItemByExternalIdOrCanonicalItemId,
  findMetadataRefreshBatch,
  findMetadataRefreshTargets,
  findTrackingCopiesForSources,
  hasConflictingCanonicalItems,
  searchCollectionItems,
} from './collection-read-repository';
import { replaceCollectionItemSelections, upsertShare } from '../share-repository';
import type { CollectionItemRow } from './collection-model';

const insertUser = (usernameHash: string): void => {
  getDatabase()
    .prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)')
    .run(usernameHash, `${usernameHash}-token`);
};

const insertItem = (
  usernameHash: string,
  externalItemId: string,
  title: string,
  listType: 'library' | 'books' | 'tracking' = 'library',
  contentType: 'movie' | 'series' | 'book' = 'movie'
): void => {
  getDatabase()
    .prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type,
         title, title_lower, year, contributors, description, image, content_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', '', '', ?)`
    )
    .run(
      usernameHash,
      contentType === 'book' ? 'openlibrary' : 'imdb',
      externalItemId,
      `${contentType}:${externalItemId}`,
      listType,
      contentType,
      title,
      title.toLowerCase(),
      `${usernameHash}-${externalItemId}-${listType}`
    );
};

const insertGrant = (
  ownerHash: string,
  viewerHash: string,
  listType: 'library' | 'books',
  contentType: 'movie' | 'series' | 'book',
  canRead = true
): void => {
  const db = getDatabase();
  db.prepare('INSERT OR IGNORE INTO user_shares (owner_username_hash, shared_with_username_hash) VALUES (?, ?)').run(
    ownerHash,
    viewerHash
  );
  db.prepare(
    `INSERT INTO user_share_grants
        (owner_username_hash, shared_with_username_hash, list_type, content_type, can_read)
       VALUES (?, ?, ?, ?, ?)`
  ).run(ownerHash, viewerHash, listType, contentType, canRead ? 1 : 0);
};

describe('collection-read-repository scoped reads', () => {
  process.env.COOKIE_SECRET = 'collection-read-repository-secret';

  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it('exports newest first across lists, breaking timestamp ties by row ID', () => {
    insertUser('viewer');
    insertItem('viewer', 'tt0000001', 'First');
    insertItem('viewer', 'OL1W', 'Second', 'books', 'book');
    insertItem('viewer', 'tt0000002', 'Third');
    const db = getDatabase();
    db.prepare("UPDATE collection_items SET created_at = '2026-01-01'").run();
    expect(findAllCollectionItemsByUser(db, 'viewer').map((item) => item.title)).toEqual(['Third', 'Second', 'First']);
  });

  it('keeps the physical row identity and revision in refresh batches', () => {
    insertUser('viewer');
    insertItem('viewer', 'OL1W', 'Work', 'books', 'book');
    insertItem('viewer', 'OL1W', 'Work', 'tracking', 'book');
    const database = getDatabase();
    const targets = findMetadataRefreshTargets(database, 'viewer');
    const [tracker, book] = findMetadataRefreshBatch(database, targets);
    expect(tracker.id).not.toBe(book.id);
    database
      .prepare('INSERT INTO collection_item_tracker_state (item_id, progress_current) VALUES (?, 1)')
      .run(tracker.id);
    expect(findMetadataRefreshBatch(database, targets)).toEqual([book]);
    expect(findMetadataRefreshBatch(database, findMetadataRefreshTargets(database, 'viewer'))).toEqual([
      {
        ...tracker,
        progress_current: 1,
        tracking_revision: tracker.tracking_revision + 1,
        progress_revision: tracker.progress_revision + 1,
      },
      book,
    ]);
  });

  it('uses supplied aliases only when the exact identity is missing in the requested list', () => {
    insertUser('viewer');
    insertItem('viewer', 'first', 'First');
    insertItem('viewer', 'second', 'Second');
    insertItem('viewer', 'second', 'Second', 'tracking');
    const database = getDatabase();
    database
      .prepare(
        `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id) VALUES (?, ?, ?, ?)`
      )
      .run('viewer', 'movie:second', 'omdb', 'alias');
    const find = (list: 'library' | 'tracking') =>
      findCollectionItemByExternalIdOrCanonicalItemId(database, 'viewer', 'imdb', 'first', list, [
        { source: 'imdb', id: 'tt1234567' },
        { source: 'omdb', id: 'alias' },
      ]);
    expect(find('library')?.external_item_id).toBe('first');
    expect(find('tracking')?.external_item_id).toBe('second');
  });

  it('looks up each duplicate candidate by canonical ID instead of rescanning aliases for every item', () => {
    const database = getDatabase();
    const prepare = vi.spyOn(database, 'prepare');
    findCollectionItemByExternalIdOrCanonicalItemId(database, 'viewer', 'omdb', 'missing', 'library', [
      { source: 'imdb', id: 'tt1234567' },
    ]);
    const query = prepare.mock.calls.at(-1)?.[0];
    prepare.mockRestore();
    const plan = database.prepare(`EXPLAIN QUERY PLAN ${query}`).all('["imdb:tt1234567"]', 'viewer', 'library');
    expect(plan).toContainEqual(
      expect.objectContaining({ detail: expect.stringMatching(/SEARCH collection_items .*canonical_item_id=\?/) })
    );
  });

  it('counts distinct saved identities across lists, not inferred IDs or other accounts', () => {
    insertUser('viewer');
    insertUser('owner');
    insertItem('viewer', 'first', 'First');
    insertItem('viewer', 'first', 'First', 'tracking');
    insertItem('owner', 'other', 'Other');
    const candidates = ['movie:first', 'movie:other', 'movie:inferred'];
    expect(hasConflictingCanonicalItems(getDatabase(), 'viewer', candidates)).toBe(false);
    insertItem('viewer', 'other', 'Other', 'tracking');
    expect(hasConflictingCanonicalItems(getDatabase(), 'viewer', candidates)).toBe(true);
  });

  it('counts an exact and alias match once and skips a work matching two tracked editions', () => {
    insertUser('viewer');
    insertUser('owner');
    insertGrant('owner', 'viewer', 'books', 'book');
    insertItem('owner', 'OL1W', 'Work', 'books', 'book');
    insertItem('viewer', 'OL1W', 'Work', 'tracking', 'book');
    insertItem('viewer', '9780306406157', 'Edition', 'tracking', 'book');
    const db = getDatabase();
    const addIdentity = db.prepare(`INSERT INTO external_item_identities
      (username_hash, canonical_item_id, external_provider, external_item_id) VALUES (?, ?, ?, ?)`);
    addIdentity.run('owner', 'book:OL1W', 'openlibrary', 'OL1W');
    addIdentity.run('viewer', 'book:OL1W', 'openlibrary', 'OL1W');
    db.prepare(
      `INSERT INTO collection_item_tracker_state (item_id, completed_at)
       SELECT id, CURRENT_TIMESTAMP FROM collection_items WHERE list_type = 'tracking'`
    ).run();
    const completed = () => searchCollectionItems(db, 'viewer', { filters: { watched: true }, limit: 10 }).items;
    expect(findTrackingCopiesForSources(db, 'viewer', 'owner', 'book')).toMatchObject([{ external_item_id: 'OL1W' }]);
    expect(completed()).toMatchObject([{ externalItemId: 'OL1W', watched: true }]);
    addIdentity.run('viewer', 'book:9780306406157', 'isbn', '9780306406157');
    addIdentity.run('owner', 'book:OL1W', 'isbn', '9780306406157');
    expect(findTrackingCopiesForSources(db, 'viewer', 'owner', 'book')).toEqual([]);
    expect(completed()).toEqual([]);
    expect(searchCollectionItems(db, 'viewer', { limit: 10 }).items).toMatchObject([{ watched: false }]);

    db.prepare(
      "UPDATE collection_items SET list_type = 'wishlist' WHERE username_hash = 'viewer' AND external_item_id = 'OL1W'"
    ).run();
    expect(completed()).toMatchObject([{ externalItemId: 'OL1W', watched: true }]);
    expect(findTrackingCopiesForSources(db, 'viewer', 'owner', 'book')).toEqual([]);

    insertItem('owner', 'OL2W', 'Another work', 'books', 'book');
    insertItem('viewer', 'OL2W', 'Another work', 'tracking', 'book');
    expect(findTrackingCopiesForSources(db, 'viewer', 'owner', 'book')).toMatchObject([{ external_item_id: 'OL2W' }]);
  });

  it('applies own/shared filters, exact content grants, and folded books', () => {
    insertUser('viewer');
    insertUser('owner');
    insertItem('viewer', 'own-movie', 'Own Movie');
    insertItem('viewer', 'own-book', 'Own Book', 'books', 'book');
    insertItem('owner', 'shared-movie', 'Shared Movie');
    insertItem('owner', 'private-series', 'Private Series', 'library', 'series');
    insertItem('owner', 'shared-book', 'Shared Book', 'books', 'book');
    insertGrant('owner', 'viewer', 'library', 'movie');
    insertGrant('owner', 'viewer', 'library', 'series', false);
    insertGrant('owner', 'viewer', 'books', 'book');

    const allItems = searchCollectionItems(getDatabase(), 'viewer', { limit: 20 });
    const ownItems = searchCollectionItems(getDatabase(), 'viewer', {
      filters: { shared: 'mine' },
      limit: 20,
    });
    const sharedBooks = searchCollectionItems(getDatabase(), 'viewer', {
      filters: { shared: 'shared', type: 'book' },
      limit: 20,
    });

    expect(allItems.page).toEqual({ limit: 20, hasMore: false, nextCursor: null });
    expect(allItems.items.map(({ title }) => title)).toEqual(
      expect.arrayContaining(['Own Movie', 'Own Book', 'Shared Movie', 'Shared Book'])
    );
    expect(allItems.items.map(({ title }) => title)).not.toContain('Private Series');
    expect(ownItems.page.hasMore).toBe(false);
    expect(ownItems.items.map(({ title }) => title)).toEqual(expect.arrayContaining(['Own Movie', 'Own Book']));
    expect(sharedBooks.page.hasMore).toBe(false);
    expect(sharedBooks.items[0]).toEqual(expect.objectContaining({ title: 'Shared Book', listType: 'books' }));
  });

  it('returns only physical rows selected by a selected grant', () => {
    const db = getDatabase();
    insertUser('viewer');
    insertUser('owner');
    insertItem('owner', 'selected', 'Selected');
    insertItem('owner', 'hidden', 'Hidden');
    upsertShare(db, 'owner', 'viewer', []);
    const selectedItem = db
      .prepare("SELECT * FROM collection_items WHERE external_item_id = 'selected'")
      .get() as CollectionItemRow;
    replaceCollectionItemSelections(db, 'owner', selectedItem, [
      {
        sharedWithUsernameHash: 'viewer',
        permissions: { canRead: true, canCreate: false, canUpdate: true, canDelete: true },
      },
    ]);

    const result = searchCollectionItems(db, 'viewer', { filters: { shared: 'shared' }, limit: 20 });

    expect(result.items.map((item) => item.externalItemId)).toEqual(['selected']);
  });

  it.each([
    ['createdAt', 'asc'],
    ['createdAt', 'desc'],
    ['alphabet', 'asc'],
    ['alphabet', 'desc'],
  ] as const)('keyset paginates duplicate %s values in %s order', (orderBy, orderDirection) => {
    insertUser('viewer');
    insertItem('viewer', 'one', 'Same');
    insertItem('viewer', 'two', 'Same');
    insertItem('viewer', 'three', 'Same');

    const filters = { orderBy, orderDirection };
    const firstPage = searchCollectionItems(getDatabase(), 'viewer', { filters, limit: 2 });
    const secondPage = searchCollectionItems(getDatabase(), 'viewer', {
      filters,
      cursor: firstPage.page.nextCursor ?? undefined,
      limit: 2,
    });

    expect(firstPage.page).toEqual({ limit: 2, hasMore: true, nextCursor: expect.any(String) });
    expect(secondPage.page).toEqual({ limit: 2, hasMore: false, nextCursor: null });
    expect([...firstPage.items, ...secondPage.items].map((item) => item.externalItemId)).toHaveLength(3);
    expect(new Set([...firstPage.items, ...secondPage.items].map((item) => item.externalItemId)).size).toBe(3);
  });

  it.each(['🎬', '界', 'İ'])('paginates duplicate maximum-length %s titles', (character) => {
    insertUser('viewer');
    const title = character.repeat(1024);
    insertItem('viewer', 'one', title);
    insertItem('viewer', 'two', title);
    const filters = { orderBy: 'alphabet', orderDirection: 'desc' } as const;
    const first = searchCollectionItems(getDatabase(), 'viewer', { filters, limit: 1 });
    const cursor = first.page.nextCursor!;
    expect(cursor.length).toBeGreaterThan(4096);
    const second = searchCollectionItems(getDatabase(), 'viewer', { filters, cursor, limit: 1 });
    expect([...first.items, ...second.items].map((item) => item.externalItemId)).toEqual(['two', 'one']);
    expect(second.page.hasMore).toBe(false);
  });

  it('does not shift a created-desc page when a newer item is inserted', () => {
    insertUser('viewer');
    insertItem('viewer', 'one', 'One');
    insertItem('viewer', 'two', 'Two');
    insertItem('viewer', 'three', 'Three');
    const filters = { orderBy: 'createdAt' as const, orderDirection: 'desc' as const };
    const firstPage = searchCollectionItems(getDatabase(), 'viewer', { filters, limit: 2 });

    insertItem('viewer', 'new', 'New');
    const secondPage = searchCollectionItems(getDatabase(), 'viewer', {
      filters,
      cursor: firstPage.page.nextCursor ?? undefined,
      limit: 2,
    });

    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.items[0].externalItemId).not.toBe('new');
  });

  it.each([
    ['createdAt', 'asc'],
    ['createdAt', 'desc'],
    ['alphabet', 'asc'],
    ['alphabet', 'desc'],
  ] as const)(
    'does not repeat the cursor item when its %s sort value changes in %s order',
    (orderBy, orderDirection) => {
      const db = getDatabase();
      insertUser('viewer');
      insertItem('viewer', 'alpha', 'Alpha');
      insertItem('viewer', 'bravo', 'Bravo');
      insertItem('viewer', 'charlie', 'Charlie');
      insertItem('viewer', 'delta', 'Delta');
      const updateCreatedAt = db.prepare('UPDATE collection_items SET created_at = ? WHERE external_item_id = ?');
      updateCreatedAt.run('2026-01-01 00:00:01', 'alpha');
      updateCreatedAt.run('2026-01-01 00:00:02', 'bravo');
      updateCreatedAt.run('2026-01-01 00:00:03', 'charlie');
      updateCreatedAt.run('2026-01-01 00:00:04', 'delta');
      const filters = { orderBy, orderDirection };
      const firstPage = searchCollectionItems(db, 'viewer', { filters, limit: 2 });
      const cursorItem = firstPage.items.at(-1);
      expect(cursorItem).toBeDefined();

      if (orderBy === 'alphabet') {
        const updatedTitle = orderDirection === 'asc' ? 'Zulu' : 'Able';
        db.prepare('UPDATE collection_items SET title = ?, title_lower = ? WHERE external_item_id = ?').run(
          updatedTitle,
          updatedTitle.toLowerCase(),
          cursorItem?.externalItemId
        );
      } else {
        const updatedCreatedAt = orderDirection === 'asc' ? '2026-01-01 00:00:05' : '2026-01-01 00:00:00';
        updateCreatedAt.run(updatedCreatedAt, cursorItem?.externalItemId);
      }

      const secondPage = searchCollectionItems(db, 'viewer', {
        filters,
        cursor: firstPage.page.nextCursor ?? undefined,
        limit: 10,
      });
      const returnedIds = [...firstPage.items, ...secondPage.items].map((item) => item.externalItemId);

      expect(returnedIds).toHaveLength(4);
      expect(new Set(returnedIds)).toEqual(new Set(['alpha', 'bravo', 'charlie', 'delta']));
    }
  );

  it('paginates readable shares without expanding SQLite expression depth', () => {
    const db = getDatabase();
    insertUser('viewer');
    const insertUserStatement = db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)');
    const insertShareStatement = db.prepare(
      `INSERT INTO user_shares (owner_username_hash, shared_with_username_hash) VALUES (?, 'viewer')`
    );
    const insertGrantStatement = db.prepare(
      `INSERT INTO user_share_grants
        (owner_username_hash, shared_with_username_hash, list_type, content_type, can_read)
       VALUES (?, 'viewer', 'library', 'movie', 1)`
    );
    const insertItemStatement = db.prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type,
         title, title_lower, year, contributors, description, image, content_hash, created_at)
       VALUES (?, 'imdb', ?, ?, 'library', 'movie', ?, ?, '', '', '', '', ?, ?)`
    );
    const insertShares = db.transaction(() => {
      for (let shareIndex = 0; shareIndex < 1100; shareIndex += 1) {
        const ownerHash = `owner-${shareIndex}`;
        const externalItemId = `shared-${shareIndex}`;
        const title = `Shared ${shareIndex.toString().padStart(4, '0')}`;
        insertUserStatement.run(ownerHash, `${ownerHash}-token`);
        insertShareStatement.run(ownerHash);
        insertGrantStatement.run(ownerHash);
        insertItemStatement.run(
          ownerHash,
          externalItemId,
          `movie:${externalItemId}`,
          title,
          title.toLowerCase(),
          `${externalItemId}-hash`,
          `2026-01-01 00:${String(Math.floor(shareIndex / 60)).padStart(2, '0')}:${String(shareIndex % 60).padStart(2, '0')}`
        );
      }
    });
    insertShares();

    const result = searchCollectionItems(db, 'viewer', {
      filters: { shared: 'shared', orderBy: 'alphabet', orderDirection: 'asc' },
      limit: 25,
    });

    expect(result.page).toEqual({ limit: 25, hasMore: true, nextCursor: expect.any(String) });
    expect(result.items).toHaveLength(25);
    expect(result.items[0]).toEqual(expect.objectContaining({ title: 'Shared 0000' }));
    expect(result.items[24]).toEqual(expect.objectContaining({ title: 'Shared 0024' }));
  });

  it('matches and ranks aliases across large identity and owner batches', () => {
    const db = getDatabase();
    insertUser('viewer');
    const insertUserStatement = db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)');
    const insertShareStatement = db.prepare(
      `INSERT INTO user_shares (owner_username_hash, shared_with_username_hash) VALUES (?, 'viewer')`
    );
    const insertItemStatement = db.prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type,
         title, title_lower, year, contributors, description, image, content_hash)
       VALUES (?, 'imdb', ?, ?, 'library', 'movie', ?, ?, '', '', '', '', ?)`
    );
    const insertGrantStatement = db.prepare(
      `INSERT INTO user_share_grants
        (owner_username_hash, shared_with_username_hash, list_type, content_type, can_read)
       VALUES (?, 'viewer', 'library', 'movie', 1)`
    );
    const insertAliasStatement = db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, 'omdb', ?, 'alias')`
    );
    db.transaction(() => {
      for (let ownerIndex = 0; ownerIndex < 401; ownerIndex += 1) {
        const ownerHash = `owner-${ownerIndex}`;
        const externalItemId = `primary-${ownerIndex}`;
        const canonicalItemId = `movie:${externalItemId}`;
        const title = `Owner ${ownerIndex}`;
        insertUserStatement.run(ownerHash, `${ownerHash}-token`);
        insertItemStatement.run(
          ownerHash,
          externalItemId,
          canonicalItemId,
          title,
          title.toLowerCase(),
          `${externalItemId}-hash`
        );
        insertShareStatement.run(ownerHash);
        insertGrantStatement.run(ownerHash);
        insertAliasStatement.run(ownerHash, canonicalItemId, `alias-${ownerIndex}`);
      }
    })();
    const matchedIdentities = Array.from({ length: 401 }, (_, index) => ({
      source: 'omdb' as const,
      id: `alias-${400 - index}`,
    }));

    const result = searchCollectionItems(db, 'viewer', {
      filters: { shared: 'shared' },
      matchedIdentities,
      limit: 20,
    });

    expect(result.page).toEqual({ limit: 20, hasMore: true, nextCursor: expect.any(String) });
    expect(result.items.slice(0, 2).map(({ title }) => title)).toEqual(['Owner 400', 'Owner 399']);
  });
});
