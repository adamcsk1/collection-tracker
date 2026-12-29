import { EXPORT_TYPE, EXPORT_VERSION } from '@shared/constants/export-import-const';
import { isExternalItemIdentitySourceName } from '@shared/utils/external-metadata-provider-util';
import {
  TrackingSeasonMetadataModel,
  TrackingCompletedEpisodeModel,
  UserImportApiRequestModel,
  UserImportApiResponseModel,
  UserSettingsApiResponseModel,
} from '@shared/models/api-model';
import { ExternalItemIdentityModel } from '@shared/models/external-metadata-provider-model';
import {
  CollectionListDisplayPreferencesModel,
  COLLECTION_LIST_DISPLAY_RATINGS,
} from '@shared/models/collection-list-display-preferences-model';
import { LANGUAGES } from '@shared/models/language-model';
import { THEMES } from '@shared/models/theme-model';
import {
  isCollectionFeaturePreferences,
  parseCollectionFeaturePreferences,
} from '@shared/utils/collection-feature-preferences-util';
import { createCollectionItemTagValidation } from '@shared/utils/collection-item-tag-validation-util';
import { isBackupOverLimit } from '../core/utils/collection-limits-util';
import { isAllowedValue } from '@shared/utils/parse-allowed-value-util';
import type { FastifyInstance } from 'fastify';
import { API_PREFIX, MAX_API_BODY_BYTES } from '@shared/constants/api-const';
import { getDatabase } from '../core/database/database';
import {
  deleteCollectionItemsByUser,
  insertCollectionItem,
  syncTrackingCompletedTagByExternalId,
} from '../core/database/repositories/collection';
import {
  inferCanonicalItemId,
  normalizeExternalIdentities,
} from '../core/database/repositories/external-item-identity-repository';
import { replaceTrackingSeasonsByExternalId } from '../core/database/repositories/tracking-season-repository';
import {
  episodesExistInSeasons,
  replaceCompletedEpisodesByExternalId,
} from '../core/database/repositories/series-completed-episodes-repository';
import { replaceTagManagement } from '../core/database/repositories/tag-management-repository';
import { deleteUserSettings, upsertUserSettings } from '../core/database/repositories/user-repository';
import { findUserByShareCode } from '../core/database/repositories/user-repository';
import {
  canAccessShare,
  findSelectedItemShares,
  restoreSelectedItemShares,
} from '../core/database/repositories/share-repository';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { getItemHash, normalizeItem } from '../core/utils/collection-item-util';
import { parseListType } from '../core/utils/query-parse-util';
import { isValidShareScope } from '@shared/utils/share-grant-util';
import { isTagManagementList } from '../core/utils/tag-management-api-util';
import { normalizeCompletedEpisodes, normalizeTrackingSeasons } from '../core/utils/tracking-seasons-api-util';
import {
  MAX_FULL_IMPORT_EXTERNAL_IDENTITY_ID_LENGTH,
  MAX_FULL_IMPORT_EXTERNAL_IDENTITIES,
} from '../core/utils/collection-limits-const';
import { ImportedCollectionItemApiModel, ImportedUserRequestModel } from './import-api-model';
import { buildUserExport, getTrackingDataKey } from './user-export-util';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

const isDefaultCollectionOwners = (value: unknown): boolean => {
  if (!Array.isArray(value)) return false;
  const scopes = new Set<string>();
  return value.every((entry) => {
    if (!isPlainObject(entry)) return false;
    if (
      Object.keys(entry).some((key) => !['listType', 'contentType', 'ownerUserShareCode'].includes(key)) ||
      !isValidShareScope(entry['listType'], entry['contentType']) ||
      typeof entry['ownerUserShareCode'] !== 'string' ||
      !entry['ownerUserShareCode'].trim()
    ) {
      return false;
    }
    const scope = `${entry['listType']}:${entry['contentType']}`;
    if (scopes.has(scope)) return false;
    scopes.add(scope);
    return true;
  });
};

