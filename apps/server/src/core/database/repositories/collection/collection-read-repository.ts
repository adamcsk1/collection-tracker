import {
  CollectionItemApiModel,
  CollectionItemContentTypeModel,
  CollectionListTypeModel,
  CollectionItemsPageModel,
} from '@shared/models/api-model';
import Database from 'better-sqlite3';
import { ExternalItemIdentityModel } from '@shared/models/external-metadata-provider-model';
import { resolveCanonicalItemId, resolveCanonicalItemIds } from '../external-item-identity-repository';
import { ExternalIdentityRow } from '../external-item-identity-model';
import { toApiItem } from './collection-mapper';
import {
  buildItemWhere,
  buildReadableItemScope,
  normalizeLimit,
  normalizeListType,
  trackingTwinId,
} from './collection-query';
import { createCollectionFilterHash, decodeCursor, encodeCursor } from '../../../utils/cursor-util';
import {
  AiSearchCollectionItem,
  CollectionItemOrderOptions,
  CollectionItemQueryOptions,
  CollectionItemRow,
  MetadataRefreshTarget,
  collectionItemProjection,
} from './collection-model';

const stringifySearchValue = (value: unknown): string => `${value ?? ''}`.replace(/\s+/g, ' ').trim();

const buildCollectionOrderBy = ({
  orderBy = 'createdAt',
  orderDirection = 'desc',
}: CollectionItemOrderOptions): string => {
  const directionSql = orderDirection === 'asc' ? 'ASC' : 'DESC';
  if (orderBy === 'alphabet') return `title_lower ${directionSql}, id ${directionSql}`;
  return `created_at ${directionSql}, id ${directionSql}`;
};

const EPISODE_COUNT_IN_CHUNK_SIZE = 400;

const getIdentityKey = (source: string, id: string): string => `${source}\u0000${id}`;

const getAliasAssociationKey = (usernameHash: string, canonicalItemId: string): string =>
  `${usernameHash}\u0000${canonicalItemId}`;

const loadMatchedAliasRanks = (
  db: Database.Database,
  rows: CollectionItemRow[],
  matchedIdentities: ExternalItemIdentityModel[],
  rankByIdentity: Map<string, number>
): Map<string, number> => {
  const rankByAliasAssociation = new Map<string, number>();
  const ownerUsernameHashes = [...new Set(rows.map((row) => row.username_hash))];
  const readableAssociations = new Set(
    rows.flatMap((row) =>
      row.canonical_item_id ? [getAliasAssociationKey(row.username_hash, row.canonical_item_id)] : []
    )
  );
  const identityIdsBySource = new Map<string, Set<string>>();

  for (const identity of matchedIdentities) {
    const identityIds = identityIdsBySource.get(identity.source) ?? new Set<string>();
    identityIds.add(identity.id);
    identityIdsBySource.set(identity.source, identityIds);
  }

  if (!ownerUsernameHashes.length) return rankByAliasAssociation;

  const ownerUsernameHashesJson = JSON.stringify(ownerUsernameHashes);
  for (const [source, identityIdSet] of identityIdsBySource) {
    const aliasRows = db
      .prepare(
        `SELECT username_hash, canonical_item_id, external_provider, external_item_id, source_confidence
         FROM external_item_identities
         WHERE username_hash IN (SELECT value FROM json_each(?))
           AND external_provider = ?
           AND external_item_id IN (SELECT value FROM json_each(?))`
      )
      .all(ownerUsernameHashesJson, source, JSON.stringify([...identityIdSet])) as ExternalIdentityRow[];

    for (const aliasRow of aliasRows) {
      const associationKey = getAliasAssociationKey(aliasRow.username_hash, aliasRow.canonical_item_id);
      if (!readableAssociations.has(associationKey)) continue;
      const rank = rankByIdentity.get(getIdentityKey(aliasRow.external_provider, aliasRow.external_item_id));
      if (rank === undefined) continue;
      rankByAliasAssociation.set(associationKey, Math.min(rankByAliasAssociation.get(associationKey) ?? rank, rank));
    }
  }

  return rankByAliasAssociation;
};

