import type {
  CollectionItemChangeApiModel,
  TagManagementApiRequestModel,
  UserExportApiResponseModel,
} from '@shared/models/api-model';
import { isEpisodeTitle } from '@shared/utils/episode-title-util';
import { normalizeExternalIdentities } from '../database/repositories/external-item-identity-repository';
import {
  MAX_FULL_IMPORT_ACTORS_LENGTH,
  MAX_FULL_IMPORT_CANONICAL_ITEM_ID_LENGTH,
  MAX_FULL_IMPORT_COLLECTION_ITEMS,
  MAX_FULL_IMPORT_COLOR_LENGTH,
  MAX_FULL_IMPORT_COMPLETED_EPISODES,
  MAX_FULL_IMPORT_EPISODE_TITLES,
  MAX_FULL_IMPORT_EXTERNAL_IDENTITIES,
  MAX_FULL_IMPORT_EXTERNAL_IDENTITY_ID_LENGTH,
  MAX_FULL_IMPORT_EXTERNAL_IDENTITY_SOURCE_LENGTH,
  MAX_FULL_IMPORT_GENRE_LENGTH,
  MAX_FULL_IMPORT_HASH_LENGTH,
  MAX_FULL_IMPORT_IMAGE_LENGTH,
  MAX_FULL_IMPORT_ITEM_GENRES,
  MAX_FULL_IMPORT_ITEM_TAGS,
  MAX_FULL_IMPORT_PLOT_LENGTH,
  MAX_FULL_IMPORT_RATING_LENGTH,
  MAX_FULL_IMPORT_SHARE_CODE_LENGTH,
  MAX_FULL_IMPORT_TAG_LENGTH,
  MAX_FULL_IMPORT_TAG_CONFIGS,
  MAX_FULL_IMPORT_TITLE_LENGTH,
  MAX_FULL_IMPORT_TITLE_LOWER_LENGTH,
  MAX_FULL_IMPORT_TRACKING_ENTRIES,
  MAX_FULL_IMPORT_TRACKING_KEY_LENGTH,
  MAX_FULL_IMPORT_TRACKING_SEASONS,
  MAX_FULL_IMPORT_WATCHED_AT_LENGTH,
  MAX_FULL_IMPORT_YEAR_LENGTH,
} from './collection-limits-const';

// JSON Schema counts code points, but the router limits decoded IDs in UTF-16 code units.
const tooLong = (value: string | null | undefined, limit: number): boolean =>
  value != null && value.length > limit && (value.length > 2 * limit || [...value].length > limit);

const identitiesOverLimit = (item: CollectionItemChangeApiModel): boolean => {
  const { externalProvider, externalItemId, externalIds = [], IMDbId } = item;
  if (
    externalIds.length > MAX_FULL_IMPORT_EXTERNAL_IDENTITIES ||
    externalProvider.length > MAX_FULL_IMPORT_EXTERNAL_IDENTITY_SOURCE_LENGTH ||
    externalItemId.length > MAX_FULL_IMPORT_EXTERNAL_IDENTITY_ID_LENGTH ||
    (IMDbId?.length ?? 0) > MAX_FULL_IMPORT_EXTERNAL_IDENTITY_ID_LENGTH ||
    externalIds.some(
      ({ source, id }) =>
        source.length > MAX_FULL_IMPORT_EXTERNAL_IDENTITY_SOURCE_LENGTH ||
        id.length > MAX_FULL_IMPORT_EXTERNAL_IDENTITY_ID_LENGTH
    )
  )
    return true;

  const normalized = normalizeExternalIdentities(
    externalProvider,
    externalItemId,
    IMDbId ? [...externalIds, { source: 'imdb', id: IMDbId }] : externalIds
  );
  return (
    normalized.length > MAX_FULL_IMPORT_EXTERNAL_IDENTITIES ||
    normalized.some(({ id }) => id.length > MAX_FULL_IMPORT_EXTERNAL_IDENTITY_ID_LENGTH)
  );
};

