import { DEFAULT_EXTERNAL_METADATA_PROVIDER } from '@shared/constants/external-metadata-const';
import {
  CollectionItemFiltersApiModel,
  CollectionItemTagMode,
  CollectionListTypeModel,
} from '@shared/models/api-model';
import { ExternalItemIdentityModel } from '@shared/models/external-metadata-provider-model';
import { parseType } from '../../../utils/query-parse-util';
import { CanonicalItemRank } from '../external-item-identity-model';
import { QueryParts } from './collection-model';

export const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (match) => `\\${match}`);

export const normalizeLimit = (limit: number): number => Math.min(Math.max(Math.floor(limit) || 10, 1), 100);

export const normalizeListType = (listType: CollectionListTypeModel | undefined): CollectionListTypeModel => {
  if (
    listType === 'up-next' ||
    listType === 'wishlist' ||
    listType === 'tracking' ||
    listType === 'books' ||
    listType === 'music'
  )
    return listType;
  return 'library';
};

const addTagExists = (queryParts: QueryParts, tag: string, exists = true): void => {
  queryParts.where.push(`${exists ? '' : 'NOT '}EXISTS (
    SELECT 1 FROM collection_item_tags tag_filter
    WHERE tag_filter.item_id = collection_items.id AND unicode_lower(tag_filter.tag) = ?
  )`);
  queryParts.params.push(tag.toLowerCase());
};

const addGenreExists = (queryParts: QueryParts, genre: string): void => {
  queryParts.where.push(`EXISTS (
    SELECT 1 FROM collection_item_genres genre_filter
    WHERE genre_filter.item_id = collection_items.id AND unicode_lower(genre_filter.genre) = ?
  )`);
  queryParts.params.push(genre.toLowerCase());
};

// Status needs one matching tracker. Writes must also rule out a different saved identity on any other list.
export const trackingTwinId = (
  source: 'collection_items' | 'source',
  purpose: 'status' | 'mutation' = 'status'
): string => `(
  WITH viewer(username_hash) AS (VALUES (?)),
  identities(external_provider, external_item_id) AS (
    SELECT ${source}.external_provider, ${source}.external_item_id
    UNION ALL
    SELECT external_provider, external_item_id FROM external_item_identities
    WHERE username_hash = ${source}.username_hash AND canonical_item_id = ${source}.canonical_item_id
  ), matches AS (
    SELECT item.id, item.content_type, item.list_type, item.canonical_item_id
    FROM viewer JOIN collection_items item ON item.username_hash = viewer.username_hash
    WHERE item.canonical_item_id = ${source}.canonical_item_id
    UNION
    SELECT item.id, item.content_type, item.list_type, item.canonical_item_id
    FROM identities CROSS JOIN viewer
    JOIN collection_items item ON item.username_hash = viewer.username_hash
      AND item.external_provider = identities.external_provider AND item.external_item_id = identities.external_item_id
    UNION
    SELECT item.id, item.content_type, item.list_type, item.canonical_item_id
    FROM identities CROSS JOIN viewer
    JOIN external_item_identities recipient ON recipient.username_hash = viewer.username_hash
      AND recipient.external_provider = identities.external_provider AND recipient.external_item_id = identities.external_item_id
    JOIN collection_items item ON item.username_hash = viewer.username_hash
      AND item.canonical_item_id = recipient.canonical_item_id
  )
  SELECT MIN(id) FROM matches WHERE list_type = 'tracking'
  HAVING COUNT(*) = 1 AND MIN(content_type) = ${source}.content_type
    ${
      purpose === 'mutation'
        ? `AND (SELECT COUNT(DISTINCT canonical_item_id) FROM (
      SELECT canonical_item_id FROM matches
      UNION ALL
      -- A legacy alias may point at a different item than the saved IMDb canonical it implies.
      SELECT item.canonical_item_id FROM identities CROSS JOIN viewer
      JOIN collection_items item ON item.username_hash = viewer.username_hash
        AND item.canonical_item_id = 'imdb:' || LOWER(identities.external_item_id)
      WHERE LOWER(identities.external_item_id) GLOB 'tt[0-9]*'
        AND SUBSTR(identities.external_item_id, 3) NOT GLOB '*[^0-9]*'
    )) <= 1`
        : ''
    }
)`;

export const watchedCondition = (source: 'collection_items' | 'source'): string => `EXISTS (
  SELECT 1 FROM collection_items twin
  LEFT JOIN collection_item_tracker_state tracker_state ON tracker_state.item_id = twin.id
  WHERE twin.id = ${trackingTwinId(source)}
    AND (twin.content_type = 'series' OR tracker_state.completed_at IS NOT NULL)
)`;

