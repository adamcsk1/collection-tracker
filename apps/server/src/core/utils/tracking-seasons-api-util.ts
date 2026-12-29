import {
  TrackingCompletedEpisodeModel,
  TrackingSeasonsApiRequestModel,
  TrackingSeasonMetadataModel,
} from '@shared/models/api-model';
import { MAX_SERIES_EPISODES, MAX_SERIES_SEASONS } from '@shared/constants/tracking-const';
import { isEpisodeTitle } from '@shared/utils/episode-title-util';
import { getDatabase } from '../database/database';
import { findCollectionItemByImdbId } from '../database/repositories/collection';

export const normalizeTrackingSeasons = (
  body: Pick<TrackingSeasonsApiRequestModel, 'seasons'>
): TrackingSeasonMetadataModel[] | null => {
  if (!Array.isArray(body?.seasons)) return null;

  const seenSeasons = new Set<number>();
  const seasons: TrackingSeasonMetadataModel[] = [];
  for (const seasonMetadata of body.seasons) {
    const season = seasonMetadata?.season;
    const episodes = seasonMetadata?.episodes;
    if (
      !Number.isInteger(season) ||
      season < 1 ||
      season > MAX_SERIES_SEASONS ||
      !Number.isInteger(episodes) ||
      episodes < 1 ||
      episodes > MAX_SERIES_EPISODES
    )
      return null;
    if (seenSeasons.has(season)) return null;
    seenSeasons.add(season);

    const titles = seasonMetadata?.titles;
    if (
      titles !== undefined &&
      (!Array.isArray(titles) || titles.length > MAX_SERIES_EPISODES || !titles.every(isEpisodeTitle))
    )
      return null;

    seasons.push({ season, episodes, titles });
  }

  return seasons.sort((firstSeason, secondSeason) => firstSeason.season - secondSeason.season);
};

export const normalizeCompletedEpisodes = (
  completedEpisodes: TrackingCompletedEpisodeModel[]
): TrackingCompletedEpisodeModel[] | null => {
  if (!Array.isArray(completedEpisodes)) return null;
  const seenEpisodes = new Set<string>();
  const episodes: TrackingCompletedEpisodeModel[] = [];
  for (const entry of completedEpisodes) {
    const season = entry?.season;
    const episode = entry?.episode;
    if (
      !Number.isInteger(season) ||
      season < 1 ||
      season > MAX_SERIES_SEASONS ||
      !Number.isInteger(episode) ||
      episode < 1 ||
      episode > MAX_SERIES_EPISODES
    )
      return null;
    const key = `${season}-${episode}`;
    if (seenEpisodes.has(key)) return null;
    seenEpisodes.add(key);
    episodes.push({ season, episode });
  }
  return episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
};

export const hasOwnTrackingItem = (usernameHash: string, imdbId: string): boolean =>
  !!findCollectionItemByImdbId(getDatabase(), usernameHash, imdbId, 'tracking');
