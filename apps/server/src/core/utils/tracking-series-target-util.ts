import type { CollectionItemApiModel, TrackingCompletedEpisodesApiResponseModel } from '@shared/models/api-model';
import type { SharePermission } from '@shared/models/share-grant-model';
import Database from 'better-sqlite3';
import type { FastifyRequest } from 'fastify';
import {
  findCollectionItemByExternalId,
  findCollectionItemByExternalIdOrCanonicalItemId,
  syncTrackingCompletedTagByExternalId,
} from '../database/repositories/collection';
import { getApiItemHash, toApiItem } from '../database/repositories/collection/collection-mapper';
import type { CollectionItemRow } from '../database/repositories/collection/collection-model';
import { markAllEpisodesCompletedByExternalId } from '../database/repositories/series-completed-episodes-repository';
import { canAccessShare } from '../database/repositories/share-repository';
import {
  findExactTrackingSeriesId,
  findTrackingSeasonsByExternalId,
  initializeTrackingSeasonsByExternalId,
} from '../database/repositories/tracking-season-repository';
import { tryFetchSeriesSeasonMetadata } from '../external-metadata/series-season-metadata';
import { resolveCollectionOwner } from './collection-item-share-target-util';
import { isValidCollectionIdentity } from './collection-item-util';
import type { TrackingSeriesTargetResult } from './tracking-series-target-model';

export const initializeCreatedTrackingSeries = async (
  database: Database.Database,
  accessorHash: string,
  ownerHash: string,
  created: CollectionItemApiModel
): Promise<CollectionItemApiModel> => {
  const { externalProvider, externalItemId } = created;
  const itemId = findExactTrackingSeriesId(database, ownerHash, externalProvider, externalItemId)!;
  const seasons = await tryFetchSeriesSeasonMetadata(externalProvider, externalItemId);
  if (
    !canAccessShare(database, accessorHash, ownerHash, 'tracking', 'series', 'create') ||
    !canAccessShare(database, accessorHash, ownerHash, 'tracking', 'series', 'read', itemId)
  )
    return created;
  initializeTrackingSeasonsByExternalId(
    database,
    ownerHash,
    externalProvider,
    externalItemId,
    itemId,
    created.hash,
    seasons
  );
  // Return the post-initialization revision, never the state of a replacement tracker.
  const current = findCollectionItemByExternalId(database, ownerHash, externalProvider, externalItemId, 'tracking');
  if (current?.id !== itemId || current.content_type !== 'series') return created;
  return toApiItem(database, current, accessorHash);
};

export const resolveTrackingSeriesTarget = (
  db: Database.Database,
  accessorHash: string,
  ownerShareCode: unknown,
  externalProvider: string,
  externalItemId: string,
  permission: SharePermission
): TrackingSeriesTargetResult => {
  if (!isValidCollectionIdentity(externalProvider, externalItemId)) return { status: 400 };
  const ownerHash = resolveCollectionOwner(db, accessorHash, ownerShareCode);
  if (typeof ownerHash === 'number') return { status: ownerHash };

  const item = findCollectionItemByExternalIdOrCanonicalItemId(
    db,
    ownerHash,
    externalProvider,
    externalItemId,
    'tracking'
  );
  if (!item || item.list_type !== 'tracking' || item.content_type !== 'series') return { status: 404 };

  if (!canAccessShare(db, accessorHash, ownerHash, item.list_type, item.content_type, permission, item.id)) {
    return { status: 403 };
  }

  return { status: 200, ownerHash, item };
};

export const updateTrackingSeries = <Result extends object>(
  db: Database.Database,
  request: Pick<FastifyRequest, 'usernameHash' | 'params' | 'query'>,
  hash: unknown,
  update: (ownerHash: string, provider: string, itemId: string) => Result | 400 | 409
): Result | number => {
  const { externalIdentitySource, externalIdentityId } = request.params as Record<string, string>;
  const { ownerShareCode } = (request.query ?? {}) as Record<string, unknown>;
  return db
    .transaction(() => {
      const target = resolveTrackingSeriesTarget(
        db,
        request.usernameHash,
        ownerShareCode,
        externalIdentitySource,
        externalIdentityId,
        'update'
      );
      if (target.status !== 200) return target.status;
      if (typeof hash !== 'string' || !hash) return 400;
      if (getApiItemHash(target.item) !== hash) return 409;
      return update(
        target.ownerHash,
        target.item.external_provider,
        target.item.external_item_id ?? externalIdentityId
      );
    })
    .immediate();
};

export const recheckTrackingSeriesUpdate = (
  db: Database.Database,
  accessorHash: string,
  original: CollectionItemRow,
  externalItemId: string,
  operation: 'initialize' | 'refresh'
): 200 | 403 | 404 | 409 => {
  const current = findCollectionItemByExternalId(
    db,
    original.username_hash,
    original.external_provider,
    externalItemId,
    'tracking'
  );
  if (current?.id !== original.id || current.content_type !== 'series') return 404;
  if (!canAccessShare(db, accessorHash, original.username_hash, 'tracking', 'series', 'update', original.id))
    return 403;
  if (current.progress_revision !== original.progress_revision) return 409;
  if (operation === 'refresh' && current.tracking_revision !== original.tracking_revision) return 409;
  return 200;
};

export const completeTrackingSeries = async (
  db: Database.Database,
  accessorHash: string,
  ownerShareCode: unknown,
  externalProvider: string,
  externalItemId: string
): Promise<TrackingCompletedEpisodesApiResponseModel | 400 | 403 | 404 | 409> => {
  const target = resolveTrackingSeriesTarget(
    db,
    accessorHash,
    ownerShareCode,
    externalProvider,
    externalItemId,
    'update'
  );
  if (target.status !== 200) return target.status;
  const original = target.item;
  const provider = original.external_provider;
  const itemId = original.external_item_id ?? original.imdb_id ?? externalItemId;
  const identity = [db, target.ownerHash, provider, itemId] as const;
  const saved = findTrackingSeasonsByExternalId(...identity);
  const fetched = saved.length ? undefined : await tryFetchSeriesSeasonMetadata(provider, itemId);

  return db
    .transaction((): TrackingCompletedEpisodesApiResponseModel | 400 | 403 | 404 | 409 => {
      const status = recheckTrackingSeriesUpdate(
        db,
        accessorHash,
        original,
        itemId,
        fetched ? 'initialize' : 'refresh'
      );
      if (status !== 200) return status;
      const seasons = fetched
        ? initializeTrackingSeasonsByExternalId(...identity, original.id, getApiItemHash(original), fetched)
        : saved;
      if (!seasons) return 409;
      if (!seasons.length) return 400;
      const completion = markAllEpisodesCompletedByExternalId(...identity, seasons);
      if (!completion) return 409;
      const { completedEpisodes } = completion;
      return {
        completedEpisodes,
        lastCompletedEpisode: completedEpisodes.at(-1) ?? null,
        item: syncTrackingCompletedTagByExternalId(...identity)!,
      };
    })
    .immediate();
};