export const canonicalOrExactIdentityMatch = (alias: string): string => `(
  (${alias}.canonical_item_id IS NOT NULL AND ${alias}.canonical_item_id = collection_items.canonical_item_id)
  OR (
    COALESCE(${alias}.external_provider, '${DEFAULT_EXTERNAL_METADATA_PROVIDER}') = COALESCE(collection_items.external_provider, '${DEFAULT_EXTERNAL_METADATA_PROVIDER}')
    AND ${alias}.external_item_id = collection_items.external_item_id
  )
)`;

const pushJsonArrayInCondition = (
  conditions: string[],
  queryParts: QueryParts,
  columnExpression: string,
  values: string[]
): void => {
  if (!values.length) return;
  conditions.push(`${columnExpression} IN (SELECT value FROM json_each(?))`);
  queryParts.params.push(JSON.stringify(values));
};

const addMatchedIdentityFilter = (
  queryParts: QueryParts,
  matchedIdentities: ExternalItemIdentityModel[] | undefined,
  matchedCanonicalItemRanks: CanonicalItemRank[] | undefined
): void => {
  const conditions: string[] = [];
  const uniqueCanonicalItemIds = [
    ...new Set((matchedCanonicalItemRanks ?? []).map(({ canonicalItemId }) => canonicalItemId)),
  ];
  pushJsonArrayInCondition(conditions, queryParts, 'collection_items.canonical_item_id', uniqueCanonicalItemIds);

  const identitiesBySource = new Map<string, string[]>();
  for (const identity of matchedIdentities ?? []) {
    const sourceIds = identitiesBySource.get(identity.source) ?? [];
    sourceIds.push(identity.id);
    identitiesBySource.set(identity.source, sourceIds);
  }

  for (const [source, sourceIds] of identitiesBySource) {
    const uniqueSourceIds = [...new Set(sourceIds)];
    const sourceIdsJson = JSON.stringify(uniqueSourceIds);
    conditions.push(`(
      (collection_items.external_provider = ?
        AND collection_items.external_item_id IN (SELECT value FROM json_each(?)))
      OR EXISTS (
        SELECT 1 FROM external_item_identities matched_identity
        WHERE matched_identity.username_hash = collection_items.username_hash
          AND matched_identity.canonical_item_id = collection_items.canonical_item_id
          AND matched_identity.external_provider = ?
          AND matched_identity.external_item_id IN (SELECT value FROM json_each(?))
      )
    )`);
    queryParts.params.push(source, sourceIdsJson, source, sourceIdsJson);
  }

  if (conditions.length) queryParts.where.push(`(${conditions.join(' OR ')})`);
};

const addSearchFilter = (queryParts: QueryParts, search: string): void => {
  const lowerSearch = search.trim().toLowerCase();
  if (!lowerSearch) return;

  // JSON searches can exceed SQLite's 50,000-byte LIKE pattern limit. All terms are literal substrings.
  queryParts.where.push(`(
    instr(collection_items.title_lower, ?) > 0
    OR instr(unicode_lower(collection_items.external_item_id), ?) > 0
    OR instr(unicode_lower(collection_items.year), ?) > 0
    OR instr(unicode_lower(collection_items.contributors), ?) > 0
    OR instr(unicode_lower(collection_items.description), ?) > 0
    OR EXISTS (
      SELECT 1 FROM external_item_identities search_identities
      WHERE search_identities.username_hash = collection_items.username_hash
        AND search_identities.canonical_item_id = collection_items.canonical_item_id
        AND instr(unicode_lower(search_identities.external_item_id), ?) > 0
    )
    OR EXISTS (
      SELECT 1 FROM collection_item_external_ratings search_ratings
      WHERE search_ratings.item_id = collection_items.id
        AND instr(unicode_lower(search_ratings.value), ?) > 0
    )
    OR EXISTS (
      SELECT 1 FROM collection_item_tags search_tags
      WHERE search_tags.item_id = collection_items.id AND instr(unicode_lower(search_tags.tag), ?) > 0
    )
    OR EXISTS (
      SELECT 1 FROM collection_item_genres search_genres
      WHERE search_genres.item_id = collection_items.id AND instr(unicode_lower(search_genres.genre), ?) > 0
    )
  )`);
  queryParts.params.push(...Array<string>(9).fill(lowerSearch));
};

