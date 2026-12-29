import { MAX_API_BODY_BYTES } from '@shared/constants/api-const';
import { EXPORT_TYPE, EXPORT_VERSION } from '@shared/constants/export-import-const';
import type Database from 'better-sqlite3';
import { findUserSettings } from '../core/database/repositories/user-repository';
import { findTagManagement } from '../core/database/repositories/tag-management-repository';
import { findAllCollectionItemsByUser } from '../core/database/repositories/collection/collection-read-repository';
import {
  inferCanonicalItemId,
  normalizeExternalIdentities,
  pickStrongerCanonicalItemId,
} from '../core/database/repositories/external-item-identity-repository';
import {
  findTrackingSeasonsByExternalId,
  hasUnexportableSeriesTrackingData,
} from '../core/database/repositories/tracking-season-repository';
import { findCompletedEpisodesByExternalId } from '../core/database/repositories/series-completed-episodes-repository';
import { CollectionItemApiModel, UserExportApiResponseModel } from '@shared/models/api-model';
import { ExternalItemIdentityModel } from '@shared/models/external-metadata-provider-model';
import { normalizeItem } from '../core/utils/collection-item-util';
import { isBackupOverLimit, isCollectionItemOverLimit } from '../core/utils/collection-limits-util';

export const getTrackingDataKey = (externalProvider: string, externalItemId: string): string =>
  `${encodeURIComponent(externalProvider)}/${encodeURIComponent(externalItemId)}`;

const identityKey = ({ source, id }: ExternalItemIdentityModel): string => `${source}:${id}`;

const toExportCollectionItems = (items: CollectionItemApiModel[]): CollectionItemApiModel[] => {
  const byPrimary = new Map<string, CollectionItemApiModel[]>();
  for (const item of items) {
    const [primary] = normalizeExternalIdentities(item.externalProvider, item.externalItemId);
    if (!primary) continue;
    const key = identityKey(primary);
    const copies = byPrimary.get(key) ?? [];
    copies.push(item);
    byPrimary.set(key, copies);
  }

  // Keep existing canonical links unless a split primary would join two editions on the same list.
  const groups = new Set(byPrimary.values());
  const byCanonical = new Map<string, CollectionItemApiModel[]>();
  for (const group of groups) {
    for (const canonical of new Set(group.map((item) => item.canonicalItemId))) {
      if (!canonical) continue;
      const linked = byCanonical.get(canonical);
      if (!linked || linked.some((other) => group.some((item) => item.listType === other.listType))) continue;
      group.push(...linked);
      groups.delete(linked);
    }
    for (const item of group) {
      if (item.canonicalItemId) byCanonical.set(item.canonicalItemId, group);
    }
  }

  // Primaries take precedence over stored aliases, which in turn take precedence over inferred aliases.
  const owners = new Map<string, CollectionItemApiModel[]>();
  for (const group of groups) {
    for (const item of group) {
      for (const alias of item.externalIds ?? []) {
        const key = identityKey(alias);
        if (!owners.has(key)) owners.set(key, group);
      }
      for (const primary of normalizeExternalIdentities(item.externalProvider, item.externalItemId))
        owners.set(identityKey(primary), group);
    }
  }

  for (const group of groups) {
    const identities = new Map<string, ExternalItemIdentityModel>();
    for (const item of group) {
      const primary = { source: item.externalProvider, id: item.externalItemId };
      for (const { source, id } of [primary, ...(item.externalIds ?? [])]) {
        // Import derives IMDb and ISBN identities again, so keep or drop each alias with its implied IDs.
        const normalized = normalizeExternalIdentities(source, id);
        if (normalized.some((identity) => (owners.get(identityKey(identity)) ?? group) !== group)) continue;
        for (const identity of normalized) {
          const key = identityKey(identity);
          owners.set(key, group);
          identities.set(key, identity);
        }
      }
    }
    const externalIds = [...identities.values()];
    const preferred = group.reduce(
      (best, { canonicalItemId }) =>
        canonicalItemId && identities.has(canonicalItemId) ? pickStrongerCanonicalItemId(best, canonicalItemId) : best,
      ''
    );
    const canonicalItemId = inferCanonicalItemId(externalIds, preferred);
    for (const item of group) {
      item.externalIds = externalIds;
      item.canonicalItemId = canonicalItemId;
      if (item.IMDbId && !identities.has(`imdb:${item.IMDbId}`)) delete item.IMDbId;
    }
  }
  return items;
};

export const buildUserExport = (
  db: Database.Database,
  usernameHash: string
): UserExportApiResponseModel | 409 | 413 => {
  // Older edits could change a tracker's type while leaving its seasons or episodes behind.
  if (hasUnexportableSeriesTrackingData(db, usernameHash)) return 409;
  const items = findAllCollectionItemsByUser(db, usernameHash);
  // Validate before reconciliation can drop an invalid alias or change a tracking key.
  for (const item of items) {
    const normalized = normalizeItem(item);
    if (!normalized) return isCollectionItemOverLimit(item) ? 413 : 409;
    if (normalized.externalItemId !== item.externalItemId) return 409;
  }
  const collectionItems = toExportCollectionItems(items);
  const trackingData: UserExportApiResponseModel['trackingData'] = {};
  for (const item of collectionItems) {
    if (item.listType !== 'tracking' || item.contentType !== 'series') continue;
    const identity = [db, usernameHash, item.externalProvider, item.externalItemId] as const;
    const seasons = findTrackingSeasonsByExternalId(...identity);
    const completedEpisodes = findCompletedEpisodesByExternalId(...identity);
    // Older refreshes could shrink metadata without removing watched episodes. Repair only the export copy.
    const bySeason = new Map(seasons.map((entry) => [entry.season, entry]));
    for (const { season, episode } of completedEpisodes) {
      const saved = bySeason.get(season);
      if (saved) saved.episodes = Math.max(saved.episodes, episode);
      else bySeason.set(season, { season, episodes: episode, titles: [] });
    }
    trackingData[getTrackingDataKey(item.externalProvider, item.externalItemId)] = {
      seasons: [...bySeason.values()].sort((a, b) => a.season - b.season),
      completedEpisodes,
    };
  }

  const data = {
    type: EXPORT_TYPE,
    version: EXPORT_VERSION,
    userSettings: findUserSettings(db, usernameHash) ?? {},
    collectionItems,
    tagManagement: findTagManagement(db, usernameHash),
    trackingData,
  };
  if (isBackupOverLimit(data) || Buffer.byteLength(JSON.stringify({ data })) > MAX_API_BODY_BYTES) return 413;
  return data;
};
