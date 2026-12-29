import { describe, expect, it } from 'vitest';
import { collectionSearchBodyToQuery } from './collection-items-search-util';

describe('collectionSearchBodyToQuery', () => {
  it('uses literal lists and canonical query scalars for all search fields', () => {
    const body = {
      search: 'Ödön',
      tags: ['#movie night', '#screen,blue'],
      genres: ['Drama, Film'],
      tagMode: 'all',
      type: 'movie',
      favorite: false,
      watched: true,
      completed: false,
      shared: 'mine',
      listType: 'library',
      orderBy: 'alphabet',
      orderDirection: 'desc',
      activityYear: 2026,
      activityStatus: 'completed',
      activityMonth: 12,
      cursor: 'next',
      limit: 1,
    };
    expect(collectionSearchBodyToQuery(body)).toEqual({
      ...body,
      listFormat: 'repeated',
      favorite: 'false',
      watched: 'true',
      completed: 'false',
      activityYear: '2026',
      activityMonth: '12',
      limit: '1',
    });
  });
});
