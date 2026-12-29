import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { findCollectionItemByExternalIdOrCanonicalItemId } from '../core/database/repositories/collection';
import { getApiItemHash } from '../core/database/repositories/collection/collection-mapper';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { isValidCollectionIdentity } from '../core/utils/collection-item-util';
import { clearTrackingCompletion } from '../core/utils/tracking-source-util';

export const register = (app: FastifyInstance): void => {
  const handler = withErrorHandler((request, response) => {
    const { externalIdentitySource, externalIdentityId } = request.params as Record<string, string>;
    const query = (request.query ?? {}) as Record<string, unknown>;
    const { hash } = query;
    if (
      !isValidCollectionIdentity(externalIdentitySource, externalIdentityId) ||
      Object.keys(query).length !== 1 ||
      typeof hash !== 'string' ||
      !hash
    )
      return response.code(400).send();
    const db = getDatabase();
    const status = db
      .transaction(() => {
        const existingItem = findCollectionItemByExternalIdOrCanonicalItemId(
          db,
          request.usernameHash,
          externalIdentitySource,
          externalIdentityId,
          'tracking'
        );
        if (!existingItem) return 404;
        if (getApiItemHash(existingItem) !== hash) return 409;
        return clearTrackingCompletion(db, existingItem);
      })
      .immediate();
    response.code(status).send();
  });

  app.delete(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId/tracking/completed`,
    { preHandler: jwtGuard },
    handler
  );
};
