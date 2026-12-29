import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { deleteAllTrackingItems } from '../core/database/repositories/tracking-series-repository';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';

export const register = (app: FastifyInstance): void => {
  const handler = withErrorHandler(async (request, response) => {
    if (Object.keys(request.query ?? {}).length) return response.code(400).send();
    const changedCount = deleteAllTrackingItems(getDatabase(), request.usernameHash);
    response.send({ changedCount });
  });

  app.delete(`${API_PREFIX}/collection-items/tracking`, { preHandler: jwtGuard }, handler);
};
