import { isExternalMetadataProviderName } from '@shared/utils/external-metadata-provider-util';
import type Database from 'better-sqlite3';
import type { FastifyRequest } from 'fastify';
import {
  type CollectionItemRow,
  findCollectionItemByExternalId,
  findCollectionItemByExternalIdOrCanonicalItemId,
  findTrackingCopiesForSources,
  ownershipListFor,
} from '../database/repositories/collection';
import { getApiItemHash } from '../database/repositories/collection/collection-mapper';
import { canAccessShare } from '../database/repositories/share-repository';
import { clearCompletedBookTrackingItem } from '../database/repositories/tracking-book-repository';
import { clearCompletedTrackingItem } from '../database/repositories/tracking-movie-repository';
import { clearCompletedAlbumTrackingItem } from '../database/repositories/tracking-music-repository';
import { resolveCollectionOwner } from './collection-item-share-target-util';
import { isValidCollectionIdentity } from './collection-item-util';

// A dialog can stay open while either account changes its aliases or sharing permissions.
export const resolveTrackingSourceTarget = (
  db: Database.Database,
  request: Pick<FastifyRequest, 'usernameHash' | 'params' | 'query'>
): CollectionItemRow | 400 | 403 | 404 | 409 => {
  const { externalIdentitySource, externalIdentityId } = request.params as Record<string, string>;
  const query = (request.query ?? {}) as Record<string, unknown>;
  const { sourceOwnerShareCode, sourceExternalProvider, sourceExternalItemId, hash } = query;
  if (
    typeof hash !== 'string' ||
    !hash ||
    !isValidCollectionIdentity(externalIdentitySource, externalIdentityId) ||
    Object.keys(query).some(
      (key) => !['sourceOwnerShareCode', 'sourceExternalProvider', 'sourceExternalItemId', 'hash'].includes(key)
    ) ||
    typeof sourceExternalProvider !== 'string' ||
    !isExternalMetadataProviderName(sourceExternalProvider) ||
    typeof sourceExternalItemId !== 'string' ||
    !isValidCollectionIdentity(sourceExternalProvider, sourceExternalItemId)
  )
    return 400;

  const ownerHash = resolveCollectionOwner(db, request.usernameHash, sourceOwnerShareCode);
  if (typeof ownerHash === 'number') return ownerHash;
  const tracker = findCollectionItemByExternalIdOrCanonicalItemId(
    db,
    request.usernameHash,
    externalIdentitySource,
    externalIdentityId,
    'tracking'
  );
  if (!tracker) return 404;
  if (tracker.external_provider !== externalIdentitySource || tracker.external_item_id !== externalIdentityId)
    return 409;
  const listType = ownershipListFor(tracker.content_type);
  const source = findCollectionItemByExternalId(db, ownerHash, sourceExternalProvider, sourceExternalItemId, listType);
  if (!canAccessShare(db, request.usernameHash, ownerHash, listType, tracker.content_type, 'read', source?.id))
    return 403;
  if (!source || source.content_type !== tracker.content_type) return 404;
  const [match] = findTrackingCopiesForSources(db, request.usernameHash, ownerHash, tracker.content_type, [source.id]);
  return match?.id === tracker.id && getApiItemHash(tracker) === hash ? tracker : 409;
};

export const clearTrackingCompletion = (db: Database.Database, tracker: CollectionItemRow): 204 | 400 => {
  if (tracker.content_type === 'series') return 400;
  if (tracker.content_type === 'book') clearCompletedBookTrackingItem(db, tracker);
  else if (tracker.content_type === 'album') clearCompletedAlbumTrackingItem(db, tracker);
  else clearCompletedTrackingItem(db, tracker.username_hash, tracker);
  return 204;
};
