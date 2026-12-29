import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { checkCollectionItemExists } from '../core/utils/collection-item-exists-util';

export const register = (app: FastifyInstance): void => {
  app.post(
    `${API_PREFIX}/collection-items/exists`,
    { preHandler: jwtGuard, bodyLimit: 1024 * 1024 },
    withErrorHandler((request, response) => {
      const body = request.body as Record<string, unknown>;
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(request.query ?? {}).length ||
        Object.keys(body).some(
          (key) =>
            !['externalIdentitySource', 'externalIdentityId', 'externalIds', 'ownerShareCode', 'listType'].includes(key)
        )
      )
        return response.code(400).send();

      const result = checkCollectionItemExists(request.usernameHash, body);
      if (typeof result === 'number') return response.code(result).send();
      response.send(result);
    })
  );
};
