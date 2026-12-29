import { describe, expect, it } from 'vitest';
import { getDatabase } from '../../database';
import { buildItemWhere, buildReadableItemScope, trackingTwinId } from './collection-query';

const insertUser = (usernameHash: string): void => {
  getDatabase()
    .prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)')
    .run(usernameHash, `${usernameHash}-token`);
};

const insertItem = (
  usernameHash: string,
  externalItemId: string,
  listType: 'library' | 'books' | 'music' | 'tracking',
  contentType: 'movie' | 'series' | 'book' | 'album'
): void => {
  getDatabase()
    .prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, list_type, title, title_lower, year, contributors,
         description, image, content_hash, content_type)
       VALUES (?, 'imdb', ?, ?, ?, ?, '', '', '', '', ?, ?)`
    )
    .run(
      usernameHash,
      externalItemId,
      listType,
      externalItemId,
      externalItemId,
      `${usernameHash}-${listType}-${externalItemId}`,
      contentType
    );
};

const insertGrant = (
  ownerUsernameHash: string,
  listType: 'library' | 'books' | 'music',
  contentType: 'movie' | 'series' | 'book' | 'album',
  canRead: 0 | 1
): void => {
  const db = getDatabase();
  db.prepare(
    `INSERT OR IGNORE INTO user_shares (owner_username_hash, shared_with_username_hash) VALUES (?, 'viewer')`
  ).run(ownerUsernameHash);
  db.prepare(
    `INSERT INTO user_share_grants
        (owner_username_hash, shared_with_username_hash, list_type, content_type, can_read)
       VALUES (?, 'viewer', ?, ?, ?)`
  ).run(ownerUsernameHash, listType, contentType, canRead);
};

const selectReadableIds = (shared?: 'mine' | 'shared', type?: 'movie' | 'series' | 'book' | 'album'): string[] => {
  const scope = buildReadableItemScope('viewer', { shared, type });
  return (
    getDatabase()
      .prepare(
        `SELECT external_item_id FROM collection_items WHERE ${scope.where.join(' AND ')} ORDER BY external_item_id`
      )
      .all(...scope.params) as Array<{ external_item_id: string }>
  ).map(({ external_item_id }) => external_item_id);
};

describe('collection-query readable scope', () => {
  it('uses the same Unicode casing for exact filters, any/all tags and free text', () => {
    const db = getDatabase();
    insertUser('viewer');
    insertItem('viewer', 'one', 'library', 'movie');
    db.exec(`
      INSERT INTO collection_item_tags (item_id, tag) SELECT id, '#Álom' FROM collection_items;
      INSERT INTO collection_item_tags (item_id, tag) SELECT id, '#Ősz' FROM collection_items;
      INSERT INTO collection_item_genres (item_id, genre) SELECT id, 'Életrajz' FROM collection_items;
      UPDATE collection_items SET contributors = 'Ödön', description = 'Ünnep';
    `);
    insertItem('viewer', 'two', 'library', 'movie');
    for (const filters of [
      { tags: ['#álom'], genres: ['ÉLETRAJZ'] },
      { tags: ['#missing', '#ősz'] },
      { tags: ['#álom', '#ősz'], tagMode: 'all' as const },
      ...['#álom', 'életrajz', 'ödön', 'ünnep'].map((search) => ({ search })),
    ]) {
      const scope = buildItemWhere('viewer', filters);
      expect(
        db
          .prepare(`SELECT external_item_id FROM collection_items WHERE ${scope.where.join(' AND ')}`)
          .pluck()
          .all(...scope.params)
      ).toEqual(['one']);
    }
  });

  it('matches literal text beyond the SQLite LIKE pattern limit', () => {
    const database = getDatabase();
    insertUser('viewer');
    insertItem('viewer', 'one', 'library', 'movie');
    insertItem('viewer', 'two', 'library', 'movie');
    const text = '日'.repeat(17000);
    const update = database.prepare('UPDATE collection_items SET description = ? WHERE external_item_id = ?');
    update.run(`Before ${text}%_\\É after`, 'one');
    update.run(`Before ${text}x_\\É after`, 'two');
    const query = buildItemWhere('viewer', { search: `${text}%_\\é` });
    expect(
      database
        .prepare(`SELECT external_item_id FROM collection_items WHERE ${query.where.join(' AND ')}`)
        .pluck()
        .all(...query.params)
    ).toEqual(['one']);
  });

  it('uses personal activity rather than a caller supplied shared or list scope', () => {
    insertUser('viewer');
    insertUser('owner');
    insertItem('viewer', 'personal', 'tracking', 'movie');
    insertItem('owner', 'not-personal', 'tracking', 'movie');
    const database = getDatabase();
    database
      .prepare(
        "INSERT INTO collection_item_tracker_state (item_id, completed_at) SELECT id, '2026-02-01' FROM collection_items"
      )
      .run();
    const query = buildItemWhere('viewer', {
      activityYear: 2026,
      activityStatus: 'completed',
      shared: 'shared',
      listType: 'books',
    });
    expect(
      database
        .prepare(`SELECT external_item_id FROM collection_items WHERE ${query.where.join(' AND ')}`)
        .all(...query.params)
    ).toEqual([{ external_item_id: 'personal' }]);
  });
  it.each([
    [undefined, 5],
    ['mine' as const, 1],
    ['shared' as const, 3],
  ])('keeps a fixed query shape for shared filter %s', (shared, expectedParameterCount) => {
    const scope = buildReadableItemScope('viewer', { shared });
    const sql = scope.where.join(' AND ');

    expect(scope.params).toHaveLength(expectedParameterCount);
    expect(sql.match(/user_share_grants/g) ?? []).toHaveLength(shared === 'mine' ? 0 : 2);
  });

  it('preserves mine, shared, folded book, and exact content grant semantics', () => {
    insertUser('viewer');
    insertUser('shared-owner');
    insertUser('unreadable-owner');
    insertItem('viewer', 'own-book', 'books', 'book');
    insertItem('viewer', 'own-album', 'music', 'album');
    insertItem('viewer', 'own-movie', 'library', 'movie');
    insertItem('shared-owner', 'shared-book', 'books', 'book');
    insertItem('shared-owner', 'shared-album', 'music', 'album');
    insertItem('shared-owner', 'shared-movie', 'library', 'movie');
    insertItem('shared-owner', 'private-series', 'library', 'series');
    insertItem('unreadable-owner', 'unreadable-movie', 'library', 'movie');
    insertGrant('shared-owner', 'books', 'book', 1);
    insertGrant('shared-owner', 'music', 'album', 1);
    insertGrant('shared-owner', 'library', 'movie', 1);
    insertGrant('shared-owner', 'library', 'series', 0);
    insertGrant('unreadable-owner', 'library', 'movie', 0);

    expect(selectReadableIds()).toEqual([
      'own-album',
      'own-book',
      'own-movie',
      'shared-album',
      'shared-book',
      'shared-movie',
    ]);
    expect(selectReadableIds('mine')).toEqual(['own-album', 'own-book', 'own-movie']);
    expect(selectReadableIds('shared')).toEqual(['shared-album', 'shared-book', 'shared-movie']);
    expect(selectReadableIds(undefined, 'book')).toEqual(['own-book', 'shared-book']);
    expect(selectReadableIds(undefined, 'album')).toEqual(['own-album', 'shared-album']);
  });

  it('allows a single canonical item on several lists but rejects a second saved identity for writes', () => {
    insertUser('viewer');
    insertUser('owner');
    insertItem('owner', 'first', 'library', 'movie');
    insertItem('viewer', 'second', 'library', 'movie');
    insertItem('viewer', 'second', 'tracking', 'movie');
    const db = getDatabase();
    db.prepare("UPDATE collection_items SET canonical_item_id = 'imdb:' || external_item_id").run();
    db.prepare(
      `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
       VALUES ('owner', 'imdb:first', 'imdb', 'second')`
    ).run();
    const target = db.prepare(
      `SELECT ${trackingTwinId('source')} AS displayed, ${trackingTwinId('source', 'mutation')} AS writable
       FROM collection_items source WHERE source.username_hash = 'owner'`
    );
    const trackerId = db.prepare("SELECT id FROM collection_items WHERE list_type = 'tracking'").pluck().get();
    expect(target.get('viewer', 'viewer')).toEqual({ displayed: trackerId, writable: trackerId });
    insertItem('viewer', 'first', 'library', 'movie');
    db.prepare("UPDATE collection_items SET canonical_item_id = 'imdb:first' WHERE external_item_id = 'first'").run();
    expect(target.get('viewer', 'viewer')).toEqual({ displayed: trackerId, writable: null });
  });

  it('blocks writes when a legacy IMDb alias points away from a saved canonical ID', () => {
    insertUser('viewer');
    insertUser('owner');
    insertItem('owner', 'tt1000012', 'library', 'movie');
    insertItem('viewer', 'tt1000010', 'library', 'movie');
    insertItem('viewer', 'tt1000011', 'tracking', 'movie');
    const db = getDatabase();
    db.prepare(
      "UPDATE collection_items SET external_provider = 'omdb', canonical_item_id = 'imdb:' || external_item_id"
    ).run();
    db.prepare(
      `INSERT INTO external_item_identities (username_hash, canonical_item_id, external_provider, external_item_id)
       VALUES ('owner', 'imdb:tt1000012', 'imdb', 'tt1000010'),
              ('viewer', 'imdb:tt1000010', 'omdb', 'tt1000010'),
              ('viewer', 'imdb:tt1000011', 'imdb', 'tt1000010')`
    ).run();
    const target = db.prepare(
      `SELECT ${trackingTwinId('source')} AS displayed, ${trackingTwinId('source', 'mutation')} AS writable
       FROM collection_items source WHERE source.username_hash = 'owner'`
    );
    const trackerId = db.prepare("SELECT id FROM collection_items WHERE list_type = 'tracking'").pluck().get();
    expect(target.get('viewer', 'viewer')).toEqual({ displayed: trackerId, writable: null });
    db.prepare("DELETE FROM collection_items WHERE username_hash = 'viewer' AND list_type = 'library'").run();
    expect(target.get('viewer', 'viewer')).toEqual({ displayed: trackerId, writable: trackerId });
  });

  it('matches folded library albums against completed tracking twins for watched', () => {
    insertUser('viewer');
    insertItem('viewer', 'listened-album', 'music', 'album');
    insertItem('viewer', 'unlistened-album', 'music', 'album');
    insertItem('viewer', 'listened-album', 'tracking', 'album');
    const db = getDatabase();
    const trackingItemId = (
      db
        .prepare(`SELECT id FROM collection_items WHERE list_type = 'tracking' AND external_item_id = ?`)
        .get('listened-album') as { id: number }
    ).id;
    db.prepare('INSERT INTO collection_item_tracker_state (item_id, completed_at) VALUES (?, ?)').run(
      trackingItemId,
      '2026-01-01 00:00:00'
    );

    const watchedScope = buildItemWhere('viewer', { listType: 'library', type: 'album', watched: true });
    const unwatchedScope = buildItemWhere('viewer', { listType: 'library', type: 'album', watched: false });

    expect(
      (
        db
          .prepare(
            `SELECT external_item_id FROM collection_items WHERE ${watchedScope.where.join(' AND ')} ORDER BY external_item_id`
          )
          .all(...watchedScope.params) as Array<{ external_item_id: string }>
      ).map(({ external_item_id }) => external_item_id)
    ).toEqual(['listened-album']);
    expect(
      (
        db
          .prepare(
            `SELECT external_item_id FROM collection_items WHERE ${unwatchedScope.where.join(' AND ')} ORDER BY external_item_id`
          )
          .all(...unwatchedScope.params) as Array<{ external_item_id: string }>
      ).map(({ external_item_id }) => external_item_id)
    ).toEqual(['unlistened-album']);
  });

  it.each([undefined, 'series'] as const)('only counts series trackers for the watched filter with type %s', (type) => {
    insertUser('viewer');
    insertUser('owner');
    insertGrant('owner', 'library', 'series', 1);
    insertItem('owner', 'wrong-type', 'library', 'series');
    insertItem('viewer', 'wrong-type', 'tracking', 'movie');
    insertItem('owner', 'series', 'library', 'series');
    insertItem('viewer', 'series', 'tracking', 'series');
    const scope = buildItemWhere('viewer', { type, watched: true });

    expect(
      getDatabase()
        .prepare(`SELECT external_item_id FROM collection_items WHERE ${scope.where.join(' AND ')}`)
        .all(...scope.params)
    ).toEqual([{ external_item_id: 'series' }]);
  });

  it.each([undefined, 'shared' as const])('searches collection items by username for shared filter %s', (shared) => {
    const db = getDatabase();
    insertUser('viewer');
    insertUser('shared-owner');
    insertItem('viewer', 'own-movie', 'library', 'movie');
    insertItem('shared-owner', 'shared-movie', 'library', 'movie');
    insertGrant('shared-owner', 'library', 'movie', 1);
    db.transaction(() => {
      for (let ownerIndex = 0; ownerIndex < 250; ownerIndex += 1) {
        const ownerUsernameHash = `unrelated-owner-${ownerIndex}`;
        insertUser(ownerUsernameHash);
        insertItem(ownerUsernameHash, `unrelated-movie-${ownerIndex}`, 'library', 'movie');
      }
    })();
    const scope = buildReadableItemScope('viewer', { shared });
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN SELECT id FROM collection_items WHERE ${scope.where.join(' AND ')}`)
      .all(...scope.params) as Array<{ detail: string }>;

    expect(plan.map(({ detail }) => detail)).toContainEqual(
      expect.stringMatching(
        /SEARCH collection_items USING COVERING INDEX idx_collection_items_content_type \(username_hash=\?\)/
      )
    );
    expect(plan.some(({ detail }) => /^SCAN collection_items(?:\s|$)/.test(detail))).toBe(false);
    expect(
      plan.some(({ detail }) => /SEARCH candidate_grant USING INDEX idx_user_share_grants_shared_read/.test(detail))
    ).toBe(true);
    expect(plan.some(({ detail }) => /SEARCH readable_grant.*USING INDEX/.test(detail))).toBe(true);
  });
});