const isUserSettings = (value: unknown): value is UserSettingsApiResponseModel => {
  if (!isPlainObject(value)) return false;
  return Object.entries(value).every(([key, setting]) => {
    switch (key) {
      case 'theme':
        return typeof setting === 'string' && isAllowedValue(setting, THEMES);
      case 'animatedBackground':
      case 'backgroundAnimation':
        return typeof setting === 'boolean';
      case 'language':
        return typeof setting === 'string' && isAllowedValue(setting, LANGUAGES);
      case 'defaultCollectionOwners':
        return isDefaultCollectionOwners(setting);
      case 'collectionListDisplayPreferences':
        return isCollectionListDisplayPreferences(setting);
      case 'collectionFeaturePreferences':
        return isCollectionFeaturePreferences(setting);
      default:
        return false;
    }
  });
};

const isCollectionListDisplayPreferences = (value: unknown): value is CollectionListDisplayPreferencesModel => {
  if (!isPlainObject(value)) return false;
  return (
    typeof value['showYear'] === 'boolean' &&
    typeof value['showSharedIcon'] === 'boolean' &&
    typeof value['preferredRating'] === 'string' &&
    COLLECTION_LIST_DISPLAY_RATINGS.includes(
      value['preferredRating'] as CollectionListDisplayPreferencesModel['preferredRating']
    ) &&
    typeof value['imdbRatingFallback'] === 'boolean'
  );
};

const isImportedExternalIdentity = (value: unknown): value is ExternalItemIdentityModel => {
  if (!isPlainObject(value) || typeof value['id'] !== 'string') return false;
  return typeof value['source'] === 'string' && isExternalItemIdentitySourceName(value['source']);
};

const isImportedCanonicalItemId = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const canonicalItemId = value.trim();
  if (!canonicalItemId || canonicalItemId !== value) return false;
  const separatorIndex = canonicalItemId.indexOf(':');
  if (separatorIndex <= 0 || separatorIndex === canonicalItemId.length - 1) return false;
  const source = canonicalItemId.slice(0, separatorIndex);
  const id = canonicalItemId.slice(separatorIndex + 1);
  return isExternalItemIdentitySourceName(source) && id.trim().length > 0 && id === id.trim();
};

const isSeason = (value: unknown): value is TrackingSeasonMetadataModel => {
  if (!isPlainObject(value)) return false;
  return (
    typeof value['season'] === 'number' &&
    typeof value['episodes'] === 'number' &&
    Number.isInteger(value['season']) &&
    Number.isInteger(value['episodes']) &&
    value['season'] > 0 &&
    value['episodes'] > 0 &&
    (value['titles'] === undefined || isStringArray(value['titles']))
  );
};

const isCompletedEpisode = (value: unknown): value is TrackingCompletedEpisodeModel => {
  if (!isPlainObject(value)) return false;
  return (
    typeof value['season'] === 'number' &&
    typeof value['episode'] === 'number' &&
    Number.isInteger(value['season']) &&
    Number.isInteger(value['episode']) &&
    value['season'] > 0 &&
    value['episode'] > 0
  );
};

const isWatchedAt = (value: unknown): value is string | null => {
  if (value === null) return true;
  if (typeof value !== 'string') return false;
  const normalizedValue = value.trim();
  if (normalizedValue !== value) return false;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:Z|[+-](\d{2}):(\d{2}))?)?$/.exec(value);
  if (!match) return false;

  const [
    ,
    yearText,
    monthText,
    dayText,
    hourText,
    minuteText,
    secondText,
    millisecondText,
    offsetHourText,
    offsetMinuteText,
  ] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = hourText === undefined ? 0 : Number(hourText);
  const minute = minuteText === undefined ? 0 : Number(minuteText);
  const second = secondText === undefined ? 0 : Number(secondText);
  const millisecond = millisecondText === undefined ? 0 : Number(millisecondText.padEnd(3, '0'));
  const offsetHour = offsetHourText === undefined ? 0 : Number(offsetHourText);
  const offsetMinute = offsetMinuteText === undefined ? 0 : Number(offsetMinuteText);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 59 &&
    millisecond >= 0 &&
    millisecond <= 999 &&
    offsetHour <= 23 &&
    offsetMinute <= 59
  );
};