const loadTrackingEpisodeCounts = (
  db: Database.Database,
  itemIds: number[]
): Map<number, { completedEpisodes: number; totalEpisodes: number }> => {
  const countsByItemId = new Map<number, { completedEpisodes: number; totalEpisodes: number }>();
  if (!itemIds.length) return countsByItemId;

  for (const itemId of itemIds) {
    countsByItemId.set(itemId, { completedEpisodes: 0, totalEpisodes: 0 });
  }

  for (let itemIndex = 0; itemIndex < itemIds.length; itemIndex += EPISODE_COUNT_IN_CHUNK_SIZE) {
    const chunk = itemIds.slice(itemIndex, itemIndex + EPISODE_COUNT_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');

    const totalRows = db
      .prepare(
        `SELECT item_id AS itemId, COALESCE(SUM(episodes), 0) AS total
         FROM series_tracking_seasons
         WHERE item_id IN (${placeholders})
         GROUP BY item_id`
      )
      .all(...chunk) as Array<{ itemId: number; total: number }>;

    for (const row of totalRows) {
      const current = countsByItemId.get(row.itemId) ?? { completedEpisodes: 0, totalEpisodes: 0 };
      current.totalEpisodes = Number(row.total) || 0;
      countsByItemId.set(row.itemId, current);
    }

    const watchedRows = db
      .prepare(
        `SELECT item_id AS itemId, COUNT(*) AS count
         FROM series_completed_episodes
         WHERE item_id IN (${placeholders})
         GROUP BY item_id`
      )
      .all(...chunk) as Array<{ itemId: number; count: number }>;

    for (const row of watchedRows) {
      const current = countsByItemId.get(row.itemId) ?? { completedEpisodes: 0, totalEpisodes: 0 };
      current.completedEpisodes = Number(row.count) || 0;
      countsByItemId.set(row.itemId, current);
    }
  }

  return countsByItemId;
};

const toAiSearchItem = (
  db: Database.Database,
  row: CollectionItemRow,
  episodeCountsByItemId?: Map<number, { completedEpisodes: number; totalEpisodes: number }>
): AiSearchCollectionItem => {
  const apiItem = toApiItem(db, row);
  let completed: boolean | null = null;
  let watchStatus: AiSearchCollectionItem['watchStatus'] = 'not-applicable';
  let completedEpisodes: number | null = null;
  let totalEpisodes: number | null = null;
  let progressPercent: number | null = null;

  if (apiItem.listType === 'tracking') {
    completed = apiItem.watchedAt !== null;
    if (apiItem.contentType === 'movie') {
      watchStatus = completed ? 'watched' : 'unwatched';
      progressPercent = completed ? 100 : 0;
    } else if (apiItem.contentType === 'book' || apiItem.contentType === 'album') {
      watchStatus = completed ? 'completed' : 'unfinished';
      const progressCurrent = apiItem.progressCurrent;
      const progressTotal = apiItem.progressTotal;
      progressPercent =
        progressTotal != null && progressTotal > 0 && progressCurrent != null
          ? Math.min(100, Math.round((progressCurrent / progressTotal) * 100))
          : completed
            ? 100
            : 0;
    } else {
      watchStatus = completed ? 'completed' : 'unfinished';
      const episodeCounts = episodeCountsByItemId?.get(row.id) ?? { completedEpisodes: 0, totalEpisodes: 0 };
      completedEpisodes = episodeCounts.completedEpisodes;
      totalEpisodes = episodeCounts.totalEpisodes;
      progressPercent =
        totalEpisodes > 0 ? Math.min(100, Math.round((completedEpisodes / totalEpisodes) * 100)) : completed ? 100 : 0;
    }
  }

  const fields = [
    apiItem.title,
    apiItem.contentType,
    apiItem.favorite,
    apiItem.listType,
    apiItem.watchedAt,
    completed,
    watchStatus,
    completedEpisodes,
    totalEpisodes,
    progressPercent,
    apiItem.year,
    apiItem.genre.join(', '),
    apiItem.tags.join(', '),
    apiItem.rate,
    apiItem.rottenTomatoesRate,
    apiItem.metacriticRate,
    apiItem.userRate,
    apiItem.actors,
    apiItem.plot,
  ].map(stringifySearchValue);

  return {
    ...apiItem,
    itemId: row.id,
    completed,
    watchStatus,
    completedEpisodes,
    totalEpisodes,
    progressPercent,
    aiSearchContentHash: JSON.stringify(fields),
    aiSearchText: fields.filter((value) => value !== '').join('\n'),
  };
};

export const findMetadataRefreshTargets = (
  db: Database.Database,
  ownerHash: string,
  sharedLibraryItemIds?: readonly number[],
  excludeContentType?: CollectionItemContentTypeModel
): MetadataRefreshTarget[] =>
  db
    .prepare(
      `SELECT id, list_type, content_hash, tracking_revision FROM collection_items
       WHERE username_hash = ?
         ${sharedLibraryItemIds ? "AND list_type = 'library' AND id IN (SELECT value FROM json_each(?))" : ''}
         ${excludeContentType ? 'AND content_type <> ?' : ''}
       ORDER BY created_at DESC, id DESC`
    )
    .all(
      ownerHash,
      ...(sharedLibraryItemIds ? [JSON.stringify(sharedLibraryItemIds)] : []),
      ...(excludeContentType ? [excludeContentType] : [])
    ) as MetadataRefreshTarget[];

// Keep only row versions in memory between batches, without holding a SQLite cursor across network calls.
export const findMetadataRefreshBatch = (
  db: Database.Database,
  targets: MetadataRefreshTarget[]
): CollectionItemRow[] =>
  db
    .prepare(
      `SELECT ${collectionItemProjection()} FROM json_each(?) target
       JOIN collection_items ON collection_items.id = target.value ->> 'id'
         AND list_type = target.value ->> 'list_type'
         AND content_hash = target.value ->> 'content_hash'
         AND tracking_revision = target.value ->> 'tracking_revision'
       ORDER BY target.key`
    )
    .all(JSON.stringify(targets)) as CollectionItemRow[];

export const searchCollectionItems = (
  db: Database.Database,
  viewerUsernameHash: string,
  options: CollectionItemQueryOptions
): CollectionItemsPageModel => {
  const limit = normalizeLimit(options.limit);
  const queryParts = buildItemWhere(
    viewerUsernameHash,
    options.filters,
    options.matchedIdentities,
    options.matchedCanonicalItemRanks
  );
  const baseWhereSql = queryParts.where.join(' AND ');
  const orderBySql = buildCollectionOrderBy({
    orderBy: options.filters?.orderBy,
    orderDirection: options.filters?.orderDirection,
  });
  const filterHash = createCollectionFilterHash(viewerUsernameHash, options.filters, options.matchedIdentities);
  const matchedCursor =
    options.matchedIdentities !== undefined && options.cursor
      ? decodeCursor(options.cursor, 'matches', filterHash)
      : null;

  if (options.matchedIdentities?.length === 0) {
    return { items: [], page: { limit, hasMore: false, nextCursor: null } };
  }

  if (options.matchedIdentities?.length) {
    const rows = db
      .prepare(
        `SELECT ${collectionItemProjection()}
         FROM collection_items
         WHERE ${baseWhereSql}`
      )
      .all(...queryParts.params) as CollectionItemRow[];
    const rankByCanonicalItemId = new Map(
      (options.matchedCanonicalItemRanks ?? []).map(({ canonicalItemId, rank }) => [canonicalItemId, rank])
    );
    const rankByIdentity = new Map<string, number>();
    for (const [rank, identity] of options.matchedIdentities.entries()) {
      const identityKey = getIdentityKey(identity.source, identity.id);
      if (!rankByIdentity.has(identityKey)) rankByIdentity.set(identityKey, rank);
    }
    const rankByAliasAssociation = loadMatchedAliasRanks(db, rows, options.matchedIdentities, rankByIdentity);
    const getRank = (row: CollectionItemRow): number =>
      Math.min(
        row.canonical_item_id
          ? (rankByCanonicalItemId.get(row.canonical_item_id) ?? Number.POSITIVE_INFINITY)
          : Number.POSITIVE_INFINITY,
        rankByIdentity.get(getIdentityKey(row.external_provider, row.external_item_id ?? row.imdb_id ?? '')) ??
          Number.POSITIVE_INFINITY,
        row.imdb_id
          ? (rankByIdentity.get(getIdentityKey('imdb', row.imdb_id)) ?? Number.POSITIVE_INFINITY)
          : Number.POSITIVE_INFINITY,
        row.canonical_item_id
          ? (rankByAliasAssociation.get(getAliasAssociationKey(row.username_hash, row.canonical_item_id)) ??
              Number.POSITIVE_INFINITY)
          : Number.POSITIVE_INFINITY
      );
    const rankedRows = rows
      .map((row) => ({ row, rank: getRank(row) }))
      .sort((firstItem, secondItem) =>
        firstItem.rank === secondItem.rank ? firstItem.row.id - secondItem.row.id : firstItem.rank - secondItem.rank
      );
    const pagedRows = rankedRows
      .filter(
        ({ row, rank }) =>
          !matchedCursor || rank > matchedCursor.rank || (rank === matchedCursor.rank && row.id > matchedCursor.rowId)
      )
      .slice(0, limit + 1);
    const hasMore = pagedRows.length > limit;
    const visibleRows = pagedRows.slice(0, limit);
    const lastVisibleRow = visibleRows.at(-1);
    const items = visibleRows.map(({ row }) => toApiItem(db, row, viewerUsernameHash));

    return {
      items,
      page:
        hasMore && lastVisibleRow
          ? {
              limit,
              hasMore: true,
              nextCursor: encodeCursor({
                version: 1,
                kind: 'matches',
                rank: lastVisibleRow.rank,
                rowId: lastVisibleRow.row.id,
                filterHash,
              }),
            }
          : { limit, hasMore: false, nextCursor: null },
    };
  }

  const orderBy = options.filters?.orderBy ?? 'createdAt';
  const orderDirection = options.filters?.orderDirection ?? 'desc';
  const sortColumn = orderBy === 'alphabet' ? 'title_lower' : 'created_at';
  const cursor = options.cursor ? decodeCursor(options.cursor, 'collection', filterHash) : null;
  if (cursor) {
    const comparison = orderDirection === 'asc' ? '>' : '<';
    queryParts.where.push(`id != ? AND (${sortColumn} ${comparison} ? OR (${sortColumn} = ? AND id ${comparison} ?))`);
    queryParts.params.push(cursor.rowId, cursor.sortValue, cursor.sortValue, cursor.rowId);
  }
  const whereSql = queryParts.where.join(' AND ');
  const pagedLimit = limit + 1;
  const rows = db
    .prepare(
      `SELECT ${collectionItemProjection()}
       FROM collection_items
       WHERE ${whereSql}
       ORDER BY ${orderBySql}
       LIMIT ?`
    )
    .all(...queryParts.params, pagedLimit) as CollectionItemRow[];

  const hasMore = rows.length > limit;
  const visibleRows = rows.slice(0, limit);
  const lastRow = visibleRows.at(-1);
  return {
    items: visibleRows.map((row) => toApiItem(db, row, viewerUsernameHash)),
    page:
      hasMore && lastRow
        ? {
            limit,
            hasMore: true,
            nextCursor: encodeCursor({
              version: 1,
              kind: 'collection',
              sortValue: orderBy === 'alphabet' ? lastRow.title_lower : lastRow.created_at,
              rowId: lastRow.id,
              filterHash,
            }),
          }
        : { limit, hasMore: false, nextCursor: null },
  };
};

export const collectionCanonicalItemExists = (
  db: Database.Database,
  usernameHashes: string[],
  canonicalItemId: string
): boolean => {
  const row = db
    .prepare(
      `SELECT 1 FROM collection_items WHERE username_hash IN (${usernameHashes.map(() => '?').join(', ')}) AND canonical_item_id = ? LIMIT 1`
    )
    .get(...usernameHashes, canonicalItemId);
  return !!row;
};

// Aliases belong to the whole account, even when the new item is going into an empty list.
export const hasConflictingCanonicalItems = (
  db: Database.Database,
  usernameHash: string,
  canonicalItemIds: string[]
): boolean =>
  canonicalItemIds.length > 1 &&
  !!db
    .prepare(
      `SELECT DISTINCT canonical_item_id FROM collection_items
       WHERE username_hash = ? AND canonical_item_id IN (SELECT value FROM json_each(?))
       LIMIT 1 OFFSET 1`
    )
    .get(usernameHash, JSON.stringify(canonicalItemIds));

export const findCollectionItemsForPrompt = (
  db: Database.Database,
  usernameHashes: string[]
): CollectionItemApiModel[] => {
  const rows = db
    .prepare(
      `SELECT ${collectionItemProjection()}
        FROM collection_items
        WHERE username_hash IN (${usernameHashes.map(() => '?').join(', ')})
         AND list_type = ?
        ORDER BY created_at DESC, id DESC`
    )
    .all(...usernameHashes, 'library') as CollectionItemRow[];

  return rows.reduce<CollectionItemApiModel[]>((items, row) => {
    const apiItem = toApiItem(db, row);
    items.push(apiItem);
    return items;
  }, []);
};

export const findCollectionItemsForAiSearch = (
  db: Database.Database,
  viewerUsernameHash: string,
  listType: CollectionListTypeModel = 'library'
): AiSearchCollectionItem[] => {
  const scope = buildReadableItemScope(viewerUsernameHash, { listType });
  const rows = db
    .prepare(
      `SELECT ${collectionItemProjection()}
       FROM collection_items
       WHERE ${scope.where.join(' AND ')}
       ORDER BY created_at DESC, id DESC`
    )
    .all(...scope.params) as CollectionItemRow[];

  const watchingItemIds =
    listType === 'tracking'
      ? rows.map((row) => row.id)
      : rows.filter((row) => row.list_type === 'tracking').map((row) => row.id);
  const episodeCountsByItemId = loadTrackingEpisodeCounts(db, watchingItemIds);

  return rows.reduce<AiSearchCollectionItem[]>((items, row) => {
    items.push(toAiSearchItem(db, row, episodeCountsByItemId));
    return items;
  }, []);
};

export const findRandomCollectionItem = (
  db: Database.Database,
  viewerUsernameHash: string
): CollectionItemApiModel | undefined => {
  const scope = buildReadableItemScope(viewerUsernameHash, { listType: 'library' }, false);
  const row = db
    .prepare(
      `SELECT ${collectionItemProjection()} FROM collection_items
        WHERE ${scope.where.join(' AND ')}
        ORDER BY RANDOM() LIMIT 1`
    )
    .get(...scope.params) as CollectionItemRow | undefined;

  return row ? toApiItem(db, row, viewerUsernameHash) : undefined;
};

export const ownershipListFor = (contentType: CollectionItemContentTypeModel): CollectionListTypeModel =>
  contentType === 'book' ? 'books' : contentType === 'album' ? 'music' : 'library';

export const findTrackingCopiesForSources = (
  db: Database.Database,
  usernameHash: string,
  sourceOwnerHash: string,
  contentType: CollectionItemContentTypeModel,
  sourceItemIds?: readonly number[]
): CollectionItemRow[] => {
  const listType = ownershipListFor(contentType);
  return db
    .prepare(
      `SELECT ${collectionItemProjection()} FROM collection_items
       WHERE id IN (
         SELECT ${trackingTwinId('source', 'mutation')} FROM collection_items source
         WHERE source.username_hash = ? AND source.list_type = ? AND source.content_type = ?
           ${sourceItemIds ? 'AND source.id IN (SELECT value FROM json_each(?))' : ''}
       )
       ORDER BY id`
    )
    .all(
      usernameHash,
      sourceOwnerHash,
      listType,
      contentType,
      ...(sourceItemIds ? [JSON.stringify(sourceItemIds)] : [])
    ) as CollectionItemRow[];
};

export const findCollectionItemByImdbId = (
  db: Database.Database,
  usernameHash: string,
  imdbId: string,
  listType: CollectionListTypeModel = 'library'
): CollectionItemRow | undefined => {
  return db
    .prepare(
      `SELECT ${collectionItemProjection()}
       FROM collection_items
       WHERE username_hash = ?
         AND list_type = ?
         AND (
           (external_provider = 'imdb' AND external_item_id = ?)
           OR EXISTS (
             SELECT 1 FROM external_item_identities imdb_identity
             WHERE imdb_identity.username_hash = collection_items.username_hash
               AND imdb_identity.canonical_item_id = collection_items.canonical_item_id
               AND imdb_identity.external_provider = 'imdb'
               AND imdb_identity.external_item_id = ?
           )
         )`
    )
    .get(usernameHash, normalizeListType(listType), imdbId, imdbId) as CollectionItemRow | undefined;
};

export const findCollectionItemByExternalId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string,
  listType: CollectionListTypeModel = 'library'
): CollectionItemRow | undefined => {
  return db
    .prepare(
      `SELECT ${collectionItemProjection()}
       FROM collection_items
       WHERE username_hash = ? AND external_provider = ? AND external_item_id = ? AND list_type = ?`
    )
    .get(usernameHash, externalProvider, externalItemId, normalizeListType(listType)) as CollectionItemRow | undefined;
};

