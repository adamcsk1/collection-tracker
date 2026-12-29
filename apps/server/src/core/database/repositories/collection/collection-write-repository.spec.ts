import { CollectionItemChangeApiModel } from '@shared/models/api-model';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDatabase } from '../../database';
import { resolveCanonicalItemId } from '../external-item-identity-repository';
import { replaceCollectionItemSelections, upsertShare } from '../share-repository';
import { findCollectionItemByExternalId, searchCollectionItems } from './collection-read-repository';
import { getApiItemHash } from './collection-mapper';
import { findCollectionItemSuggestions } from './collection-suggestions-repository';
import {
  applyMetadataRefresh,
  copyItemToTracking,
  insertCollectionItem,
  updateCollectionItemByExternalId,
} from './collection-write-repository';

const item: CollectionItemChangeApiModel = {
  image: 'image.jpg',
  title: 'Original title',
  genre: ['Drama'],
  IMDbId: 'tt1234567',
  externalProvider: 'omdb',
  externalItemId: 'provider-123',
  externalIds: [],
  tags: ['favorite'],
  year: '2024',
  rate: '8.1',
  rottenTomatoesRate: '91%',
  metacriticRate: '74',
  userRate: 9,
  actors: 'First Contributor',
  plot: 'Original description',
  contentType: 'movie',
  favorite: true,
};