const isOptionalNonNegativeInteger = (value: unknown): value is number | null | undefined => {
  if (value === undefined || value === null) return true;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
};

const isOptionalPositiveInteger = (value: unknown): value is number | null | undefined => {
  if (value === undefined || value === null) return true;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
};

const isCollectionItem = (value: unknown): value is ImportedCollectionItemApiModel => {
  if (!isPlainObject(value)) return false;
  return (
    typeof value['image'] === 'string' &&
    typeof value['title'] === 'string' &&
    (value['titleLower'] === undefined || typeof value['titleLower'] === 'string') &&
    isStringArray(value['genre']) &&
    (typeof value['IMDbId'] === 'string' || value['IMDbId'] === undefined) &&
    typeof value['externalProvider'] === 'string' &&
    typeof value['externalItemId'] === 'string' &&
    (value['externalIds'] === undefined ||
      (Array.isArray(value['externalIds']) && value['externalIds'].every(isImportedExternalIdentity))) &&
    (value['canonicalItemId'] === undefined || isImportedCanonicalItemId(value['canonicalItemId'])) &&
    isStringArray(value['tags']) &&
    (typeof value['year'] === 'string' || value['year'] === null) &&
    typeof value['rate'] === 'string' &&
    typeof value['rottenTomatoesRate'] === 'string' &&
    typeof value['metacriticRate'] === 'string' &&
    (typeof value['userRate'] === 'number' || value['userRate'] === null) &&
    typeof value['actors'] === 'string' &&
    typeof value['plot'] === 'string' &&
    (value['hash'] === undefined || typeof value['hash'] === 'string') &&
    (value['contentType'] === 'movie' ||
      value['contentType'] === 'series' ||
      value['contentType'] === 'book' ||
      value['contentType'] === 'album') &&
    typeof value['favorite'] === 'boolean' &&
    typeof value['listType'] === 'string' &&
    parseListType(value['listType']) !== undefined &&
    value['watchedAt'] !== undefined &&
    isWatchedAt(value['watchedAt']) &&
    (value['ownerShareCode'] === undefined || typeof value['ownerShareCode'] === 'string') &&
    isOptionalNonNegativeInteger(value['progressCurrent']) &&
    isOptionalPositiveInteger(value['progressTotal'])
  );
};

const isUserImport = (value: unknown): value is ImportedUserRequestModel => {
  if (!isPlainObject(value)) return false;
  if (value['type'] !== EXPORT_TYPE || value['version'] !== EXPORT_VERSION) {
    return false;
  }
  if (!isUserSettings(value['userSettings'])) return false;
  if (!Array.isArray(value['collectionItems']) || !value['collectionItems'].every(isCollectionItem)) {
    return false;
  }
  if (!isTagManagementList(value['tagManagement'])) return false;
  const trackingData = value['trackingData'];
  if (!isPlainObject(trackingData)) return false;

  return Object.values(trackingData).every(
    (entry) =>
      isPlainObject(entry) &&
      Array.isArray(entry['seasons']) &&
      entry['seasons'].every(isSeason) &&
      Array.isArray(entry['completedEpisodes']) &&
      entry['completedEpisodes'].every(isCompletedEpisode)
  );
};

const parseTrackingDataKey = (trackingDataKey: string): { externalProvider: string; externalItemId: string } | null => {
  const separatorIndex = trackingDataKey.indexOf('/');
  if (separatorIndex <= 0 || separatorIndex === trackingDataKey.length - 1) return null;
  try {
    return {
      externalProvider: decodeURIComponent(trackingDataKey.slice(0, separatorIndex)),
      externalItemId: decodeURIComponent(trackingDataKey.slice(separatorIndex + 1)),
    };
  } catch {
    return null;
  }
};

