import { DEFAULT_EXTERNAL_METADATA_PROVIDER } from '@shared/constants/external-metadata-const';
import { isExternalMetadataProviderName } from '@shared/utils/external-metadata-provider-util';
import { CollectionItemApiModel } from '@shared/models/api-model';
import Database from 'better-sqlite3';
import { hashText } from '../../../crypto';
import { findExternalItemIdentitiesByCanonicalItemId } from '../external-item-identity-repository';
import { getUserShareCode } from '../user-repository';
import { CollectionItemRow } from './collection-model';
import { watchedCondition } from './collection-query';

const getItemRelations = (db: Database.Database, itemId: number): { genre: string[]; tags: string[] } => ({
  genre: (
    db.prepare('SELECT genre FROM collection_item_genres WHERE item_id = ? ORDER BY genre').all(itemId) as Array<{
      genre: string;
    }>
  ).map((row) => row.genre),
  tags: (
    db.prepare('SELECT tag FROM collection_item_tags WHERE item_id = ? ORDER BY tag').all(itemId) as Array<{
      tag: string;
    }>
  ).map((row) => row.tag),
});

const hasCompletedTrackingTwin = (
  db: Database.Database,
  row: CollectionItemRow,
  viewerUsernameHash: string
): boolean => {
  if (row.content_type === 'series') return false;
  if (row.list_type === 'tracking') return row.watched_at !== null;
  if (row.list_type !== 'library' && row.list_type !== 'books' && row.list_type !== 'music') return false;
  return Boolean(
    db
      .prepare(`SELECT 1 FROM collection_items source WHERE source.id = ? AND ${watchedCondition('source')}`)
      .get(row.id, viewerUsernameHash)
  );
};

export const getApiItemHash = (row: CollectionItemRow): string =>
  row.list_type === 'tracking' || row.tracking_revision > 0
    ? hashText(JSON.stringify([row.id, row.content_hash, row.tracking_revision]))
    : row.content_hash;

export const toApiItem = (
  db: Database.Database,
  row: CollectionItemRow,
  viewerUsernameHash = row.username_hash
): CollectionItemApiModel => {
  const relations = getItemRelations(db, row.id);
  const externalProvider = isExternalMetadataProviderName(row.external_provider)
    ? row.external_provider
    : DEFAULT_EXTERNAL_METADATA_PROVIDER;
  const item: CollectionItemApiModel = {
    image: row.image,
    title: row.title,
    genre: relations.genre,
    IMDbId: row.imdb_id ?? undefined,
    externalProvider,
    externalItemId: row.external_item_id ?? '',
    externalIds: row.canonical_item_id
      ? findExternalItemIdentitiesByCanonicalItemId(db, row.username_hash, row.canonical_item_id)
      : undefined,
    canonicalItemId: row.canonical_item_id ?? undefined,
    tags: relations.tags,
    year: row.year || null,
    ...(row.planned_year == null ? {} : { plannedYear: row.planned_year }),
    rate: row.rate,
    rottenTomatoesRate: row.rotten_tomatoes_rate ?? '',
    metacriticRate: row.metacritic_rate ?? '',
    userRate: row.user_rate,
    actors: row.actors,
    plot: row.plot,
    contentType: row.content_type,
    favorite: row.favorite === 1,
    titleLower: row.title_lower,
    hash: getApiItemHash(row),
    listType: row.list_type,
    watched: hasCompletedTrackingTwin(db, row, viewerUsernameHash),
    watchedAt: row.watched_at,
    progressCurrent: row.progress_current,
    progressTotal: row.progress_total,
    ownerShareCode: getUserShareCode(row.username_hash),
  };

  return item;
};