describe('collection-write-repository', () => {
  beforeEach(() => {
    getDatabase().prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('user', 'token');
  });

  it.each(['library', 'tracking'] as const)('invalidates %s edits when another list adds an alias', (listType) => {
    const db = getDatabase();
    const original = insertCollectionItem(db, 'user', 'original', item, listType);
    const alias = { source: 'omdb', id: 'alternate' } as const;
    insertCollectionItem(db, 'user', 'new', { ...item, externalIds: [alias] }, 'up-next');
    const readHash = () =>
      getApiItemHash(findCollectionItemByExternalId(db, 'user', 'omdb', item.externalItemId, listType)!);
    const revised = readHash();
    expect(revised).not.toBe(original.hash);
    insertCollectionItem(db, 'user', 'same', { ...item, externalIds: [alias] }, 'wishlist');
    expect(readHash()).toBe(revised);
  });

  it.each([
    ['book', 'openlibrary', 'OL1W', 'isbn', '9780306406157', 'books'],
    [
      'album',
      'musicbrainz',
      'release-group:bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      'musicbrainz',
      'f509c5ff-ad54-4dde-b61e-24f750965835',
      'music',
    ],
  ] as const)(
    'round-trips %s discovery metadata and preserves legacy aliases on update',
    (contentType, externalProvider, externalItemId, source, alias, listType) => {
      const db = getDatabase();
      const discoveryItem: CollectionItemChangeApiModel = {
        ...item,
        IMDbId: undefined,
        contentType,
        externalProvider,
        externalItemId,
        externalIds: [{ source, id: alias }],
        image: '',
      };
      const created = insertCollectionItem(db, 'user', 'discovery-hash', discoveryItem, listType);
      expect(created.externalItemId).toBe(externalItemId);
      expect(created.externalIds).toContainEqual({ source, id: alias });
      expect(resolveCanonicalItemId(db, 'user', source, alias)).toBe(`${externalProvider}:${externalItemId}`);
      const updated = updateCollectionItemByExternalId(
        db,
        'user',
        externalProvider,
        externalItemId,
        'new-hash',
        { ...discoveryItem, plot: 'Refreshed' },
        listType
      );
      expect(updated).toMatchObject({ externalItemId, plot: 'Refreshed' });
      expect(updated?.externalIds).toContainEqual({ source, id: alias });
    }
  );

  it('refuses to move a legacy item beyond the restore limits without deleting the source', () => {
    const database = getDatabase();
    insertCollectionItem(
      database,
      'user',
      'original',
      { ...item, title: 'x'.repeat(1025), favorite: false },
      'up-next'
    );
    const source = findCollectionItemByExternalId(database, 'user', 'omdb', item.externalItemId, 'up-next')!;
    expect(copyItemToTracking(database, 'user', source, false, true)).toBeNull();
    expect(database.prepare('SELECT list_type FROM collection_items').pluck().all()).toEqual(['up-next']);
  });

  it('does not copy an unrestorable legacy alias into another account', () => {
    const database = getDatabase();
    database.prepare("INSERT INTO users (username_hash, user_token_hash) VALUES ('owner', 'other')").run();
    insertCollectionItem(database, 'owner', 'original', {
      ...item,
      externalIds: [{ source: 'omdb', id: 'legacy//alias' }],
    });
    const source = findCollectionItemByExternalId(database, 'owner', 'omdb', item.externalItemId)!;
    expect(copyItemToTracking(database, 'user', source, true)).toBeNull();
    expect(database.prepare('SELECT username_hash FROM collection_items').pluck().all()).toEqual(['owner']);
    expect(database.prepare("SELECT * FROM external_item_identities WHERE username_hash = 'user'").all()).toEqual([]);
  });

  it('rejects a stale refresh and preserves metadata outside the refreshed fields', () => {
    const database = getDatabase();
    insertCollectionItem(database, 'user', 'original', item);
    const read = () => findCollectionItemByExternalId(database, 'user', item.externalProvider, item.externalItemId)!;
    const original = read();
    const ratings = { rate: '9.0', rottenTomatoesRate: '', metacriticRate: '85' };
    expect(applyMetadataRefresh(database, 'user', original, { ...ratings, rate: 'x'.repeat(65) })).toBe(false);
    expect(applyMetadataRefresh(database, 'user', original, { image: 'x'.repeat(8193) })).toBe(false);
    expect(read()).toEqual(original);
    expect(applyMetadataRefresh(database, 'user', original, { image: 'new.jpg' })).toBe(true);
    const afterImage = read();
    expect(afterImage).toMatchObject({
      image: 'new.jpg',
      rate: item.rate,
      canonical_item_id: original.canonical_item_id,
    });
    expect(afterImage.content_hash).not.toBe(original.content_hash);
    expect(applyMetadataRefresh(database, 'user', original, ratings)).toBe(false);
    expect(applyMetadataRefresh(database, 'user', afterImage, ratings)).toBe(true);
    const afterRatings = read();
    expect(afterRatings).toMatchObject({ image: 'new.jpg', rate: '9.0' });
    expect(afterRatings.content_hash).not.toBe(afterImage.content_hash);
  });

  it('rechecks the selected item, not just the remaining update grant', () => {
    const database = getDatabase();
    database.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('viewer', 'viewer-token');
    insertCollectionItem(database, 'user', 'original', item);
    insertCollectionItem(database, 'user', 'other', { ...item, IMDbId: undefined, externalItemId: 'other' });
    const original = findCollectionItemByExternalId(database, 'user', 'omdb', item.externalItemId)!;
    const other = findCollectionItemByExternalId(database, 'user', 'omdb', 'other')!;
    upsertShare(database, 'user', 'viewer', []);
    const selection = [
      {
        sharedWithUsernameHash: 'viewer',
        permissions: { canRead: true, canCreate: false, canUpdate: true, canDelete: false },
      },
    ];
    replaceCollectionItemSelections(database, 'user', original, selection);
    replaceCollectionItemSelections(database, 'user', other, selection);
    replaceCollectionItemSelections(database, 'user', original, []);

    expect(applyMetadataRefresh(database, 'viewer', original, { image: 'new.jpg' })).toBe(false);
    expect(applyMetadataRefresh(database, 'viewer', other, { image: 'new.jpg' })).toBe(true);
  });

  it('returns the saved revision even when completing an existing tracker without editing its metadata', () => {
    const database = getDatabase();
    insertCollectionItem(database, 'user', 'original', item);
    const tracker = insertCollectionItem(database, 'user', 'tracker', item, 'tracking', { watchedAt: null });
    const source = findCollectionItemByExternalId(database, 'user', item.externalProvider, item.externalItemId)!;
    const completed = copyItemToTracking(database, 'user', source, true)!;
    expect(completed.item.hash).not.toBe(tracker.hash);
    expect(completed.item.watchedAt).toBeTruthy();
    expect(copyItemToTracking(database, 'user', source, true)).toEqual({ ...completed, changed: false });
  });

  it('rejects shared aliases that would merge two recipient items outside tracking', () => {
    const db = getDatabase();
    db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('owner', 'owner-token');
    const first = { ...item, IMDbId: undefined, externalItemId: 'tt1000001' };
    const second = { ...first, externalItemId: 'tt1000002' };
    insertCollectionItem(db, 'user', 'first', first);
    insertCollectionItem(db, 'user', 'second', second, 'wishlist');
    insertCollectionItem(
      db,
      'owner',
      'shared',
      {
        ...first,
        externalIds: [{ source: 'omdb', id: second.externalItemId }],
      },
      'up-next'
    );
    const source = findCollectionItemByExternalId(db, 'owner', 'omdb', first.externalItemId, 'up-next')!;
    expect(copyItemToTracking(db, 'user', source, true)).toBeNull();
    expect(resolveCanonicalItemId(db, 'user', 'omdb', second.externalItemId)).toBe('imdb:tt1000002');
    expect(db.prepare('SELECT COUNT(*) FROM collection_items').pluck().get()).toBe(3);
  });

  it('does not pick an arbitrary tracker when a shared work aliases two saved editions', () => {
    const db = getDatabase();
    db.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('owner', 'owner-token');
    const book = { ...item, contentType: 'book', externalProvider: 'openlibrary', IMDbId: undefined } as const;
    const editions = ['9780306406157', '9780140328721'];
    for (const edition of editions) {
      insertCollectionItem(db, 'user', edition, { ...book, externalItemId: edition }, 'tracking', { watchedAt: null });
    }
    insertCollectionItem(
      db,
      'owner',
      'work',
      {
        ...book,
        externalItemId: 'OL123W',
        externalIds: editions.map((id) => ({ source: 'isbn', id })),
      },
      'books'
    );
    const source = findCollectionItemByExternalId(db, 'owner', 'openlibrary', 'OL123W', 'books')!;
    expect(copyItemToTracking(db, 'user', source, true)).toBeNull();
    expect(db.prepare('SELECT completed_at FROM collection_item_tracker_state').pluck().all()).toEqual([null, null]);
  });

  it('persists normalized item data and hydrates the flat API model', () => {
    const db = getDatabase();

    const insertedItem = insertCollectionItem(db, 'user', 'hash-1', item, 'tracking');

    expect(insertedItem).toEqual(
      expect.objectContaining({
        IMDbId: 'tt1234567',
        rate: '8.1',
        rottenTomatoesRate: '91%',
        metacriticRate: '74',
        actors: 'First Contributor',
        plot: 'Original description',
        watchedAt: expect.any(String),
      })
    );
    expect(
      db.prepare('SELECT contributors, description FROM collection_items WHERE username_hash = ?').get('user')
    ).toEqual({ contributors: 'First Contributor', description: 'Original description' });
    expect(
      db
        .prepare(
          'SELECT source, value FROM collection_item_external_ratings WHERE item_id = (SELECT id FROM collection_items WHERE username_hash = ?) ORDER BY source'
        )
        .all('user')
    ).toEqual([
      { source: 'imdb', value: '8.1' },
      { source: 'metacritic', value: '74' },
      { source: 'rotten-tomatoes', value: '91%' },
    ]);

    expect(
      searchCollectionItems(db, 'user', {
        limit: 10,
        filters: { listType: 'tracking', search: '91%' },
      }).items
    ).toHaveLength(1);
    expect(
      searchCollectionItems(db, 'user', {
        limit: 10,
        filters: { listType: 'tracking', search: 'tt1234567' },
      }).items
    ).toHaveLength(1);
    expect(findCollectionItemSuggestions(db, 'user', 'Contributor', 10, 'tracking')).toEqual([
      { label: 'Original title', value: 'tt1234567', kind: 'title' },
    ]);
  });

  it.each(['movie', 'book', 'album'] as const)(
    'preserves explicit unfinished status for a tracking %s',
    (contentType) => {
      const created = insertCollectionItem(
        getDatabase(),
        'user',
        'hash',
        { ...item, contentType, progressCurrent: 10, progressTotal: 10 },
        'tracking',
        { watchedAt: null }
      );
      expect(created).toMatchObject({ watchedAt: null, progressCurrent: 10, progressTotal: 10 });
    }
  );

  it.each([
    ['book', 'openlibrary', 'OL1W', 10, null],
    ['album', 'musicbrainz', 'f509c5ff-ad54-4dde-b61e-24f750965835', 6, '2026-01-02'],
  ] as const)(
    'preserves manual completion when editing %s metadata with unchanged progress',
    (contentType, externalProvider, externalItemId, progressCurrent, watchedAt) => {
      const db = getDatabase();
      const tracked = { ...item, IMDbId: undefined, contentType, externalProvider, externalItemId, favorite: false };
      insertCollectionItem(db, 'user', 'original', { ...tracked, progressCurrent, progressTotal: 10 }, 'tracking', {
        watchedAt,
      });
      const edited = updateCollectionItemByExternalId(
        db,
        'user',
        externalProvider,
        externalItemId,
        'edited',
        { ...tracked, title: 'Edited title', progressCurrent, progressTotal: 10 },
        'tracking'
      );
      expect(edited).toMatchObject({ title: 'Edited title', progressCurrent, progressTotal: 10, watchedAt });
    }
  );

  it('stores, preserves for older clients, updates and clears planned years', () => {
    const database = getDatabase();
    expect(insertCollectionItem(database, 'user', 'hash', { ...item, plannedYear: 2026 }).plannedYear).toBe(2026);
    expect(
      updateCollectionItemByExternalId(database, 'user', item.externalProvider, item.externalItemId, 'hash2', item)
        ?.plannedYear
    ).toBe(2026);
    expect(
      updateCollectionItemByExternalId(database, 'user', item.externalProvider, item.externalItemId, 'hash3', {
        ...item,
        plannedYear: 2027,
      })?.plannedYear
    ).toBe(2027);
    expect(
      updateCollectionItemByExternalId(database, 'user', item.externalProvider, item.externalItemId, 'hash4', {
        ...item,
        plannedYear: null,
      })?.plannedYear
    ).toBeUndefined();
  });

  it('atomically replaces normalized fields and relations', () => {
    const db = getDatabase();
    insertCollectionItem(db, 'user', 'hash-1', item);

    const updatedItem = {
      ...item,
      IMDbId: 'tt7654321',
      rate: '',
      rottenTomatoesRate: '95%',
      metacriticRate: '',
      actors: 'Updated Contributor',
      plot: 'Updated description',
      genre: ['Comedy'],
      tags: ['updated'],
    };
    const result = updateCollectionItemByExternalId(db, 'user', 'omdb', 'provider-123', 'hash-2', updatedItem);

    expect(result).toEqual(
      expect.objectContaining({
        IMDbId: 'tt7654321',
        canonicalItemId: 'imdb:tt7654321',
        rate: '',
        rottenTomatoesRate: '95%',
        metacriticRate: '',
        actors: 'Updated Contributor',
        plot: 'Updated description',
        genre: ['Comedy'],
        tags: ['updated'],
      })
    );
    expect(db.prepare('SELECT source, value FROM collection_item_external_ratings').all()).toEqual([
      { source: 'rotten-tomatoes', value: '95%' },
    ]);
  });

  it('drops a removed canonical alias only when no other list still uses it', () => {
    const db = getDatabase();
    insertCollectionItem(db, 'user', 'original', item);
    const withoutAlias = { ...item, IMDbId: undefined };
    const updated = updateCollectionItemByExternalId(db, 'user', 'omdb', 'provider-123', 'edited', withoutAlias);
    expect(updated?.canonicalItemId).toBe('omdb:provider-123');
    insertCollectionItem(db, 'user', 'tracker', item, 'tracking');
    const shared = updateCollectionItemByExternalId(db, 'user', 'omdb', 'provider-123', 'new', withoutAlias);
    expect(shared?.canonicalItemId).toBe('imdb:tt1234567');
    expect(shared?.externalIds).toContainEqual({ source: 'imdb', id: 'tt1234567' });
  });

  it('rolls back the base row when identity persistence fails', () => {
    const db = getDatabase();
    db.exec(`CREATE TEMP TRIGGER fail_identity_insert
      BEFORE INSERT ON external_item_identities
      BEGIN
        SELECT RAISE(ABORT, 'identity failure');
      END`);

    expect(() => insertCollectionItem(db, 'user', 'hash-1', item)).toThrow('identity failure');
    expect(db.prepare('SELECT COUNT(*) AS count FROM collection_items WHERE username_hash = ?').get('user')).toEqual({
      count: 0,
    });
    expect(db.prepare('SELECT COUNT(*) AS count FROM collection_item_external_ratings').get()).toEqual({ count: 0 });
    db.exec('DROP TRIGGER fail_identity_insert');
  });

  it('marks tracking books complete from updated content type and equal progress', () => {
    const db = getDatabase();
    const bookItem: CollectionItemChangeApiModel = {
      image: '',
      title: 'Progress Book',
      genre: [],
      externalProvider: 'openlibrary',
      externalItemId: '9780306406157',
      externalIds: [{ source: 'isbn', id: '9780306406157' }],
      tags: [],
      year: '1965',
      rate: '',
      rottenTomatoesRate: '',
      metacriticRate: '',
      userRate: null,
      actors: '',
      plot: '',
      contentType: 'book',
      favorite: false,
    };
    insertCollectionItem(
      db,
      'user',
      'book-hash-1',
      { ...bookItem, progressCurrent: 10, progressTotal: 100 },
      'tracking'
    );

    const result = updateCollectionItemByExternalId(
      db,
      'user',
      'openlibrary',
      '9780306406157',
      'book-hash-2',
      { ...bookItem, progressCurrent: 200, progressTotal: 200 },
      'tracking'
    );

    expect(result).toEqual(
      expect.objectContaining({
        contentType: 'book',
        progressCurrent: 200,
        progressTotal: 200,
        watchedAt: expect.any(String),
      })
    );
  });

  it('marks tracking albums complete from updated content type and equal progress', () => {
    const db = getDatabase();
    const albumItem: CollectionItemChangeApiModel = {
      image: '',
      title: 'Progress Album',
      genre: [],
      externalProvider: 'musicbrainz',
      externalItemId: 'f509c5ff-ad54-4dde-b61e-24f750965835',
      externalIds: [{ source: 'musicbrainz', id: 'f509c5ff-ad54-4dde-b61e-24f750965835' }],
      tags: [],
      year: '1973',
      rate: '',
      rottenTomatoesRate: '',
      metacriticRate: '',
      userRate: null,
      actors: '',
      plot: '',
      contentType: 'album',
      favorite: false,
    };
    insertCollectionItem(
      db,
      'user',
      'album-hash-1',
      { ...albumItem, progressCurrent: 4, progressTotal: 10 },
      'tracking'
    );

    const result = updateCollectionItemByExternalId(
      db,
      'user',
      'musicbrainz',
      'f509c5ff-ad54-4dde-b61e-24f750965835',
      'album-hash-2',
      { ...albumItem, progressCurrent: 10, progressTotal: 10 },
      'tracking'
    );

    expect(result).toEqual(
      expect.objectContaining({
        contentType: 'album',
        progressCurrent: 10,
        progressTotal: 10,
        watchedAt: expect.any(String),
      })
    );
  });

  it('does not apply book completion rules when updated content type is not book', () => {
    const db = getDatabase();
    insertCollectionItem(db, 'user', 'hash-1', item, 'tracking');
    const itemId = (db.prepare('SELECT id FROM collection_items WHERE username_hash = ?').get('user') as { id: number })
      .id;
    db.prepare(
      'UPDATE collection_item_tracker_state SET completed_at = ?, progress_current = ?, progress_total = ? WHERE item_id = ?'
    ).run('2026-01-01 00:00:00', 10, 100, itemId);

    const result = updateCollectionItemByExternalId(
      db,
      'user',
      'omdb',
      'provider-123',
      'hash-2',
      { ...item, progressCurrent: 50, progressTotal: 100 },
      'tracking'
    );

    expect(result).toEqual(
      expect.objectContaining({
        contentType: 'movie',
        progressCurrent: 50,
        progressTotal: 100,
        watchedAt: '2026-01-01 00:00:00',
      })
    );
    expect(
      db
        .prepare(
          'SELECT completed_at, progress_current, progress_total FROM collection_item_tracker_state WHERE item_id = ?'
        )
        .get(itemId)
    ).toEqual({ completed_at: '2026-01-01 00:00:00', progress_current: 50, progress_total: 100 });
  });
});
