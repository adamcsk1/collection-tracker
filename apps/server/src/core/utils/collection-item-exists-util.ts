import { MAX_COLLECTION_MATCHED_ITEM_IDENTITIES } from '@shared/constants/collection-matched-items-api-const';
import type { CollectionItemExistsApiResponseModel } from '@shared/models/api-model';
import { getDatabase } from '../database/database';
import { findCollectionItemByExternalIdOrCanonicalItemId } from '../database/repositories/collection';
import { getApiItemHash } from '../database/repositories/collection/collection-mapper';
import { canAccessShare } from '../database/repositories/share-repository';
import { resolveCollectionOwner } from './collection-item-share-target-util';
import { isValidCollectionIdentity } from './collection-item-util';
import { parseListType } from './query-parse-util';

export const checkCollectionItemExists = (
  viewerHash: string,
  input: Record<string, unknown>
): CollectionItemExistsApiResponseModel | 400 | 403 | 404 => {
  const { externalIdentitySource, externalIdentityId, externalIds = [], ownerShareCode } = input;
  const source = typeof externalIdentitySource === 'string' ? externalIdentitySource.trim() : '';
  const listType = input.listType === undefined ? 'library' : parseListType(input.listType);
  if (
    !listType ||
    typeof externalIdentityId !== 'string' ||
    !isValidCollectionIdentity(source, externalIdentityId) ||
    !Array.isArray(externalIds) ||
    externalIds.length > MAX_COLLECTION_MATCHED_ITEM_IDENTITIES ||
    externalIds.some((identity) => !isValidCollectionIdentity(identity?.source, identity?.id))
  )
    return 400;

  const db = getDatabase();
  const ownerHash = resolveCollectionOwner(db, viewerHash, ownerShareCode);
  if (typeof ownerHash === 'number') return ownerHash;

  const item = findCollectionItemByExternalIdOrCanonicalItemId(
    db,
    ownerHash,
    source,
    externalIdentityId.trim(),
    listType,
    externalIds
  );
  if (item) {
    if (!canAccessShare(db, viewerHash, ownerHash, item.list_type, item.content_type, 'read', item.id)) return 403;
    return { exists: true, hash: getApiItemHash(item) };
  }
  if (
    ownerHash !== viewerHash &&
    !canAccessShare(db, viewerHash, ownerHash, listType, 'movie', 'read') &&
    !canAccessShare(db, viewerHash, ownerHash, listType, 'series', 'read') &&
    !canAccessShare(db, viewerHash, ownerHash, listType, 'book', 'read') &&
    !canAccessShare(db, viewerHash, ownerHash, listType, 'album', 'read')
  )
    return 403;

  return { exists: false };
};
