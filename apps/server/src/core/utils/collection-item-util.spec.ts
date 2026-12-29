import { CollectionItemChangeApiModel } from '@shared/models/api-model';
import { describe, expect, it } from 'vitest';
import { getItemHash, isValidCollectionIdentity, normalizeItem } from './collection-item-util';

const validItem: CollectionItemChangeApiModel = {
  image: 'poster.jpg',
  title: 'Test',
  genre: ['Drama'],
  IMDbId: 'tt0000001',
  externalProvider: 'omdb',
  externalItemId: 'tt0000001',
  tags: [],
  year: '2024',
  rate: '7.1',
  rottenTomatoesRate: '96%',
  metacriticRate: '85/100',
  userRate: 8.7,
  actors: 'Actor One',
  plot: 'Plot',
  contentType: 'movie',
  favorite: false,
};

describe('collection-item-util', () => {
  it.each([
    ['isbn', '0-306-40615-2', true],
    ['isbn', '9780306406156', false],
    ['isbn', 'tt123', false],
    ['openlibrary', 'OL123W', true],
    ['openlibrary', '9780306406157', true],
    ['openlibrary', 'OL123', false],
    ['omdb', 'catalog/123', true],
    ['omdb', 'catalog//123', false],
    ['omdb', 'catalog/../123', false],
    ['omdb', '   ', false],
    ['omdb', undefined, false],
  ] as const)('validates %s identity %s before lookups', (source, identity, valid) => {
    expect(isValidCollectionIdentity(source, identity)).toBe(valid);
  });

  it('limits lookup IDs after source-specific case normalization', () => {
    const id = 'İ'.repeat(256);
    for (const source of ['imdb', 'musicbrainz']) {
      expect(isValidCollectionIdentity(source, id)).toBe(true);
      expect(isValidCollectionIdentity(source, `${id}İ`)).toBe(false);
    }
    expect(isValidCollectionIdentity('omdb', `${id}İ`)).toBe(true);
  });

  describe('normalizeItem', () => {
    it.each([
      { source: 'isbn', id: '9780306406158' },
      { source: 'openlibrary', id: 'bad//id' },
      { source: 'musicbrainz', id: 'not-an-mbid' },
      { source: 'imdb', id: '' },
      { source: 'omdb', id: ' ' },
    ] as const)('rejects the entire item instead of silently dropping $source alias "$id"', (alias) => {
      expect(normalizeItem({ ...validItem, externalIds: [{ source: 'omdb', id: 'valid' }, alias] })).toBeUndefined();
    });

    it.each(['catalog//123', '/catalog', 'catalog/', './item', '..', 'a\\b', 'a\0b', '\ud800'])(
      'rejects unaddressable primary and alias identities %j',
      (externalItemId) => {
        expect(normalizeItem({ ...validItem, externalItemId })).toBeUndefined();
        expect(normalizeItem({ ...validItem, IMDbId: externalItemId })).toBeUndefined();
        expect(normalizeItem({ ...validItem, externalIds: [{ source: 'omdb', id: externalItemId }] })).toBeUndefined();
      }
    );

    it('accepts routable provider IDs and rejects longer primary, legacy and alias IDs', () => {
      const externalItemId = 'x'.repeat(512);
      const oversized = `${externalItemId}x`;
      expect(normalizeItem({ ...validItem, externalItemId })?.externalItemId).toBe(externalItemId);
      expect(normalizeItem({ ...validItem, externalItemId: oversized })).toBeUndefined();
      expect(normalizeItem({ ...validItem, IMDbId: oversized })).toBeUndefined();
      expect(normalizeItem({ ...validItem, externalIds: [{ source: 'imdb', id: oversized }] })).toBeUndefined();
    });

    it('applies path limits to normalized IMDb evidence before writing', () => {
      const id = 'İ'.repeat(256);
      expect(normalizeItem({ ...validItem, IMDbId: id })).toBeDefined();
      expect(normalizeItem({ ...validItem, IMDbId: `${id}İ` })).toBeUndefined();
      expect(normalizeItem({ ...validItem, externalIds: [{ source: 'imdb', id: `${id}İ` }] })).toBeUndefined();
    });

    it('counts implied IMDb aliases toward the per-item restore limit', () => {
      const externalIds = Array.from({ length: 100_000 }, (_, index) => ({
        source: 'omdb' as const,
        id: `tt${index}`,
      }));
      expect(normalizeItem({ ...validItem, externalIds })).toBeUndefined();
    });

    it('checks ordinary item field and array limits before storage', () => {
      const title = '📺'.repeat(1024);
      const tags = Array.from({ length: 100 }, (_, index) => `#${index}`);
      expect(normalizeItem({ ...validItem, title, tags })).toMatchObject({ title, tags });
      expect(normalizeItem({ ...validItem, title: `${title}x` })).toBeUndefined();
      expect(normalizeItem({ ...validItem, tags: [...tags, '#extra'] })).toBeUndefined();
      expect(normalizeItem({ ...validItem, genre: [...tags, 'extra'] })).toBeUndefined();
    });

    it.each([999, 10000, 2026.5, NaN, Infinity])('rejects invalid planned year %s', (plannedYear) => {
      expect(normalizeItem({ ...validItem, plannedYear })).toBeUndefined();
    });
    it.each([null, 1000, 2026, 9999])('preserves optional planned year %s', (plannedYear) => {
      expect(normalizeItem({ ...validItem, plannedYear })?.plannedYear).toBe(plannedYear);
    });
    it('accepts work and release-group identities while retaining valid aliases', () => {
      expect(
        normalizeItem({
          ...validItem,
          contentType: 'book',
          externalProvider: 'openlibrary',
          externalItemId: 'ol123w',
          externalIds: [
            { source: 'openlibrary', id: '/works/OL123W' },
            { source: 'isbn', id: '0-306-40615-2' },
          ],
        })
      ).toMatchObject({
        externalItemId: 'OL123W',
        externalIds: [
          { source: 'openlibrary', id: 'OL123W' },
          { source: 'isbn', id: '9780306406157' },
        ],
      });
      const group = 'release-group:f509c5ff-ad54-4dde-b61e-24f750965835';
      expect(
        normalizeItem({
          ...validItem,
          contentType: 'album',
          externalProvider: 'musicbrainz',
          externalItemId: group.toUpperCase(),
        })
      ).toMatchObject({ externalItemId: group, externalIds: [{ source: 'musicbrainz', id: group }] });
      expect(
        normalizeItem({ ...validItem, contentType: 'book', externalProvider: 'openlibrary', externalItemId: 'OL1M' })
      ).toBeUndefined();
    });
    it('returns normalized item for valid input', () => {
      const result = normalizeItem(validItem);

      expect(result).toEqual({
        ...validItem,
        externalIds: [{ source: 'imdb', id: 'tt0000001' }],
      });
    });

    it('trims string fields and filters empty genre/tags', () => {
      const result = normalizeItem({
        ...validItem,
        title: '  Test  ',
        image: '  poster.jpg  ',
        IMDbId: '  tt0000001  ',
        externalProvider: '  omdb  ' as any,
        externalItemId: '  tt0000001  ',
        rate: '  7.1  ',
        rottenTomatoesRate: '  96%  ',
        metacriticRate: '  85/100  ',
        actors: '  Actor One  ',
        plot: '  Plot  ',
        genre: ['  Drama  ', '', '  Comedy  '],
        tags: ['  #movie  ', '  ', '  #tv  '],
      });

      expect(result).toEqual({
        ...validItem,
        title: 'Test',
        image: 'poster.jpg',
        IMDbId: 'tt0000001',
        externalProvider: 'omdb',
        externalItemId: 'tt0000001',
        externalIds: [{ source: 'imdb', id: 'tt0000001' }],
        rate: '7.1',
        rottenTomatoesRate: '96%',
        metacriticRate: '85/100',
        actors: 'Actor One',
        plot: 'Plot',
        genre: ['Drama', 'Comedy'],
        tags: ['#movie', '#tv'],
      });
    });

    it('returns undefined when title is missing', () => {
      expect(normalizeItem({ ...validItem, title: '' })).toBeUndefined();
    });

    it('keeps legacy IMDbId unset when IMDbId is missing', () => {
      expect(normalizeItem({ ...validItem, IMDbId: '' })).toEqual({ ...validItem, IMDbId: undefined });
    });

    it('does not duplicate imdb external ids already present', () => {
      expect(
        normalizeItem({
          ...validItem,
          externalIds: [{ source: 'imdb', id: 'tt0000001' }],
        })
      ).toEqual({
        ...validItem,
        externalIds: [{ source: 'imdb', id: 'tt0000001' }],
      });
    });

    it('returns undefined when external provider is missing', () => {
      expect(normalizeItem({ ...validItem, externalProvider: '' as any })).toBeUndefined();
    });

    it('returns undefined when external item ID is missing', () => {
      expect(normalizeItem({ ...validItem, externalItemId: '' })).toBeUndefined();
    });

    it('canonicalizes book ISBN identities and does not store ISBN in IMDbId', () => {
      expect(
        normalizeItem({
          ...validItem,
          IMDbId: '0-306-40615-2',
          externalProvider: 'openlibrary',
          externalItemId: '0-306-40615-2',
          externalIds: [{ source: 'isbn', id: '978-0-306-40615-7' }],
          contentType: 'book',
        })
      ).toEqual({
        ...validItem,
        IMDbId: undefined,
        externalProvider: 'openlibrary',
        externalItemId: '9780306406157',
        externalIds: [{ source: 'isbn', id: '9780306406157' }],
        contentType: 'book',
      });
    });

    it('rejects invalid Open Library ISBN IDs', () => {
      expect(
        normalizeItem({ ...validItem, externalProvider: 'openlibrary', externalItemId: 'invalid', contentType: 'book' })
      ).toBeUndefined();
    });

    it('rejects books without Open Library identities', () => {
      expect(normalizeItem({ ...validItem, contentType: 'book' })).toBeUndefined();
    });

    it('rejects Open Library identities for non-books', () => {
      expect(
        normalizeItem({ ...validItem, externalProvider: 'openlibrary', externalItemId: '9780306406157' })
      ).toBeUndefined();
    });

    it('canonicalizes album MusicBrainz identities and does not store MBID in IMDbId', () => {
      expect(
        normalizeItem({
          ...validItem,
          IMDbId: 'f509c5ff-ad54-4dde-b61e-24f750965835',
          externalProvider: 'musicbrainz',
          externalItemId: 'F509C5FF-AD54-4DDE-B61E-24F750965835',
          contentType: 'album',
        })
      ).toEqual({
        ...validItem,
        IMDbId: undefined,
        externalProvider: 'musicbrainz',
        externalItemId: 'f509c5ff-ad54-4dde-b61e-24f750965835',
        externalIds: [{ source: 'musicbrainz', id: 'f509c5ff-ad54-4dde-b61e-24f750965835' }],
        contentType: 'album',
      });
    });

    it('rejects invalid MusicBrainz MBIDs', () => {
      expect(
        normalizeItem({
          ...validItem,
          externalProvider: 'musicbrainz',
          externalItemId: 'invalid',
          contentType: 'album',
        })
      ).toBeUndefined();
    });

    it('rejects albums without MusicBrainz identities', () => {
      expect(normalizeItem({ ...validItem, contentType: 'album' })).toBeUndefined();
    });

    it('rejects MusicBrainz identities for non-albums', () => {
      expect(
        normalizeItem({
          ...validItem,
          externalProvider: 'musicbrainz',
          externalItemId: 'f509c5ff-ad54-4dde-b61e-24f750965835',
        })
      ).toBeUndefined();
    });

    it('returns undefined when a required string field has wrong type', () => {
      expect(normalizeItem({ ...validItem, title: 123 as any })).toBeUndefined();
    });

    it('returns undefined when genre is not an array', () => {
      expect(normalizeItem({ ...validItem, genre: 'Drama' as any })).toBeUndefined();
    });

    it('returns undefined when tags is not an array', () => {
      expect(normalizeItem({ ...validItem, tags: '#movie' as any })).toBeUndefined();
    });

    it('accepts year intervals', () => {
      const result = normalizeItem({ ...validItem, year: '2026-2028' });
      expect(result?.year).toBe('2026-2028');
    });

    it('converts numeric year to string', () => {
      const result = normalizeItem({ ...validItem, year: 2024 as any });
      expect(result?.year).toBe('2024');
    });

    it('normalizes decimal year artifacts', () => {
      const result = normalizeItem({ ...validItem, year: '2005.0' });
      expect(result?.year).toBe('2005');
    });

    it('returns undefined when year is neither string, number, nor null', () => {
      expect(normalizeItem({ ...validItem, year: {} as any })).toBeUndefined();
    });

    it('accepts null year', () => {
      const result = normalizeItem({ ...validItem, year: null });
      expect(result?.year).toBeNull();
    });

    it('accepts null user rate', () => {
      const result = normalizeItem({ ...validItem, userRate: null });
      expect(result?.userRate).toBeNull();
    });

    it('returns undefined when user rate is outside range', () => {
      expect(normalizeItem({ ...validItem, userRate: 10.1 })).toBeUndefined();
    });

    it('returns undefined when user rate is not a tenth increment', () => {
      expect(normalizeItem({ ...validItem, userRate: 8.75 })).toBeUndefined();
    });
  });

  describe('getItemHash', () => {
    it('returns a sha-512 hex hash of the JSON string', () => {
      const result = getItemHash(validItem);

      expect(result).toMatch(/^[a-f0-9]{128}$/);
    });
  });
});
