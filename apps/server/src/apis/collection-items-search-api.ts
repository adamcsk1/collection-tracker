import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { collectionSearchBodyToQuery, sendCollectionItemsPage } from './collection-items-search-util';

export const register = (app: FastifyInstance): void => {
  app.post(
    `${API_PREFIX}/collection-items/search`,
    { preHandler: jwtGuard, bodyLimit: 1024 * 1024 },
    withErrorHandler((request, response) => {
      const query = collectionSearchBodyToQuery(request.body);
      if (!query || Object.keys(request.query ?? {}).length) return response.code(400).send();
      sendCollectionItemsPage(request.usernameHash, query, response);
    })
  );
};
