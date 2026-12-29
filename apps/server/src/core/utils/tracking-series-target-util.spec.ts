import type { UserShareGrantApiModel } from '@shared/models/api-model';
import { getDatabase } from '../database/database';
import { replaceCollectionItemSelections, upsertShare } from '../database/repositories/share-repository';
import type { CollectionItemRow } from '../database/repositories/collection/collection-model';
import { toApiItem } from '../database/repositories/collection/collection-mapper';
import { deleteTrackingSeasonsByExternalId } from '../database/repositories/tracking-season-repository';
import { metadataServiceResponse } from '../../../test/mocks/metadata-service-response-mock';
import { getUserShareCode } from '../database/repositories/user-repository';
import { describe, expect, it, vi } from 'vitest';
import {
  initializeCreatedTrackingSeries,
  recheckTrackingSeriesUpdate,
  resolveTrackingSeriesTarget,
  updateTrackingSeries,
} from './tracking-series-target-util';

const insertUser = (usernameHash: string): void => {
  getDatabase()
    .prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)')
    .run(usernameHash, `${usernameHash}-token`);
};

const insertItem = (ownerHash: string, listType = 'tracking', contentType = 'series'): void => {
  getDatabase()
    .prepare(
      `INSERT INTO collection_items
        (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type,
         title, title_lower, year, description, image, content_hash)
       VALUES (?, 'imdb', 'tt-series', 'imdb:tt-series', ?, ?, 'Series', 'series', '', '', '', ?)`
    )
    .run(ownerHash, listType, contentType, `${ownerHash}-${listType}-${contentType}`);
};

const grant = (canRead: boolean, canUpdate: boolean): UserShareGrantApiModel => ({
  listType: 'tracking',
  contentType: 'series',
  canRead,
  canCreate: false,
  canUpdate,
  canDelete: false,
  readMode: 'all',
});