const normalizeTrackingImportData = (
  importData: ImportedUserRequestModel,
  trackingDataKeys: Set<string>
): UserImportApiRequestModel['trackingData'] | null => {
  const normalizedTrackingData: UserImportApiRequestModel['trackingData'] = {};

  const sourceTrackingData = importData.trackingData;
  for (const [trackingDataKey, trackingData] of Object.entries(sourceTrackingData)) {
    if (!trackingDataKeys.has(trackingDataKey) || !parseTrackingDataKey(trackingDataKey)) return null;

    const seasons = normalizeTrackingSeasons({ seasons: trackingData.seasons });
    const completedEpisodes = normalizeCompletedEpisodes(trackingData.completedEpisodes);
    if (!seasons || !completedEpisodes || !episodesExistInSeasons(completedEpisodes, seasons)) return null;

    normalizedTrackingData[trackingDataKey] = { seasons, completedEpisodes };
  }

  return normalizedTrackingData;
};

export const register = (app: FastifyInstance): void => {
  app.post(
    `${API_PREFIX}/users/me/imports`,
    { preHandler: jwtGuard },
    withErrorHandler((request, response) => {
      const body = request.body as unknown;
      if (!isUserImport(body)) return response.code(400).send();
      if (isBackupOverLimit(body)) return response.code(413).send();
      const importData = body;
      const normalizedFeaturePreferences = parseCollectionFeaturePreferences(
        importData.userSettings.collectionFeaturePreferences
      );
      const userSettings = normalizedFeaturePreferences
        ? {
            ...importData.userSettings,
            collectionFeaturePreferences: normalizedFeaturePreferences,
          }
        : importData.userSettings;

      const normalizedItems = importData.collectionItems.map((item) => ({
        item: normalizeItem(item),
        listType: parseListType(item.listType),
        watchedAt: item.watchedAt,
        canonicalItemId: item.canonicalItemId,
      }));
      if (
        normalizedItems.some(
          (entry) =>
            !entry.item ||
            !entry.listType ||
            createCollectionItemTagValidation({
              contentType: entry.item.contentType,
              favorite: entry.item.favorite,
              listType: entry.listType,
            })
        )
      )
        return response.code(400).send();

      const db = getDatabase();
      const usernameHash = request.usernameHash;
      userSettings.defaultCollectionOwners = (userSettings.defaultCollectionOwners ?? []).filter((ownerDefault) => {
        ownerDefault.ownerUserShareCode = ownerDefault.ownerUserShareCode.trim();
        const owner = findUserByShareCode(db, ownerDefault.ownerUserShareCode);
        return (
          !!owner &&
          owner.username_hash !== usernameHash &&
          canAccessShare(
            db,
            usernameHash,
            owner.username_hash,
            ownerDefault.listType,
            ownerDefault.contentType,
            'create'
          )
        );
      });
      const uniqueItems = new Set<string>();
      const uniqueCanonicalItems = new Set<string>();
      const canonicalByIdentity = new Map<string, string>();
      const identityTotals = new Map<string, { count: number; bytes: number }>();
      const trackingDataKeys = new Set<string>();
      for (const entry of normalizedItems) {
        const key = `${entry.item!.externalProvider}\u0000${entry.item!.externalItemId}\u0000${entry.listType}`;
        if (uniqueItems.has(key)) return response.code(400).send();
        uniqueItems.add(key);
        const identities = normalizeExternalIdentities(
          entry.item!.externalProvider,
          entry.item!.externalItemId,
          entry.item!.externalIds
        );
        if (identities.length === 0) return response.code(400).send();
        const canonicalItemId = inferCanonicalItemId(identities, entry.canonicalItemId);
        if (entry.canonicalItemId !== undefined && entry.canonicalItemId !== canonicalItemId) {
          return response.code(400).send();
        }
        const totals = identityTotals.get(canonicalItemId) ?? { count: 0, bytes: 0 };
        for (const identity of identities) {
          const identityKey = `${identity.source}:${identity.id}`;
          const existing = canonicalByIdentity.get(identityKey);
          if (existing && existing !== canonicalItemId) return response.code(400).send();
          if (existing) continue;
          if (identity.id.length > MAX_FULL_IMPORT_EXTERNAL_IDENTITY_ID_LENGTH) return response.code(413).send();
          totals.count++;
          totals.bytes += Buffer.byteLength(JSON.stringify(identity)) + 1;
          canonicalByIdentity.set(identityKey, canonicalItemId);
        }
        identityTotals.set(canonicalItemId, totals);
        entry.canonicalItemId = canonicalItemId;
        const canonicalKey = `${canonicalItemId}\u0000${entry.listType}`;
        if (uniqueCanonicalItems.has(canonicalKey)) return response.code(400).send();
        uniqueCanonicalItems.add(canonicalKey);
        if (entry.listType === 'tracking' && entry.item!.contentType === 'series') {
          trackingDataKeys.add(getTrackingDataKey(entry.item!.externalProvider, entry.item!.externalItemId));
        }
      }
      // Reject large expansions before materializing the same alias set on every list copy.
      let exportCount = 0;
      let aliasBytes = 0;
      for (const entry of normalizedItems) {
        const totals = identityTotals.get(entry.canonicalItemId!)!;
        exportCount += totals.count;
        aliasBytes += totals.bytes;
        if (exportCount > MAX_FULL_IMPORT_EXTERNAL_IDENTITIES || aliasBytes > MAX_API_BODY_BYTES)
          return response.code(413).send();
      }
      const normalizedTrackingData = normalizeTrackingImportData(importData, trackingDataKeys);
      if (!normalizedTrackingData) return response.code(400).send();

      let importedTrackingSeasons = 0;
      let importedTrackingCompletedEpisodes = 0;

      const oversizedBackup = new Error('Normalized backup exceeds the export limit');
      const invalidBackup = new Error('Normalized backup cannot be restored');
      const replaceData = db.transaction(() => {
        const selectedShares = findSelectedItemShares(db, usernameHash);
        deleteUserSettings(db, usernameHash);
        deleteCollectionItemsByUser(db, usernameHash);

        upsertUserSettings(db, usernameHash, userSettings);
        replaceTagManagement(db, usernameHash, importData.tagManagement);

        // Backups list newest items first. Insert oldest first so new timestamps and IDs keep that order.
        for (const entry of normalizedItems.reverse()) {
          const item = entry.item!;
          insertCollectionItem(db, usernameHash, getItemHash(item), item, entry.listType, {
            watchedAt: entry.watchedAt,
            canonicalItemId: entry.canonicalItemId,
          });
        }

        restoreSelectedItemShares(db, usernameHash, selectedShares);

        for (const [trackingDataKey, trackingData] of Object.entries(normalizedTrackingData)) {
          const externalIdentity = parseTrackingDataKey(trackingDataKey)!;
          const seasons = replaceTrackingSeasonsByExternalId(
            db,
            usernameHash,
            externalIdentity.externalProvider,
            externalIdentity.externalItemId,
            trackingData.seasons
          );
          const completedEpisodes = replaceCompletedEpisodesByExternalId(
            db,
            usernameHash,
            externalIdentity.externalProvider,
            externalIdentity.externalItemId,
            trackingData.completedEpisodes
          );
          importedTrackingSeasons += seasons.length;
          importedTrackingCompletedEpisodes += completedEpisodes.length;
        }

        for (const trackingDataKey of trackingDataKeys) {
          const externalIdentity = parseTrackingDataKey(trackingDataKey)!;
          syncTrackingCompletedTagByExternalId(
            db,
            usernameHash,
            externalIdentity.externalProvider,
            externalIdentity.externalItemId
          );
        }
        // Check the actual envelope, including generated fields, before SQLite commits the replacement.
        const backup = buildUserExport(db, usernameHash);
        if (backup === 413) throw oversizedBackup;
        if (backup === 409) throw invalidBackup;
      });
      try {
        replaceData();
      } catch (error) {
        if (error === oversizedBackup) return response.code(413).send();
        if (error === invalidBackup) return response.code(400).send();
        throw error;
      }

      const result: UserImportApiResponseModel = {
        importedCollectionItems: body.collectionItems.length,
        importedTagManagement: importData.tagManagement.length,
        importedTrackingSeasons,
        importedTrackingCompletedEpisodes,
      };
      response.send(result);
    })
  );
};
