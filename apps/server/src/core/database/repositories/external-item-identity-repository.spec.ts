import { describe, expect, it } from 'vitest';
import { getDatabase } from '../database';
import {
  deleteExternalItemIdentitiesForCanonicalItemId,
  findExternalItemIdentitiesByCanonicalItemId,
  normalizeExternalIdentities,
  resolveCanonicalItemId,
  resolveCanonicalItemIds,
  resolveCanonicalItemRanksForIdentities,
  upsertExternalItemIdentities,
} from './external-item-identity-repository';

const insertUser = (usernameHash: string): void => {
  getDatabase().prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run(usernameHash, 'token');
};

const insertItem = (usernameHash: string, canonicalItemId: string): void => {
  getDatabase()
    .prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, contributors, description, image, content_hash)
       VALUES (?, ?, ?, ?, 'library', 'Title', 'title', '2024', '', 'Plot', 'image', ?)`
    )
    .run(usernameHash, 'omdb', canonicalItemId.replace(/^(?:imdb|omdb):/, ''), canonicalItemId, canonicalItemId);
};

describe('external-item-identity-repository', () => {
  it('resolves a legacy ISBN to a saved work without promoting it back to an ISBN canonical ID', () => {
    const db = getDatabase();
    insertUser('user');
    insertItem('user', 'openlibrary:OL1W');
    upsertExternalItemIdentities(db, 'user', 'openlibrary:OL1W', 'openlibrary', 'OL1W', [
      { source: 'isbn', id: '9780306406157' },
    ]);
    expect(resolveCanonicalItemId(db, 'user', 'isbn', '9780306406157')).toBe('openlibrary:OL1W');
    expect(resolveCanonicalItemId(db, 'user', 'openlibrary', '9780306406157')).toBe('openlibrary:OL1W');
  });

  it('keeps a saved release canonical ID when learning its group alias', () => {
    const db = getDatabase();
    insertUser('user');
    const release = 'f509c5ff-ad54-4dde-b61e-24f750965835';
    const group = 'release-group:bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    upsertExternalItemIdentities(db, 'user', `musicbrainz:${release}`, 'musicbrainz', release);
    expect(resolveCanonicalItemId(db, 'user', 'musicbrainz', release, [{ source: 'musicbrainz', id: group }])).toBe(
      `musicbrainz:${release}`
    );
  });
  it('normalizes work and group IDs without treating works as ISBNs', () => {
    expect(normalizeExternalIdentities('openlibrary', 'ol1w')).toEqual([{ source: 'openlibrary', id: 'OL1W' }]);
    expect(
      resolveCanonicalItemId(getDatabase(), 'user', 'openlibrary', 'OL1W', [{ source: 'isbn', id: '9780306406157' }])
    ).toBe('openlibrary:OL1W');
    const group = 'release-group:f509c5ff-ad54-4dde-b61e-24f750965835';
    expect(resolveCanonicalItemId(getDatabase(), 'user', 'musicbrainz', group.toUpperCase())).toBe(
      `musicbrainz:${group}`
    );
  });

  it('resolves known ISBN aliases without merging saved editions or stealing an existing work mapping', () => {
    const db = getDatabase();
    insertUser('user');
    insertItem('user', 'isbn:9780306406157');
    insertItem('user', 'isbn:9780140328721');
    upsertExternalItemIdentities(db, 'user', 'isbn:9780306406157', 'openlibrary', '9780306406157', [
      { source: 'openlibrary', id: 'OL1W' },
    ]);
    upsertExternalItemIdentities(db, 'user', 'isbn:9780140328721', 'openlibrary', '9780140328721', [
      { source: 'openlibrary', id: 'OL1W' },
    ]);
    expect(resolveCanonicalItemId(db, 'user', 'openlibrary', 'OL1W')).toBe('isbn:9780306406157');
    expect(resolveCanonicalItemId(db, 'user', 'isbn', '9780140328721')).toBe('isbn:9780140328721');
    expect(db.prepare('SELECT canonical_item_id FROM collection_items ORDER BY canonical_item_id').all()).toEqual([
      { canonical_item_id: 'isbn:9780140328721' },
      { canonical_item_id: 'isbn:9780306406157' },
    ]);
    expect(resolveCanonicalItemId(db, 'other-user', 'openlibrary', 'OL1W')).toBe('openlibrary:OL1W');
  });
  it('normalizes providers, IMDb ids, and tt-shaped ids for every source without forcing non-tt provider ids onto imdb', () => {
    expect(
      normalizeExternalIdentities(' OMDB ', ' TT0133093 ', [
        { source: 'imdb', id: 'TT0133093' },
        { source: 'omdb', id: 'TT0133093' },
      ])
    ).toEqual([
      { source: 'omdb', id: 'tt0133093' },
      { source: 'imdb', id: 'tt0133093' },
    ]);
    expect(normalizeExternalIdentities('omdb', 'tt0133093')).toEqual([
      { source: 'omdb', id: 'tt0133093' },
      { source: 'imdb', id: 'tt0133093' },
    ]);
    expect(normalizeExternalIdentities('omdb', '603')).toEqual([{ source: 'omdb', id: '603' }]);
  });

  it('ignores unknown providers and blank ids when normalizing', () => {
    expect(
      normalizeExternalIdentities('tmdb', '603', [
        { source: 'imdb', id: '  ' },
        { source: 'imdb', id: ' TT0133093 ' },
      ])
    ).toEqual([{ source: 'imdb', id: 'tt0133093' }]);
  });

  it('rejects canonical resolution for unknown providers without known aliases', () => {
    const db = getDatabase();

    expect(() => resolveCanonicalItemId(db, 'user', 'tmdb', '603')).toThrow('External provider is not supported');
    expect(resolveCanonicalItemIds(db, 'user', 'tmdb', '603')).toEqual([]);
  });

  it('resolves an existing user-scoped canonical mapping before equal-strength inferred identities', () => {
    const db = getDatabase();
    insertUser('user-a');
    insertUser('user-b');
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user-a', 'imdb:tt9999999', 'imdb', 'tt0133093', 'alias');

    expect(resolveCanonicalItemId(db, 'user-a', 'omdb', 'tt0133093')).toBe('imdb:tt9999999');
    expect(resolveCanonicalItemId(db, 'user-b', 'omdb', 'tt0133093')).toBe('imdb:tt0133093');
  });

  it('prefers stronger inferred imdb canonical over a weaker stored mapping', () => {
    const db = getDatabase();
    insertUser('user');
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'omdb:temporary', 'omdb', 'temporary', 'primary');

    expect(resolveCanonicalItemId(db, 'user', 'omdb', 'temporary', [{ source: 'imdb', id: 'tt0133093' }])).toBe(
      'imdb:tt0133093'
    );
  });

  it('includes distinct saved primaries for each input identity even if its alias points elsewhere', () => {
    const database = getDatabase();
    insertUser('user');
    insertUser('other');
    database.exec(`
      INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, title, title_lower, year, description, image, content_hash)
      VALUES ('user', 'omdb', 'catalog/123', 'omdb:catalog/123', 'tracking', '', '', '', '', '', 'hash'),
             ('user', 'omdb', 'catalog/123', 'omdb:catalog/123', 'up-next', '', '', '', '', '', 'hash'),
             ('user', 'omdb', 'catalog/123', 'imdb:tt1234567', 'wishlist', '', '', '', '', '', 'hash'),
             ('other', 'omdb', 'catalog/123', 'imdb:tt9999999', 'library', '', '', '', '', '', 'hash');
    `);
    upsertExternalItemIdentities(database, 'user', 'omdb:catalog/123', 'omdb', 'catalog/123');
    expect(resolveCanonicalItemIds(database, 'user', 'omdb', 'catalog/123').sort()).toEqual([
      'imdb:tt1234567',
      'omdb:catalog/123',
    ]);
    expect(
      resolveCanonicalItemIds(database, 'user', 'omdb', 'other', [{ source: 'omdb', id: 'catalog/123' }]).sort()
    ).toEqual(['imdb:tt1234567', 'omdb:catalog/123', 'omdb:other']);
  });

  it('returns all mapped and inferred canonical candidates', () => {
    const db = getDatabase();
    insertUser('user');
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'imdb:tt9999999', 'imdb', 'tt0133093', 'alias');

    expect(resolveCanonicalItemIds(db, 'user', 'omdb', 'tt0133093')).toEqual(['imdb:tt9999999', 'imdb:tt0133093']);
  });

  it('associates every canonical variant with its originating identity rank', () => {
    const db = getDatabase();
    insertUser('user');
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'imdb:tt9999999', 'omdb', 'custom-id', 'alias');

    expect(
      resolveCanonicalItemRanksForIdentities(db, 'user', [
        { source: 'omdb', id: 'custom-id' },
        { source: 'imdb', id: 'TT0133093' },
      ])
    ).toEqual([
      { canonicalItemId: 'imdb:tt9999999', rank: 0 },
      { canonicalItemId: 'omdb:custom-id', rank: 0 },
      { canonicalItemId: 'imdb:tt0133093', rank: 1 },
    ]);
  });

  it('retains the first rank for duplicate identities and canonical candidates', () => {
    expect(
      resolveCanonicalItemRanksForIdentities(getDatabase(), 'user', [
        { source: 'imdb', id: 'tt0133093' },
        { source: 'imdb', id: 'tt0000001' },
        { source: 'imdb', id: 'TT0133093' },
      ])
    ).toEqual([
      { canonicalItemId: 'imdb:tt0133093', rank: 0 },
      { canonicalItemId: 'imdb:tt0000001', rank: 1 },
    ]);
  });

  it('resolves mapped candidates from identity batches larger than the former bind chunk', () => {
    const db = getDatabase();
    insertUser('user');
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'imdb:tt9999999', 'omdb', 'custom-449', 'alias');

    const canonicalItemRanks = resolveCanonicalItemRanksForIdentities(
      db,
      'user',
      Array.from({ length: 450 }, (_, index) => ({ source: 'omdb' as const, id: `custom-${index}` }))
    );

    expect(canonicalItemRanks).toContainEqual({ canonicalItemId: 'imdb:tt9999999', rank: 449 });
  });

  it('falls back to provider-scoped canonical ids when no IMDb identity exists', () => {
    expect(resolveCanonicalItemId(getDatabase(), 'user', 'omdb', 'custom-id')).toBe('omdb:custom-id');
  });

  it('normalizes ISBN variants and infers ISBN canonical identities', () => {
    expect(normalizeExternalIdentities('openlibrary', '0-306-40615-2')).toEqual([
      { source: 'openlibrary', id: '9780306406157' },
      { source: 'isbn', id: '9780306406157' },
    ]);
    expect(resolveCanonicalItemId(getDatabase(), 'user', 'isbn', '978-0-306-40615-7')).toBe('isbn:9780306406157');
    expect(resolveCanonicalItemIds(getDatabase(), 'user', 'openlibrary', '0-306-40615-2')).toEqual([
      'isbn:9780306406157',
    ]);
  });

  it('normalizes mixed-case MusicBrainz MBIDs', () => {
    expect(normalizeExternalIdentities('musicbrainz', 'F509C5FF-AD54-4DDE-B61E-24F750965835')).toEqual([
      { source: 'musicbrainz', id: 'f509c5ff-ad54-4dde-b61e-24f750965835' },
    ]);
    expect(resolveCanonicalItemId(getDatabase(), 'user', 'musicbrainz', 'F509C5FF-AD54-4DDE-B61E-24F750965835')).toBe(
      'musicbrainz:f509c5ff-ad54-4dde-b61e-24f750965835'
    );
  });

  it('infers imdb canonical ids from tt-shaped provider ids without externalIds', () => {
    expect(resolveCanonicalItemId(getDatabase(), 'user', 'omdb', 'tt0133093')).toBe('imdb:tt0133093');
  });

  it('upserts primary and alias identity mappings', () => {
    const db = getDatabase();
    insertUser('user');

    upsertExternalItemIdentities(db, 'user', 'imdb:tt0133093', 'omdb', 'tt0133093', [
      { source: 'imdb', id: 'tt0133093' },
    ]);

    expect(
      db
        .prepare(
          `SELECT canonical_item_id, external_provider, external_item_id, source_confidence
           FROM external_item_identities
           WHERE username_hash = ?
           ORDER BY external_provider`
        )
        .all('user')
    ).toEqual([
      {
        canonical_item_id: 'imdb:tt0133093',
        external_provider: 'imdb',
        external_item_id: 'tt0133093',
        source_confidence: 'alias',
      },
      {
        canonical_item_id: 'imdb:tt0133093',
        external_provider: 'omdb',
        external_item_id: 'tt0133093',
        source_confidence: 'primary',
      },
    ]);
  });

  it('never reassigns an existing alias between equally strong canonical IDs', () => {
    insertUser('user');
    const db = getDatabase();
    upsertExternalItemIdentities(db, 'user', 'imdb:tt1000002', 'omdb', 'tt1000002');
    upsertExternalItemIdentities(db, 'user', 'imdb:tt1000001', 'omdb', 'tt1000001', [
      { source: 'omdb', id: 'tt1000002' },
    ]);
    expect(resolveCanonicalItemId(db, 'user', 'omdb', 'tt1000002')).toBe('imdb:tt1000002');
    expect(resolveCanonicalItemId(db, 'user', 'imdb', 'tt1000002')).toBe('imdb:tt1000002');
  });

  it('keeps an imported IMDb alias attached to the supplied provider canonical ID', () => {
    const db = getDatabase();
    insertUser('user');
    const alias = { source: 'imdb', id: 'tt0133093' } as const;
    upsertExternalItemIdentities(db, 'user', 'omdb:603', 'omdb', '603', [alias]);
    expect(findExternalItemIdentitiesByCanonicalItemId(db, 'user', 'omdb:603')).toEqual([
      alias,
      { source: 'omdb', id: '603' },
    ]);
    expect(resolveCanonicalItemId(db, 'user', alias.source, alias.id)).toBe('omdb:603');
  });

  it('merges primary mappings into upgraded alias canonical ids', () => {
    const db = getDatabase();
    insertUser('user');
    insertItem('user', 'omdb:temporary');
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'omdb:temporary', 'omdb', 'temporary', 'primary');

    upsertExternalItemIdentities(db, 'user', 'imdb:tt0133093', 'omdb', 'temporary', [
      { source: 'imdb', id: 'tt0133093' },
    ]);

    expect(db.prepare('SELECT canonical_item_id FROM collection_items WHERE username_hash = ?').get('user')).toEqual({
      canonical_item_id: 'imdb:tt0133093',
    });
    expect(resolveCanonicalItemId(db, 'user', 'omdb', 'temporary')).toBe('imdb:tt0133093');
  });

  it('upgrades the same primary across lists even when discovery metadata accompanies a new IMDb ID', () => {
    insertUser('user');
    const db = getDatabase();
    insertItem('user', 'omdb:catalog/123');
    upsertExternalItemIdentities(db, 'user', 'omdb:catalog/123', 'omdb', 'catalog/123');
    const aliases = [
      { source: 'imdb', id: 'tt1234567' },
      { source: 'openlibrary', id: 'OL123W' },
    ] as const;
    const canonical = resolveCanonicalItemId(db, 'user', 'omdb', 'catalog/123', [...aliases]);
    const revision = () => db.prepare('SELECT tracking_revision FROM collection_items').pluck().get();
    const before = revision();
    upsertExternalItemIdentities(db, 'user', canonical, 'omdb', 'catalog/123', [...aliases]);
    const after = revision();
    expect(after).not.toBe(before);
    upsertExternalItemIdentities(db, 'user', canonical, 'omdb', 'catalog/123', [...aliases]);
    expect(revision()).toBe(after);
    expect(canonical).toBe('imdb:tt1234567');
    expect(db.prepare('SELECT canonical_item_id FROM collection_items').pluck().all()).toEqual([canonical]);
    expect(findExternalItemIdentitiesByCanonicalItemId(db, 'user', canonical)).toEqual([
      aliases[0],
      { source: 'omdb', id: 'catalog/123' },
      aliases[1],
    ]);
  });

  it('does not use a new IMDb ID to merge two mappings linked by discovery metadata', () => {
    insertUser('user');
    const db = getDatabase();
    const work = { source: 'openlibrary', id: 'OL123W' } as const;
    for (const id of ['first', 'second']) {
      insertItem('user', `omdb:${id}`);
      upsertExternalItemIdentities(db, 'user', `omdb:${id}`, 'omdb', id, id === 'second' ? [work] : []);
    }
    upsertExternalItemIdentities(db, 'user', 'imdb:tt1234567', 'omdb', 'first', [
      work,
      { source: 'imdb', id: 'tt1234567' },
    ]);
    expect(resolveCanonicalItemId(db, 'user', 'omdb', 'first')).toBe('omdb:first');
    expect(resolveCanonicalItemId(db, 'user', work.source, work.id)).toBe('omdb:second');
    expect(db.prepare('SELECT canonical_item_id FROM collection_items ORDER BY id').pluck().all()).toEqual([
      'omdb:first',
      'omdb:second',
    ]);
  });

  it('rewrites all identities under a weaker canonical when a stronger imdb canonical arrives', () => {
    const db = getDatabase();
    insertUser('user');
    insertItem('user', 'omdb:temporary');
    const statement = db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    );
    statement.run('user', 'omdb:temporary', 'omdb', 'temporary', 'primary');
    statement.run('user', 'omdb:temporary', 'imdb', 'tt0000001', 'alias');

    upsertExternalItemIdentities(db, 'user', 'imdb:tt0133093', 'omdb', 'temporary', [
      { source: 'imdb', id: 'tt0133093' },
    ]);

    expect(
      db
        .prepare(
          `SELECT canonical_item_id, external_provider, external_item_id, source_confidence
           FROM external_item_identities
           WHERE username_hash = ?
           ORDER BY external_provider, external_item_id`
        )
        .all('user')
    ).toEqual([
      {
        canonical_item_id: 'imdb:tt0133093',
        external_provider: 'imdb',
        external_item_id: 'tt0000001',
        source_confidence: 'alias',
      },
      {
        canonical_item_id: 'imdb:tt0133093',
        external_provider: 'imdb',
        external_item_id: 'tt0133093',
        source_confidence: 'alias',
      },
      {
        canonical_item_id: 'imdb:tt0133093',
        external_provider: 'omdb',
        external_item_id: 'temporary',
        source_confidence: 'primary',
      },
    ]);
  });

  it('throws when merging canonicals would collide on the same list type', () => {
    const db = getDatabase();
    insertUser('user');
    insertItem('user', 'omdb:temporary');
    insertItem('user', 'imdb:tt0133093');
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'omdb:temporary', 'omdb', 'temporary', 'primary');
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'imdb:tt0133093', 'imdb', 'tt0133093', 'alias');

    expect(() =>
      upsertExternalItemIdentities(db, 'user', 'imdb:tt0133093', 'omdb', 'temporary', [
        { source: 'imdb', id: 'tt0133093' },
      ])
    ).toThrow(/Canonical merge collision/);
  });

  it('keeps a stronger imdb canonical when a weaker provider-scoped canonical is written', () => {
    const db = getDatabase();
    insertUser('user');
    insertItem('user', 'imdb:tt0133093');
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'imdb:tt0133093', 'omdb', 'temporary', 'primary');
    db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    ).run('user', 'imdb:tt0133093', 'imdb', 'tt0133093', 'alias');

    upsertExternalItemIdentities(db, 'user', 'omdb:temporary', 'omdb', 'temporary', [
      { source: 'imdb', id: 'tt0133093' },
    ]);

    expect(db.prepare('SELECT canonical_item_id FROM collection_items WHERE username_hash = ?').get('user')).toEqual({
      canonical_item_id: 'imdb:tt0133093',
    });
    expect(resolveCanonicalItemId(db, 'user', 'omdb', 'temporary')).toBe('imdb:tt0133093');
  });

  it('finds identities for a canonical id in stable order and scoped to the user', () => {
    const db = getDatabase();
    insertUser('user-a');
    insertUser('user-b');
    const statement = db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    );
    statement.run('user-a', 'imdb:tt0133093', 'omdb', 'tt0133093', 'primary');
    statement.run('user-a', 'imdb:tt0133093', 'imdb', 'tt0133093', 'alias');
    statement.run('user-b', 'imdb:tt0133093', 'imdb', 'tt0000001', 'alias');

    expect(findExternalItemIdentitiesByCanonicalItemId(db, 'user-a', 'imdb:tt0133093')).toEqual([
      { source: 'imdb', id: 'tt0133093' },
      { source: 'omdb', id: 'tt0133093' },
    ]);
  });

  it('deletes identities for a canonical id scoped to the user', () => {
    const db = getDatabase();
    insertUser('user-a');
    insertUser('user-b');
    const statement = db.prepare(
      `INSERT INTO external_item_identities
        (username_hash, canonical_item_id, external_provider, external_item_id, source_confidence)
       VALUES (?, ?, ?, ?, ?)`
    );
    statement.run('user-a', 'imdb:tt0133093', 'omdb', 'tt0133093', 'primary');
    statement.run('user-a', 'imdb:tt0133093', 'imdb', 'tt0133093', 'alias');
    statement.run('user-b', 'imdb:tt0133093', 'imdb', 'tt0133093', 'alias');
    statement.run('user-a', 'imdb:tt0000001', 'imdb', 'tt0000001', 'alias');

    deleteExternalItemIdentitiesForCanonicalItemId(db, 'user-a', 'imdb:tt0133093');

    expect(
      db
        .prepare(
          `SELECT username_hash, canonical_item_id, external_provider, external_item_id
           FROM external_item_identities
           ORDER BY username_hash, canonical_item_id, external_provider`
        )
        .all()
    ).toEqual([
      {
        username_hash: 'user-a',
        canonical_item_id: 'imdb:tt0000001',
        external_provider: 'imdb',
        external_item_id: 'tt0000001',
      },
      {
        username_hash: 'user-b',
        canonical_item_id: 'imdb:tt0133093',
        external_provider: 'imdb',
        external_item_id: 'tt0133093',
      },
    ]);
  });
});