export const buildReadableItemScope = (
  viewerUsernameHash: string,
  filters: CollectionItemFiltersApiModel | undefined,
  foldCatalogIntoLibrary = true
): QueryParts => {
  const listType = normalizeListType(filters?.listType);
  const sharedFilter = filters?.shared;
  const includeMine = sharedFilter !== 'shared';
  const includeShared = sharedFilter !== 'mine';
  const typeFilter = parseType(filters?.type);

  const itemClauses: string[] = [];
  const params: Array<string | number> = [];

  if (listType === 'library' && foldCatalogIntoLibrary) {
    if (typeFilter === 'book') {
      itemClauses.push(`collection_items.list_type = 'books' AND collection_items.content_type = 'book'`);
    } else if (typeFilter === 'album') {
      itemClauses.push(`collection_items.list_type = 'music' AND collection_items.content_type = 'album'`);
    } else if (typeFilter === 'movie' || typeFilter === 'series') {
      itemClauses.push(`collection_items.list_type = 'library' AND collection_items.content_type = ?`);
      params.push(typeFilter);
    } else {
      itemClauses.push(`(
        collection_items.list_type = 'library'
        OR (collection_items.list_type = 'books' AND collection_items.content_type = 'book')
        OR (collection_items.list_type = 'music' AND collection_items.content_type = 'album')
      )`);
    }
  } else {
    itemClauses.push('collection_items.list_type = ?');
    params.push(listType);
    if (typeFilter) {
      itemClauses.push('collection_items.content_type = ?');
      params.push(typeFilter);
    }
  }

  const readableGrantExists = `EXISTS (
    SELECT 1 FROM user_share_grants readable_grant
    WHERE readable_grant.shared_with_username_hash = ?
      AND readable_grant.owner_username_hash = collection_items.username_hash
      AND readable_grant.list_type = collection_items.list_type
       AND readable_grant.content_type = collection_items.content_type
       AND readable_grant.can_read = 1
       AND (
         readable_grant.scope_mode = 'all'
         OR EXISTS (
           SELECT 1 FROM user_share_item_selections readable_selection
           WHERE readable_selection.owner_username_hash = collection_items.username_hash
             AND readable_selection.shared_with_username_hash = ?
             AND readable_selection.collection_item_id = collection_items.id
         )
       )
  )`;
  const readableOwnerHashes = `SELECT candidate_grant.owner_username_hash
    FROM user_share_grants candidate_grant
    WHERE candidate_grant.shared_with_username_hash = ?
      AND candidate_grant.can_read = 1`;
  if (includeMine && includeShared) {
    itemClauses.push(`collection_items.username_hash IN (
      SELECT ?
      UNION
      ${readableOwnerHashes}
    )`);
    itemClauses.push(`(collection_items.username_hash = ? OR ${readableGrantExists})`);
    params.push(viewerUsernameHash, viewerUsernameHash, viewerUsernameHash, viewerUsernameHash, viewerUsernameHash);
  } else if (includeMine) {
    itemClauses.push('collection_items.username_hash = ?');
    params.push(viewerUsernameHash);
  } else {
    itemClauses.push(`collection_items.username_hash IN (${readableOwnerHashes})`);
    itemClauses.push(readableGrantExists);
    params.push(viewerUsernameHash, viewerUsernameHash, viewerUsernameHash);
  }

  return {
    where: itemClauses,
    params,
  };
};

const addFilters = (
  queryParts: QueryParts,
  filters: CollectionItemFiltersApiModel | undefined,
  viewerUsernameHash?: string
): void => {
  if (!filters) return;

  const listType = normalizeListType(filters.listType);
  const tags = (filters.tags ?? []).map((tag) => tag.trim()).filter(Boolean);

  addSearchFilter(queryParts, filters.search ?? '');

  if (filters.watched !== undefined && viewerUsernameHash && listType !== 'tracking') {
    queryParts.where.push(`${filters.watched ? '' : 'NOT '}${watchedCondition('collection_items')}`);
    queryParts.params.push(viewerUsernameHash);
  }
  if (filters.completed === true)
    queryParts.where.push(
      'EXISTS (SELECT 1 FROM collection_item_tracker_state WHERE item_id = collection_items.id AND completed_at IS NOT NULL)'
    );
  if (filters.completed === false)
    queryParts.where.push(
      'NOT EXISTS (SELECT 1 FROM collection_item_tracker_state WHERE item_id = collection_items.id AND completed_at IS NOT NULL)'
    );
  if (filters.favorite === true) queryParts.where.push('collection_items.favorite = 1');
  if (filters.favorite === false) queryParts.where.push('collection_items.favorite = 0');

  for (const genre of filters.genres ?? []) {
    const normalizedGenre = genre.trim();
    if (normalizedGenre) addGenreExists(queryParts, normalizedGenre);
  }

  const tagMode: CollectionItemTagMode = filters.tagMode ?? 'any';
  if (tags.length === 1 || tagMode === 'all') {
    for (const tag of tags) addTagExists(queryParts, tag);
  } else if (tags.length > 1) {
    queryParts.where.push(`EXISTS (
      SELECT 1 FROM collection_item_tags any_tag_filter
      WHERE any_tag_filter.item_id = collection_items.id
      AND unicode_lower(any_tag_filter.tag) IN (${tags.map(() => '?').join(', ')})
    )`);
    queryParts.params.push(...tags.map((tag) => tag.toLowerCase()));
  }
};

