import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollectionItemChangeApiModel } from '@shared/models/api-model';
import { insertShare, insertShareTestUser, libraryGrants } from '../../../../../test/mocks/share-mock';
import { getDatabase } from '../../database';
import { searchCollectionItems } from './collection-read-repository';
import { getCollectionStatistics } from './collection-statistics-repository';
import { insertCollectionItem } from './collection-write-repository';

const item: CollectionItemChangeApiModel = {
  image: '',
  title: 'First title',
  genre: ['Drama', 'drama'],
  externalProvider: 'omdb',
  externalItemId: 'tt1234567',
  tags: ['Favorite', 'favorite'],
  year: '1999',
  rate: '',
  rottenTomatoesRate: '',
  metacriticRate: '',
  userRate: null,
  actors: '',
  plot: '',
  contentType: 'movie',
  favorite: false,
};

describe('collection statistics', () => {
  beforeEach(() => {
    vi.stubEnv('COOKIE_SECRET', 'statistics-cursor-test-secret');
    const database = getDatabase();
    database.prepare('INSERT INTO users (username_hash, user_token_hash) VALUES (?, ?)').run('user', 'user');
    insertCollectionItem(database, 'user', 'first-hash', item);
    insertCollectionItem(database, 'user', 'second-hash', {
      ...item,
      title: 'Second title',
      externalItemId: 'tt7654321',
      tags: ['FAVORITE'],
      genre: ['DRAMA'],
    });
    insertCollectionItem(database, 'user', 'third-hash', {
      ...item,
      title: 'Unrelated title',
      externalItemId: 'tt1111111',
      tags: ['Other'],
      genre: ['Comedy'],
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it('groups Unicode case variants once per item and returns the same titles on drill-down', () => {
    const database = getDatabase();
    insertCollectionItem(database, 'user', 'fourth-hash', {
      ...item,
      externalItemId: 'tt2222222',
      tags: ['#Álom', '#álom'],
      genre: ['Életrajz', 'életrajz'],
    });
    const { charts } = getCollectionStatistics(database, 'user');
    expect(charts.tagCounts).toContainEqual({ tag: '#Álom', count: 1 });
    expect(charts.genreCounts).toContainEqual({ genre: 'Életrajz', count: 1 });
    expect(charts.tagCounts).toHaveLength(3);
    expect(charts.genreCounts).toHaveLength(3);
    const exact = getCollectionStatistics(database, 'user', { exactTags: true });
    expect(exact.charts.tagCounts).toContainEqual({ tag: '#Álom', count: 1 });
    expect(exact.charts.tagCounts).toContainEqual({ tag: '#álom', count: 1 });
    expect(exact.charts.genreCounts).toEqual(charts.genreCounts);
    const filters = { tags: ['#Álom'], genres: ['Életrajz'] };
    expect(searchCollectionItems(database, 'user', { filters, limit: 50 }).items).toHaveLength(1);
  });

  it('counts a shared book only when it matches one tracked edition', () => {
    const database = getDatabase();
    insertShareTestUser(database, 'owner');
    insertShare(database, 'owner', 'user', [
      { ...libraryGrants({ canRead: true })[0], listType: 'books', contentType: 'book' },
    ]);
    const book = { ...item, contentType: 'book', externalProvider: 'openlibrary' } as const;
    const editions = ['9780306406157', '9780140328721'];
    insertCollectionItem(
      database,
      'owner',
      'work',
      {
        ...book,
        externalItemId: 'OL1W',
        externalIds: editions.map((id) => ({ source: 'isbn', id })),
      },
      'books'
    );
    const summary = () => getCollectionStatistics(database, 'user', { type: 'book' }).summary;
    insertCollectionItem(database, 'user', 'first', { ...book, externalItemId: editions[0] }, 'tracking', {
      watchedAt: '2026-01-01',
    });
    expect(summary()).toMatchObject({ total: 1, read: 1, inProgress: 0, unread: 0 });
    insertCollectionItem(
      database,
      'user',
      'second',
      { ...book, externalItemId: editions[1], progressCurrent: 3, progressTotal: 10 },
      'tracking',
      { watchedAt: null }
    );
    expect(summary()).toMatchObject({ total: 1, read: 0, inProgress: 0, unread: 1 });
  });

  it.each([undefined, 'movie' as const])(
    'groups case variants once per title and matches drill-down counts for scope %s',
    (type) => {
      const database = getDatabase();
      const statistics = getCollectionStatistics(database, 'user', { type });
      expect(statistics.charts.tagCounts).toEqual([
        { tag: 'FAVORITE', count: 2 },
        { tag: 'Other', count: 1 },
      ]);
      expect(statistics.charts.genreCounts).toEqual([
        { genre: 'DRAMA', count: 2 },
        { genre: 'Comedy', count: 1 },
      ]);
      for (const { tag, count } of statistics.charts.tagCounts) {
        const results = searchCollectionItems(database, 'user', { limit: 50, filters: { type, tags: [tag] } });
        expect(results.items).toHaveLength(count);
      }
      for (const { genre, count } of statistics.charts.genreCounts) {
        const results = searchCollectionItems(database, 'user', { limit: 50, filters: { type, genres: [genre] } });
        expect(results.items).toHaveLength(count);
      }
    }
  );
});