export const isTagOverLimit = (tag: string): boolean => tooLong(tag, MAX_FULL_IMPORT_TAG_LENGTH);

export const isTagManagementOverLimit = (configs: TagManagementApiRequestModel): boolean =>
  configs.length > MAX_FULL_IMPORT_TAG_CONFIGS ||
  configs.some(({ tag, color }) => isTagOverLimit(tag) || tooLong(color, MAX_FULL_IMPORT_COLOR_LENGTH));

export const isCollectionItemOverLimit = (item: CollectionItemChangeApiModel): boolean =>
  item.genre.length > MAX_FULL_IMPORT_ITEM_GENRES ||
  item.tags.length > MAX_FULL_IMPORT_ITEM_TAGS ||
  tooLong(item.image, MAX_FULL_IMPORT_IMAGE_LENGTH) ||
  tooLong(item.title, MAX_FULL_IMPORT_TITLE_LENGTH) ||
  item.genre.some((genre) => tooLong(genre, MAX_FULL_IMPORT_GENRE_LENGTH)) ||
  identitiesOverLimit(item) ||
  item.tags.some(isTagOverLimit) ||
  (typeof item.year === 'string' && tooLong(item.year, MAX_FULL_IMPORT_YEAR_LENGTH)) ||
  tooLong(item.rate, MAX_FULL_IMPORT_RATING_LENGTH) ||
  tooLong(item.rottenTomatoesRate, MAX_FULL_IMPORT_RATING_LENGTH) ||
  tooLong(item.metacriticRate, MAX_FULL_IMPORT_RATING_LENGTH) ||
  tooLong(item.actors, MAX_FULL_IMPORT_ACTORS_LENGTH) ||
  tooLong(item.plot, MAX_FULL_IMPORT_PLOT_LENGTH);

export const isBackupOverLimit = (data: UserExportApiResponseModel): boolean => {
  if (
    data.collectionItems.length > MAX_FULL_IMPORT_COLLECTION_ITEMS ||
    isTagManagementOverLimit(data.tagManagement) ||
    Object.keys(data.trackingData).length > MAX_FULL_IMPORT_TRACKING_ENTRIES ||
    data.userSettings.defaultCollectionOwners?.some(({ ownerUserShareCode }) =>
      tooLong(ownerUserShareCode, MAX_FULL_IMPORT_SHARE_CODE_LENGTH)
    )
  )
    return true;

  let identityCount = 0;
  for (const item of data.collectionItems) {
    identityCount += item.externalIds?.length ?? 0;
    if (
      identityCount > MAX_FULL_IMPORT_EXTERNAL_IDENTITIES ||
      isCollectionItemOverLimit(item) ||
      tooLong(item.canonicalItemId, MAX_FULL_IMPORT_CANONICAL_ITEM_ID_LENGTH) ||
      tooLong(item.watchedAt, MAX_FULL_IMPORT_WATCHED_AT_LENGTH) ||
      tooLong(item.titleLower, MAX_FULL_IMPORT_TITLE_LOWER_LENGTH) ||
      tooLong(item.hash, MAX_FULL_IMPORT_HASH_LENGTH) ||
      tooLong(item.ownerShareCode, MAX_FULL_IMPORT_SHARE_CODE_LENGTH)
    )
      return true;
  }

  return Object.entries(data.trackingData).some(
    ([key, { seasons, completedEpisodes }]) =>
      key.length > MAX_FULL_IMPORT_TRACKING_KEY_LENGTH ||
      seasons.length > MAX_FULL_IMPORT_TRACKING_SEASONS ||
      completedEpisodes.length > MAX_FULL_IMPORT_COMPLETED_EPISODES ||
      seasons.some(
        ({ titles }) =>
          (titles?.length ?? 0) > MAX_FULL_IMPORT_EPISODE_TITLES || titles?.some((title) => !isEpisodeTitle(title))
      )
  );
};
