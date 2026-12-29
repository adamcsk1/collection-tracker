import {
  MAX_COLLECTION_FILTER_GENRES,
  MAX_COLLECTION_FILTER_TAGS,
} from '@shared/constants/collection-filter-api-const';
import type { FastifyReply } from 'fastify';
import { getDatabase } from '../core/database/database';
import { searchCollectionItems } from '../core/database/repositories/collection';
import { CursorValidationError } from '../core/utils/cursor-util';
import {
  areCollectionFilterListsWithinLimits,
  isCollectionItemsQueryValid,
  parseCollectionQueryLimit,
  parseFilters,
} from '../core/utils/query-parse-util';

// Check JSON types before applying the same value and cursor validation used for GET.
export const collectionSearchBodyToQuery = (body: unknown): Record<string, unknown> | undefined => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  const query: Record<string, unknown> = { listFormat: 'repeated' };
  for (const [key, value] of Object.entries(body)) {
    if (key === 'tags' || key === 'genres') {
      const maximum = key === 'tags' ? MAX_COLLECTION_FILTER_TAGS : MAX_COLLECTION_FILTER_GENRES;
      if (!Array.isArray(value) || value.length > maximum) return;
      query[key] = value;
    } else if (['favorite', 'watched', 'completed'].includes(key)) {
      if (typeof value !== 'boolean') return;
      query[key] = String(value);
    } else if (['limit', 'activityYear', 'activityMonth'].includes(key)) {
      if (!Number.isInteger(value)) return;
      query[key] = String(value);
    } else if (
      [
        'search',
        'cursor',
        'tagMode',
        'type',
        'shared',
        'listType',
        'orderBy',
        'orderDirection',
        'activityStatus',
      ].includes(key)
    ) {
      query[key] = value;
    } else return;
  }
  return query;
};

export const sendCollectionItemsPage = (
  viewerHash: string,
  query: Record<string, unknown>,
  response: FastifyReply
): void => {
  if (!isCollectionItemsQueryValid(query)) {
    response.code(400).send();
    return;
  }
  const filters = parseFilters(query);
  if (!areCollectionFilterListsWithinLimits(filters)) {
    response.code(400).send();
    return;
  }
  try {
    const result = searchCollectionItems(getDatabase(), viewerHash, {
      filters,
      cursor: query.cursor,
      limit: parseCollectionQueryLimit(query.limit),
    });
    response.send({ data: result.items, page: result.page });
  } catch (error) {
    if (!(error instanceof CursorValidationError)) throw error;
    response.code(400).send({ error: 'Invalid cursor' });
  }
};
