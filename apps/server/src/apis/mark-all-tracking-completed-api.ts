import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { completeTrackingSeries } from '../core/utils/tracking-series-target-util';

export const register = (app: FastifyInstance): void => {
  const handler = withErrorHandler(async (request, response) => {
    const { externalIdentitySource, externalIdentityId } = request.params as Record<string, string>;
    const query = (request.query ?? {}) as Record<string, unknown>;
    const result = await completeTrackingSeries(
      getDatabase(),
      request.usernameHash,
      query.ownerShareCode,
      externalIdentitySource,
      externalIdentityId
    );
    if (typeof result === 'number') return response.code(result).send();
    response.send(result);
  });

  app.put(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId/tracking/actions/mark-completed`,
    { preHandler: jwtGuard },
    handler
  );
};
