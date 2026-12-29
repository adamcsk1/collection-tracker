import { NORMALIZED_PROVIDER_MAX_ID_LENGTH } from '@node/constants/normalized-http-provider-const';
import { MAX_SERIES_EPISODES, MAX_SERIES_SEASONS } from '@shared/constants/tracking-const';

export const MAX_FULL_IMPORT_COLLECTION_ITEMS = 10_000;
export const MAX_FULL_IMPORT_TAG_CONFIGS = 1_000;
export const MAX_FULL_IMPORT_TRACKING_ENTRIES = 10_000;
export const MAX_FULL_IMPORT_ITEM_GENRES = 100;
export const MAX_FULL_IMPORT_ITEM_TAGS = 100;
// Keep the former 10,000 × 20 work limit without splitting a reconciled alias group.
export const MAX_FULL_IMPORT_EXTERNAL_IDENTITIES = 200_000;
export const MAX_FULL_IMPORT_TRACKING_SEASONS = MAX_SERIES_SEASONS;
export const MAX_FULL_IMPORT_EPISODE_TITLES = MAX_SERIES_EPISODES;
export const MAX_FULL_IMPORT_COMPLETED_EPISODES = 5_000;

// Ordinary writes and backups share field limits so a saved item can be restored.
export const MAX_FULL_IMPORT_TITLE_LENGTH = 1_024;
// U+0130 lowercases to two code points: i and a combining dot.
export const MAX_FULL_IMPORT_TITLE_LOWER_LENGTH = 2 * MAX_FULL_IMPORT_TITLE_LENGTH;
export const MAX_FULL_IMPORT_PLOT_LENGTH = 65_536;
export const MAX_FULL_IMPORT_ACTORS_LENGTH = 16_384;
export const MAX_FULL_IMPORT_IMAGE_LENGTH = 8_192;
export const MAX_FULL_IMPORT_TAG_LENGTH = 256;
export const MAX_FULL_IMPORT_GENRE_LENGTH = 256;
export const MAX_FULL_IMPORT_EXTERNAL_IDENTITY_SOURCE_LENGTH = 64;
export const MAX_FULL_IMPORT_EXTERNAL_IDENTITY_ID_LENGTH = NORMALIZED_PROVIDER_MAX_ID_LENGTH;
export const MAX_FULL_IMPORT_CANONICAL_ITEM_ID_LENGTH = 1_024;
// Provider names are ASCII. Each UTF-16 code unit in the ID can require three percent-encoded UTF-8 bytes.
export const MAX_FULL_IMPORT_TRACKING_KEY_LENGTH =
  MAX_FULL_IMPORT_EXTERNAL_IDENTITY_SOURCE_LENGTH + 1 + 9 * NORMALIZED_PROVIDER_MAX_ID_LENGTH;
export const MAX_FULL_IMPORT_YEAR_LENGTH = 64;
export const MAX_FULL_IMPORT_RATING_LENGTH = 64;
export const MAX_FULL_IMPORT_WATCHED_AT_LENGTH = 64;
export const MAX_FULL_IMPORT_COLOR_LENGTH = 64;
export const MAX_FULL_IMPORT_SHARE_CODE_LENGTH = 256;
export const MAX_FULL_IMPORT_HASH_LENGTH = 128;