describe('resolveTrackingSeriesTarget', () => {
  it('returns the cleared revision rather than initializing from the original creation hash', async () => {
    insertUser('owner');
    insertItem('owner');
    const db = getDatabase();
    db.prepare("UPDATE collection_items SET external_provider = 'omdb'").run();
    const read = () => toApiItem(db, db.prepare('SELECT * FROM collection_items').get() as CollectionItemRow);
    const created = read();
    vi.stubGlobal('fetch', async () => {
      deleteTrackingSeasonsByExternalId(db, 'owner', 'omdb', 'tt-series');
      return metadataServiceResponse({ seasons: [{ season: 1, episodes: 2 }] });
    });
    try {
      const current = await initializeCreatedTrackingSeries(db, 'owner', 'owner', created);
      expect(current.hash).not.toBe(created.hash);
      expect(current.hash).toBe(read().hash);
      expect(db.prepare('SELECT * FROM series_tracking_seasons').all()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('requires a current hash before replacing series data', () => {
    insertUser('owner');
    insertItem('owner');
    const request = {
      usernameHash: 'owner',
      params: { externalIdentitySource: 'imdb', externalIdentityId: 'tt-series' },
      query: {},
    };
    const replace = () => {
      throw new Error('Unexpected mutation');
    };
    for (const hash of [undefined, '', ['duplicate']])
      expect(updateTrackingSeries(getDatabase(), request, hash, replace)).toBe(400);
    expect(updateTrackingSeries(getDatabase(), request, 'stale', replace)).toBe(409);
    const database = getDatabase();
    const current = toApiItem(database, database.prepare('SELECT * FROM collection_items').get() as CollectionItemRow);
    expect(updateTrackingSeries(database, request, current.hash, () => 409)).toBe(409);
  });

  it.each([[''], ['   '], [null], [['other', 'other']]])(
    'rejects malformed owner %j instead of using self',
    (owner) => {
      insertUser('viewer');
      insertItem('viewer');
      expect(resolveTrackingSeriesTarget(getDatabase(), 'viewer', owner, 'imdb', 'tt-series', 'update')).toEqual({
        status: 400,
      });
    }
  );

  it('rejects invalid book identities before canonical lookup', () => {
    expect(resolveTrackingSeriesTarget(getDatabase(), 'owner', undefined, 'openlibrary', 'OL123', 'read')).toEqual({
      status: 400,
    });
  });

  it.each(['read', 'update'] as const)('resolves own series for %s access', (permission) => {
    insertUser('owner');
    insertItem('owner');

    const result = resolveTrackingSeriesTarget(getDatabase(), 'owner', undefined, 'imdb', 'tt-series', permission);

    expect(result).toEqual({ status: 200, ownerHash: 'owner', item: expect.objectContaining({ title: 'Series' }) });
  });

  it.each([
    ['read', true, false],
    ['update', true, true],
  ] as const)('resolves shared series for %s access', (permission, canRead, canUpdate) => {
    insertUser('owner');
    insertUser('viewer');
    insertItem('owner');
    upsertShare(getDatabase(), 'owner', 'viewer', [grant(canRead, canUpdate)]);

    const result = resolveTrackingSeriesTarget(
      getDatabase(),
      'viewer',
      getUserShareCode('owner'),
      'imdb',
      'tt-series',
      permission
    );

    expect(result).toEqual({ status: 200, ownerHash: 'owner', item: expect.objectContaining({ title: 'Series' }) });
  });

  it('requires the same physical series and current update permission after loading metadata', () => {
    insertUser('owner');
    insertUser('viewer');
    insertItem('owner');
    const db = getDatabase();
    upsertShare(db, 'owner', 'viewer', [grant(true, true)]);
    const original = resolveTrackingSeriesTarget(
      db,
      'viewer',
      getUserShareCode('owner'),
      'imdb',
      'tt-series',
      'update'
    );
    if (original.status !== 200) throw new Error('Expected writable series');
    expect(recheckTrackingSeriesUpdate(db, 'viewer', original.item, 'tt-series', 'refresh')).toBe(200);
    db.prepare('INSERT INTO series_tracking_seasons (item_id, season, episodes) VALUES (?, 1, 3)').run(
      original.item.id
    );
    expect(recheckTrackingSeriesUpdate(db, 'viewer', original.item, 'tt-series', 'initialize')).toBe(200);
    expect(recheckTrackingSeriesUpdate(db, 'viewer', original.item, 'tt-series', 'refresh')).toBe(409);
    db.prepare('INSERT INTO series_completed_episodes (item_id, season, episode) VALUES (?, 1, 1)').run(
      original.item.id
    );
    db.prepare('DELETE FROM series_completed_episodes WHERE item_id = ?').run(original.item.id);
    expect(recheckTrackingSeriesUpdate(db, 'viewer', original.item, 'tt-series', 'initialize')).toBe(409);
    upsertShare(db, 'owner', 'viewer', [grant(true, false)]);
    expect(recheckTrackingSeriesUpdate(db, 'viewer', original.item, 'tt-series', 'refresh')).toBe(403);
    db.prepare('DELETE FROM collection_items WHERE id = ?').run(original.item.id);
    insertItem('owner');
    expect(recheckTrackingSeriesUpdate(db, 'owner', original.item, 'tt-series', 'refresh')).toBe(404);
  });

  it('allows an alias for the initial lookup but not after the primary identity changes', () => {
    insertUser('owner');
    insertItem('owner');
    const db = getDatabase();
    db.prepare(
      `INSERT INTO external_item_identities
      (username_hash, canonical_item_id, external_provider, external_item_id)
      VALUES ('owner', 'imdb:tt-series', 'omdb', 'alias')`
    ).run();
    const original = resolveTrackingSeriesTarget(db, 'owner', undefined, 'omdb', 'alias', 'update');
    if (original.status !== 200) throw new Error('Expected writable series');
    expect(recheckTrackingSeriesUpdate(db, 'owner', original.item, 'tt-series', 'initialize')).toBe(200);
    db.prepare("UPDATE collection_items SET external_item_id = 'new'").run();
    expect(resolveTrackingSeriesTarget(db, 'owner', undefined, 'imdb', 'tt-series', 'update').status).toBe(200);
    expect(recheckTrackingSeriesUpdate(db, 'owner', original.item, 'tt-series', 'initialize')).toBe(404);
  });

  it('returns 403 when requested permission is denied', () => {
    insertUser('owner');
    insertUser('viewer');
    insertItem('owner');
    upsertShare(getDatabase(), 'owner', 'viewer', [grant(true, false)]);

    expect(
      resolveTrackingSeriesTarget(getDatabase(), 'viewer', getUserShareCode('owner'), 'imdb', 'tt-series', 'update')
    ).toEqual({ status: 403 });
  });

  it('allows a selected tracking series and denies an unselected sibling', () => {
    insertUser('owner');
    insertUser('viewer');
    insertItem('owner');
    getDatabase()
      .prepare(
        `INSERT INTO collection_items
         (username_hash, external_provider, external_item_id, canonical_item_id, list_type, content_type,
          title, title_lower, year, description, image, content_hash)
         VALUES ('owner', 'imdb', 'tt-hidden', 'imdb:tt-hidden', 'tracking', 'series',
                 'Hidden', 'hidden', '', '', '', 'hidden')`
      )
      .run();
    upsertShare(getDatabase(), 'owner', 'viewer', []);
    const selectedItem = getDatabase()
      .prepare("SELECT * FROM collection_items WHERE external_item_id = 'tt-series'")
      .get() as CollectionItemRow;
    replaceCollectionItemSelections(getDatabase(), 'owner', selectedItem, [
      {
        sharedWithUsernameHash: 'viewer',
        permissions: { canRead: true, canCreate: false, canUpdate: true, canDelete: false },
      },
    ]);

    expect(
      resolveTrackingSeriesTarget(getDatabase(), 'viewer', getUserShareCode('owner'), 'imdb', 'tt-series', 'update')
    ).toEqual({ status: 200, ownerHash: 'owner', item: expect.objectContaining({ external_item_id: 'tt-series' }) });
    expect(
      resolveTrackingSeriesTarget(getDatabase(), 'viewer', getUserShareCode('owner'), 'imdb', 'tt-hidden', 'update')
    ).toEqual({ status: 403 });
  });

  it('returns 404 when owner share code does not resolve', () => {
    insertUser('viewer');

    expect(resolveTrackingSeriesTarget(getDatabase(), 'viewer', 'missing', 'imdb', 'tt-series', 'read')).toEqual({
      status: 404,
    });
  });

  it('returns 404 when item does not exist', () => {
    insertUser('owner');

    expect(resolveTrackingSeriesTarget(getDatabase(), 'owner', undefined, 'imdb', 'missing', 'read')).toEqual({
      status: 404,
    });
  });

  it.each([
    ['library', 'series'],
    ['tracking', 'movie'],
  ])('returns 404 for %s/%s item', (listType, contentType) => {
    insertUser('owner');
    insertItem('owner', listType, contentType);

    expect(resolveTrackingSeriesTarget(getDatabase(), 'owner', undefined, 'imdb', 'tt-series', 'read')).toEqual({
      status: 404,
    });
  });
});
