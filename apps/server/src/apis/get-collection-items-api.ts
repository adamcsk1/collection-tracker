import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { sendCollectionItemsPage } from './collection-items-search-util';

export const register = (app: FastifyInstance): void => {
  app.get(
    `${API_PREFIX}/collection-items`,
    { preHandler: jwtGuard },
    withErrorHandler((request, response) =>
      sendCollectionItemsPage(request.usernameHash, request.query as Record<string, unknown>, response)
    )
  );
};
