import { API_PREFIX } from '@shared/constants/api-const';
import { CreateApiRequestModel, CreateApiResponseModel } from '@shared/models/api-model';
import { createCollectionItemTagValidation } from '@shared/utils/collection-item-tag-validation-util';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import {
  findCollectionItemByCanonicalItemId,
  findCollectionItemByExternalId,
  hasConflictingCanonicalItems,
  insertCollectionItem,
} from '../core/database/repositories/collection';
import { resolveCanonicalItemIds } from '../core/database/repositories/external-item-identity-repository';
import { canAccessShare, selectCreatedCollectionItem } from '../core/database/repositories/share-repository';
import { resolveCollectionOwner } from '../core/utils/collection-item-share-target-util';
import { jwtGuard } from '../core/jwt';
import { initializeCreatedTrackingSeries } from '../core/utils/tracking-series-target-util';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { getItemHash, normalizeItem } from '../core/utils/collection-item-util';
import { parseListType } from '../core/utils/query-parse-util';

export const register = (app: FastifyInstance): void => {
  app.post(
    `${API_PREFIX}/collection-items`,
    { preHandler: jwtGuard },
    withErrorHandler(async (request, response) => {
      if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
        return response.code(400).send();
      }
      const body = request.body as CreateApiRequestModel;
      const item = normalizeItem(body);
      const listType = body.listType === undefined ? 'library' : parseListType(body.listType);
      if (!item || !listType) {
        return response.code(400).send();
      }

      const tagValidationError = createCollectionItemTagValidation({
        contentType: item.contentType,
        favorite: item.favorite,
        listType,
        targetOwnerShareCode: body.targetOwnerShareCode,
      });
      if (tagValidationError) return response.code(400).send();

      const db = getDatabase();
      const targetOwnerHash = resolveCollectionOwner(db, request.usernameHash, body.targetOwnerShareCode);
      if (typeof targetOwnerHash === 'number') return response.code(targetOwnerHash).send();

      if (!canAccessShare(db, request.usernameHash, targetOwnerHash, listType, item.contentType, 'create')) {
        return response.code(403).send();
      }

      const canonicalItemIds = resolveCanonicalItemIds(
        db,
        targetOwnerHash,
        item.externalProvider,
        item.externalItemId,
        item.externalIds
      );
      const existingItem =
        canonicalItemIds
          .map((canonicalItemId) => findCollectionItemByCanonicalItemId(db, targetOwnerHash, canonicalItemId, listType))
          .find((collectionItem) => !!collectionItem) ??
        findCollectionItemByExternalId(db, targetOwnerHash, item.externalProvider, item.externalItemId, listType);
      if (existingItem || hasConflictingCanonicalItems(db, targetOwnerHash, canonicalItemIds)) {
        return response.code(409).send();
      }

      const hash = getItemHash(item);
      const createdItem = db.transaction(() => {
        const insertedItem = insertCollectionItem(db, targetOwnerHash, hash, item, listType, {
          viewerUsernameHash: request.usernameHash,
        });
        if (targetOwnerHash !== request.usernameHash) {
          const insertedRow = findCollectionItemByExternalId(
            db,
            targetOwnerHash,
            item.externalProvider,
            item.externalItemId,
            listType
          )!;
          selectCreatedCollectionItem(db, targetOwnerHash, request.usernameHash, insertedRow.id);
        }
        return insertedItem;
      })();

      const result: CreateApiResponseModel = {
        item:
          listType === 'tracking' && item.contentType === 'series'
            ? await initializeCreatedTrackingSeries(db, request.usernameHash, targetOwnerHash, createdItem)
            : createdItem,
      };
      response.send(result);
    })
  );
};
