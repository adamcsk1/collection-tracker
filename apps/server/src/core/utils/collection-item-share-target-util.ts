import type Database from 'better-sqlite3';
import { getDatabase } from '../database/database';
import { findCollectionItemByExternalIdOrCanonicalItemId } from '../database/repositories/collection';
import { findUserByShareCode } from '../database/repositories/user-repository';
import { parseListType } from './query-parse-util';

export const resolveCollectionOwner = (
  database: Database.Database,
  callerHash: string,
  ownerShareCode: unknown
): string | 400 | 404 => {
  if (ownerShareCode === undefined) return callerHash;
  if (typeof ownerShareCode !== 'string' || !ownerShareCode.trim()) return 400;
  return findUserByShareCode(database, ownerShareCode)?.username_hash ?? 404;
};

export const findOwnedCollectionItemShareTarget = (
  ownerHash: string,
  externalIdentitySource: string,
  externalIdentityId: string,
  listType: ReturnType<typeof parseListType>
) =>
  findCollectionItemByExternalIdOrCanonicalItemId(
    getDatabase(),
    ownerHash,
    externalIdentitySource,
    externalIdentityId,
    listType
  );
