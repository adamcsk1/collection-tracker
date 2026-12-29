import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { deleteCollectionItemByExternalId } from '../core/database/repositories/collection';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { resolveTrackingSourceTarget } from '../core/utils/tracking-source-util';

export const register = (app: FastifyInstance): void => {
  app.delete(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId/tracking/from-source`,
    { preHandler: jwtGuard },
    withErrorHandler((request, response) => {
      const db = getDatabase();
      const status = db
        .transaction(() => {
          const tracker = resolveTrackingSourceTarget(db, request);
          if (typeof tracker === 'number') return tracker;
          deleteCollectionItemByExternalId(
            db,
            request.usernameHash,
            tracker.external_provider,
            tracker.external_item_id!,
            'tracking'
          );
          return 204;
        })
        .immediate();
      response.code(status).send();
    })
  );
};