export const findCollectionItemByCanonicalItemId = (
  db: Database.Database,
  usernameHash: string,
  canonicalItemId: string,
  listType: CollectionListTypeModel = 'library'
): CollectionItemRow | undefined => {
  return db
    .prepare(
      `SELECT ${collectionItemProjection()}
       FROM collection_items
       WHERE username_hash = ? AND canonical_item_id = ? AND list_type = ?`
    )
    .get(usernameHash, canonicalItemId, normalizeListType(listType)) as CollectionItemRow | undefined;
};

export const findCollectionItemByExternalIdOrCanonicalItemId = (
  db: Database.Database,
  usernameHash: string,
  externalProvider: string,
  externalItemId: string,
  listType: CollectionListTypeModel = 'library',
  externalIds?: ExternalItemIdentityModel[]
): CollectionItemRow | undefined => {
  const exactItem = findCollectionItemByExternalId(db, usernameHash, externalProvider, externalItemId, listType);
  if (exactItem) return exactItem;

  // Duplicate checks consider every creation candidate. Single-target mutations must not broaden their lookup.
  if (externalIds !== undefined) {
    const candidates = resolveCanonicalItemIds(db, usernameHash, externalProvider, externalItemId, externalIds);
    // CROSS JOIN keeps json_each on the outside so SQLite probes the canonical index once per candidate.
    return db
      .prepare(
        `SELECT ${collectionItemProjection()}
         FROM json_each(?) candidate CROSS JOIN collection_items
         WHERE username_hash = ? AND list_type = ? AND canonical_item_id = candidate.value
         ORDER BY candidate.key LIMIT 1`
      )
      .get(JSON.stringify(candidates), usernameHash, normalizeListType(listType)) as CollectionItemRow | undefined;
  }
  const canonicalItemId = resolveCanonicalItemId(db, usernameHash, externalProvider, externalItemId);
  return findCollectionItemByCanonicalItemId(db, usernameHash, canonicalItemId, listType);
};

export const findAllCollectionItemsByUser = (db: Database.Database, usernameHash: string): CollectionItemApiModel[] => {
  const rows = db
    .prepare(
      `SELECT ${collectionItemProjection()} FROM collection_items
       WHERE username_hash = ?
       ORDER BY created_at DESC, id DESC`
    )
    .all(usernameHash) as CollectionItemRow[];

  return rows.map((row) => toApiItem(db, row));
};
