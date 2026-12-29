import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { API_PREFIX } from '@shared/constants/api-const';
import { getDatabase } from '../core/database/database';
import { replaceTagManagement } from '../core/database/repositories/tag-management-repository';
import { isTagManagementList } from '../core/utils/tag-management-api-util';
import { isTagManagementOverLimit } from '../core/utils/collection-limits-util';
import type { FastifyInstance } from 'fastify';

export const register = (app: FastifyInstance): void => {
  app.post(
    `${API_PREFIX}/users/me/tags`,
    { preHandler: jwtGuard },
    withErrorHandler(async (request, response) => {
      const { body } = request;
      if (!isTagManagementList(body) || isTagManagementOverLimit(body)) return response.code(400).send();
      replaceTagManagement(getDatabase(), request.usernameHash, body);
      response.send(body);
    })
  );
};
