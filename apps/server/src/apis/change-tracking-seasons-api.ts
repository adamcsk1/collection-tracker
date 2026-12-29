import { API_PREFIX } from '@shared/constants/api-const';
import { TrackingSeasonsApiRequestModel, TrackingSeasonsApiResponseModel } from '@shared/models/api-model';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { syncTrackingCompletedTagByExternalId } from '../core/database/repositories/collection';
import {
  findTrackingSeasonsByExternalId,
  replaceTrackingSeasonsByExternalId,
} from '../core/database/repositories/tracking-season-repository';
import {
  deleteCompletedEpisodesOutsideSeasonsByExternalId,
  episodesExistInSeasons,
  findCompletedEpisodesByExternalId,
} from '../core/database/repositories/series-completed-episodes-repository';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { normalizeTrackingSeasons } from '../core/utils/tracking-seasons-api-util';
import { updateTrackingSeries } from '../core/utils/tracking-series-target-util';

export const register = (app: FastifyInstance): void => {
  const handler = withErrorHandler((request, response) => {
    const db = getDatabase();
    const body = request.body as TrackingSeasonsApiRequestModel;
    const result = updateTrackingSeries<TrackingSeasonsApiResponseModel>(db, request, body?.hash, (...identity) => {
      const seasons = normalizeTrackingSeasons(body);
      if (!seasons) return 400;
      const completed = findCompletedEpisodesByExternalId(db, ...identity);
      // Only prune episodes the editor could see in the reviewed seasons.
      const prunes = !episodesExistInSeasons(completed, seasons);
      if (prunes && !episodesExistInSeasons(completed, findTrackingSeasonsByExternalId(db, ...identity))) return 409;
      const savedSeasons = replaceTrackingSeasonsByExternalId(db, ...identity, seasons);
      if (prunes) deleteCompletedEpisodesOutsideSeasonsByExternalId(db, ...identity, savedSeasons);
      return { seasons: savedSeasons, item: syncTrackingCompletedTagByExternalId(db, ...identity)! };
    });
    if (typeof result === 'number') return response.code(result).send();
    response.send(result);
  });

  app.put(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId/tracking/seasons`,
    { preHandler: jwtGuard },
    handler
  );
};
