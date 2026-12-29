import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { buildUserExport } from './user-export-util';

export const register = (app: FastifyInstance): void => {
  app.get(
    `${API_PREFIX}/users/me/export`,
    { preHandler: jwtGuard },
    withErrorHandler((request, response) => {
      const result = buildUserExport(getDatabase(), request.usernameHash);
      if (typeof result === 'number') return response.code(result).send();
      response.send(result);
    })
  );
};
