import { API_PREFIX } from '@shared/constants/api-const';
import { MarkAllUncompletedApiResponseModel } from '@shared/models/api-model';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { markAllBooksAsUncompleted } from '../core/database/repositories/tracking-book-repository';
import { findAccessibleShareItemIds } from '../core/database/repositories/share-repository';
import { resolveCollectionOwner } from '../core/utils/collection-item-share-target-util';
import { jwtGuard } from '../core/jwt';
import { debugLog } from '../core/logger';
import { withErrorHandler } from '../core/utils/api-error-handler';

export const register = (app: FastifyInstance): void => {
  app.post(
    `${API_PREFIX}/collection-items/actions/mark-books-uncompleted`,
    { preHandler: jwtGuard },
    withErrorHandler(async (request, response) => {
      const db = getDatabase();
      const query = (request.query ?? {}) as Record<string, unknown>;
      const ownerHash = resolveCollectionOwner(db, request.usernameHash, query.ownerShareCode);
      if (typeof ownerHash === 'number') return response.code(ownerHash).send();

      const access = findAccessibleShareItemIds(db, request.usernameHash, ownerHash, 'books', ['book'], 'read');
      if (!access.authorized) {
        return response.code(403).send();
      }

      void debugLog(
        `POST /collection-items/actions/mark-books-uncompleted source owner resolved: ownerShareCode=${query.ownerShareCode ?? ''}, requester=${request.usernameHash}, sourceOwner=${ownerHash}`
      );
      const changedCount = markAllBooksAsUncompleted(db, request.usernameHash, ownerHash, access.itemIds);
      await debugLog(`POST /collection-items/actions/mark-books-uncompleted finished: changed=${changedCount}`);

      const result: MarkAllUncompletedApiResponseModel = { changedCount };
      response.send(result);
    })
  );
};
