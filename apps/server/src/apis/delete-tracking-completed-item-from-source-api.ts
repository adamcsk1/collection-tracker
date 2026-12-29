import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { clearTrackingCompletion, resolveTrackingSourceTarget } from '../core/utils/tracking-source-util';

export const register = (app: FastifyInstance): void => {
  app.delete(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId/tracking/completed/from-source`,
    { preHandler: jwtGuard },
    withErrorHandler((request, response) => {
      const db = getDatabase();
      const status = db
        .transaction(() => {
          const tracker = resolveTrackingSourceTarget(db, request);
          return typeof tracker === 'number' ? tracker : clearTrackingCompletion(db, tracker);
        })
        .immediate();
      response.code(status).send();
    })
  );
};
