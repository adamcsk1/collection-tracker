import { API_PREFIX } from '@shared/constants/api-const';
import {
  TrackingCompletedEpisodesApiRequestModel,
  TrackingCompletedEpisodesApiResponseModel,
} from '@shared/models/api-model';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { syncTrackingCompletedTagByExternalId } from '../core/database/repositories/collection';
import { findTrackingSeasonsByExternalId } from '../core/database/repositories/tracking-season-repository';
import {
  episodesExistInSeasons,
  findCompletedEpisodesByExternalId,
  replaceCompletedEpisodesByExternalId,
} from '../core/database/repositories/series-completed-episodes-repository';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { updateTrackingSeries } from '../core/utils/tracking-series-target-util';
import { normalizeCompletedEpisodes } from '../core/utils/tracking-seasons-api-util';

export const register = (app: FastifyInstance): void => {
  const handler = withErrorHandler((request, response) => {
    const db = getDatabase();
    const body = request.body as TrackingCompletedEpisodesApiRequestModel;
    const result = updateTrackingSeries<TrackingCompletedEpisodesApiResponseModel>(
      db,
      request,
      body?.hash,
      (...identity) => {
        const episodes = normalizeCompletedEpisodes(body.completedEpisodes);
        if (!episodes) return 400;
        const seasons = findTrackingSeasonsByExternalId(db, ...identity);
        if (!episodesExistInSeasons(findCompletedEpisodesByExternalId(db, ...identity), seasons)) return 409;
        if (!episodesExistInSeasons(episodes, seasons)) return 400;
        const completedEpisodes = replaceCompletedEpisodesByExternalId(db, ...identity, episodes);
        return {
          completedEpisodes,
          lastCompletedEpisode: completedEpisodes.at(-1) ?? null,
          item: syncTrackingCompletedTagByExternalId(db, ...identity)!,
        };
      }
    );
    if (typeof result === 'number') return response.code(result).send();
    response.send(result);
  });

  app.put(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId/tracking/completed-episodes`,
    { preHandler: jwtGuard },
    handler
  );
};
