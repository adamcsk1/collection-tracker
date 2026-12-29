import { MAX_EPISODE_TITLE_LENGTH } from '../constants/tracking-const';

// JSON Schema maxLength counts Unicode code points, not UTF-16 code units.
export const isEpisodeTitle = (value: unknown): value is string =>
  typeof value === 'string' &&
  (value.length <= MAX_EPISODE_TITLE_LENGTH ||
    (value.length <= 2 * MAX_EPISODE_TITLE_LENGTH && [...value].length <= MAX_EPISODE_TITLE_LENGTH));