export const buildItemWhere = (
  viewerUsernameHash: string,
  filters: CollectionItemFiltersApiModel | undefined,
  matchedIdentities?: ExternalItemIdentityModel[],
  matchedCanonicalItemRanks?: CanonicalItemRank[]
): QueryParts => {
  if (filters?.activityStatus && filters.activityYear !== undefined) {
    const activity = buildActivityWhere(viewerUsernameHash, filters);
    addMatchedIdentityFilter(activity, matchedIdentities, matchedCanonicalItemRanks);
    return activity;
  }
  const ownership = buildReadableItemScope(viewerUsernameHash, filters);
  const queryParts: QueryParts = {
    where: [...ownership.where],
    params: [...ownership.params],
  };
  addFilters(queryParts, filters, viewerUsernameHash);
  addMatchedIdentityFilter(queryParts, matchedIdentities, matchedCanonicalItemRanks);

  return queryParts;
};

export const buildActivityWhere = (viewerUsernameHash: string, filters: CollectionItemFiltersApiModel): QueryParts => {
  const queryParts: QueryParts = {
    where: ['collection_items.username_hash = ?'],
    params: [viewerUsernameHash],
  };
  if (filters.type) {
    queryParts.where.push('collection_items.content_type = ?');
    queryParts.params.push(filters.type);
  }
  if (filters.activityStatus === 'planned') {
    queryParts.where.push('collection_items.planned_year = ?');
    queryParts.params.push(filters.activityYear!);
    addFilters(queryParts, filters, viewerUsernameHash);
    const earlierWhere = queryParts.where.join(' AND ').replaceAll('collection_items.', 'earlier_plan.');
    const earlierParams = [...queryParts.params];
    queryParts.where.push(`NOT EXISTS (
      SELECT 1 FROM collection_items earlier_plan
      WHERE ${earlierWhere}
        AND earlier_plan.content_type = collection_items.content_type
        AND earlier_plan.planned_year = collection_items.planned_year
        AND ${canonicalOrExactIdentityMatch('earlier_plan')}
        AND earlier_plan.id < collection_items.id
    )`);
    queryParts.params.push(...earlierParams);
  } else {
    queryParts.where.push("collection_items.list_type = 'tracking'");
    if (filters.activityStatus === 'inProgress') {
      queryParts.where.push(`EXISTS (
        SELECT 1 FROM collection_item_tracker_state activity_state
        WHERE activity_state.item_id = collection_items.id AND activity_state.completed_at IS NULL
          AND (collection_items.content_type = 'series' OR COALESCE(activity_state.progress_current, 0) > 0)
      )`);
    } else {
      const year = filters.activityYear!;
      const month = filters.activityMonth;
      const start = month === undefined ? `${year}-01-01` : `${year}-${`${month}`.padStart(2, '0')}-01`;
      // A lexical year-end boundary also supports year 9999 without constructing a five-digit year.
      const end =
        month === undefined || month === 12 ? `${year}-12-32` : `${year}-${`${month + 1}`.padStart(2, '0')}-01`;
      queryParts.where.push(`EXISTS (
        SELECT 1 FROM collection_item_tracker_state activity_state
        WHERE activity_state.item_id = collection_items.id
          AND activity_state.completed_at >= ? AND activity_state.completed_at < ?
      )`);
      queryParts.params.push(start, end);
    }
  }
  if (filters.activityStatus !== 'planned') addFilters(queryParts, filters, viewerUsernameHash);
  return queryParts;
};
