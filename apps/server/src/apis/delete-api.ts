import { API_PREFIX } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import {
  deleteCollectionItemByExternalId,
  findCollectionItemByExternalIdOrCanonicalItemId,
} from '../core/database/repositories/collection';
import { getApiItemHash } from '../core/database/repositories/collection/collection-mapper';
import { canAccessShare } from '../core/database/repositories/share-repository';
import { resolveCollectionOwner } from '../core/utils/collection-item-share-target-util';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { isValidCollectionIdentity } from '../core/utils/collection-item-util';
import { parseListType } from '../core/utils/query-parse-util';

export const register = (app: FastifyInstance): void => {
  app.delete(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId`,
    { preHandler: jwtGuard },
    withErrorHandler(async (request, response) => {
      const { externalIdentitySource, externalIdentityId } = request.params as Record<string, string>;
      const query = request.query as Record<string, unknown>;
      const { hash, ownerShareCode } = query;
      const listType = query.listType === undefined ? 'library' : parseListType(query.listType);
      if (
        typeof hash !== 'string' ||
        !listType ||
        !isValidCollectionIdentity(externalIdentitySource, externalIdentityId) ||
        Object.keys(query).some((key) => !['hash', 'ownerShareCode', 'listType'].includes(key))
      ) {
        return response.code(400).send();
      }

      const db = getDatabase();
      const ownerHash = resolveCollectionOwner(db, request.usernameHash, ownerShareCode);
      if (typeof ownerHash === 'number') return response.code(ownerHash).send();

      const status = db
        .transaction(() => {
          const existingItem = findCollectionItemByExternalIdOrCanonicalItemId(
            db,
            ownerHash,
            externalIdentitySource,
            externalIdentityId,
            listType
          );
          if (!existingItem) return 404;
          if (
            !canAccessShare(
              db,
              request.usernameHash,
              ownerHash,
              listType,
              existingItem.content_type,
              'delete',
              existingItem.id
            )
          )
            return 403;
          if (getApiItemHash(existingItem) !== hash) return 409;
          deleteCollectionItemByExternalId(
            db,
            ownerHash,
            existingItem.external_provider,
            existingItem.external_item_id ?? existingItem.imdb_id ?? '',
            listType
          );
          return 204;
        })
        .immediate();
      response.code(status).send();
    })
  );
};
