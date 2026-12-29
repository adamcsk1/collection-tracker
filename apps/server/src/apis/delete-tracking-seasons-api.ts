import { API_PREFIX } from '@shared/constants/api-const';
import { TrackingSeasonsApiResponseModel } from '@shared/models/api-model';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { syncTrackingCompletedTagByExternalId } from '../core/database/repositories/collection';
import { deleteTrackingSeasonsByExternalId } from '../core/database/repositories/tracking-season-repository';
import { deleteCompletedEpisodesByExternalId } from '../core/database/repositories/series-completed-episodes-repository';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { updateTrackingSeries } from '../core/utils/tracking-series-target-util';

export const register = (app: FastifyInstance): void => {
  const handler = withErrorHandler((request, response) => {
    const db = getDatabase();
    const query = (request.query ?? {}) as Record<string, unknown>;
    const result = updateTrackingSeries<TrackingSeasonsApiResponseModel>(db, request, query.hash, (...identity) => {
      deleteTrackingSeasonsByExternalId(db, ...identity);
      deleteCompletedEpisodesByExternalId(db, ...identity);
      return { seasons: [], item: syncTrackingCompletedTagByExternalId(db, ...identity)! };
    });
    if (typeof result === 'number') return response.code(result).send();
    response.send(result);
  });

  app.delete(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId/tracking/seasons`,
    { preHandler: jwtGuard },
    handler
  );
};
