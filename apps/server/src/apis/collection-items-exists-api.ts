import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { checkCollectionItemExists } from '../core/utils/collection-item-exists-util';

export const register = (app: FastifyInstance): void => {
  app.get(
    `${API_PREFIX}/collection-items/exists`,
    { preHandler: jwtGuard },
    withErrorHandler((request, response) => {
      const query = request.query as Record<string, unknown>;
      let externalIds: unknown;
      if (query.externalIds !== undefined) {
        if (typeof query.externalIds !== 'string') return response.code(400).send();
        try {
          externalIds = JSON.parse(query.externalIds);
        } catch {
          return response.code(400).send();
        }
      }
      const result = checkCollectionItemExists(request.usernameHash, { ...query, externalIds });
      if (typeof result === 'number') return response.code(result).send();
      response.send(result);
    })
  );
};
