import { API_PREFIX } from '@shared/constants/api-const';
import { ChangeApiRequestModel, ChangeApiResponseModel } from '@shared/models/api-model';
import { changeCollectionItemTagValidation } from '@shared/utils/collection-item-tag-validation-util';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import {
  findCollectionItemByExternalId,
  findCollectionItemByExternalIdOrCanonicalItemId,
  findCollectionItemByImdbId,
  findCollectionItemByCanonicalItemId,
  hasConflictingCanonicalItems,
  syncTrackingCompletedTagByExternalId,
  updateCollectionItemByRow,
} from '../core/database/repositories/collection';
import { getApiItemHash } from '../core/database/repositories/collection/collection-mapper';
import { resolveCanonicalItemIds } from '../core/database/repositories/external-item-identity-repository';
import { canAccessShare } from '../core/database/repositories/share-repository';
import { hasSeriesTrackingData } from '../core/database/repositories/tracking-season-repository';
import { resolveCollectionOwner } from '../core/utils/collection-item-share-target-util';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { getItemHash, isValidCollectionIdentity, normalizeItem } from '../core/utils/collection-item-util';
import { parseListType } from '../core/utils/query-parse-util';

export const register = (app: FastifyInstance): void => {
  app.put(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId`,
    { preHandler: jwtGuard },
    withErrorHandler(async (request, response) => {
      const { externalIdentitySource, externalIdentityId } = request.params as Record<string, string>;
      if (!isValidCollectionIdentity(externalIdentitySource, externalIdentityId)) return response.code(400).send();
      const body = request.body as ChangeApiRequestModel;
      const item = normalizeItem(body);
      if (!item || typeof body.hash !== 'string') {
        return response.code(400).send();
      }

      const db = getDatabase();
      const query = (request.query ?? {}) as Record<string, unknown>;
      const listType = query.listType === undefined ? 'library' : parseListType(query.listType);
      if (!listType) return response.code(400).send();
      const ownerHash = resolveCollectionOwner(db, request.usernameHash, query.ownerShareCode);
      if (typeof ownerHash === 'number') return response.code(ownerHash).send();

      const existingItem = findCollectionItemByExternalIdOrCanonicalItemId(
        db,
        ownerHash,
        externalIdentitySource,
        externalIdentityId,
        listType
      );
      if (!existingItem) {
        return response.code(404).send();
      }

      if (
        !canAccessShare(
          db,
          request.usernameHash,
          ownerHash,
          existingItem.list_type,
          existingItem.content_type,
          'update',
          existingItem.id
        )
      ) {
        return response.code(403).send();
      }
      if (ownerHash !== request.usernameHash && item.contentType !== existingItem.content_type) {
        return response.code(403).send();
      }

      if (getApiItemHash(existingItem) !== body.hash) {
        return response.code(409).send();
      }
      if (
        listType === 'tracking' &&
        existingItem.content_type === 'series' &&
        item.contentType !== 'series' &&
        hasSeriesTrackingData(db, existingItem.id)
      ) {
        return response.code(409).send();
      }

      const tagValidationError = changeCollectionItemTagValidation({
        contentType: item.contentType,
        favorite: item.favorite,
        listType,
        existingListType: existingItem.list_type,
        requesterIsOwner: ownerHash === request.usernameHash,
      });
      if (tagValidationError) {
        return response.code(400).send();
      }

      if (item.IMDbId && item.IMDbId !== existingItem.imdb_id) {
        const conflictItem = findCollectionItemByImdbId(db, ownerHash, item.IMDbId, listType);
        if (conflictItem) {
          return response.code(409).send();
        }
      }

      const externalConflictItem = findCollectionItemByExternalId(
        db,
        ownerHash,
        item.externalProvider,
        item.externalItemId,
        listType
      );
      if (externalConflictItem && externalConflictItem.id !== existingItem.id) {
        return response.code(409).send();
      }

      const canonicalItemIds = resolveCanonicalItemIds(
        db,
        ownerHash,
        item.externalProvider,
        item.externalItemId,
        item.externalIds
      );
      if (
        hasConflictingCanonicalItems(db, ownerHash, canonicalItemIds) ||
        canonicalItemIds.some((canonicalItemId) => {
          const match = findCollectionItemByCanonicalItemId(db, ownerHash, canonicalItemId, listType);
          return match && match.id !== existingItem.id;
        })
      ) {
        return response.code(409).send();
      }

      if (listType === 'tracking') {
        if (item.progressCurrent === undefined) item.progressCurrent = existingItem.progress_current;
        if (item.progressTotal === undefined) item.progressTotal = existingItem.progress_total;
        if (item.progressCurrent !== null && item.progressTotal !== null && item.progressCurrent > item.progressTotal)
          return response.code(400).send();
      }
      const itemWithPlan =
        item.plannedYear === undefined && existingItem.planned_year != null
          ? normalizeItem({ ...item, plannedYear: existingItem.planned_year })!
          : item;
      const newHash = getItemHash(itemWithPlan);
      let updatedItem = updateCollectionItemByRow(
        db,
        request.usernameHash,
        existingItem,
        newHash,
        itemWithPlan,
        listType
      );
      if (listType === 'tracking' && item.contentType === 'series') {
        updatedItem =
          syncTrackingCompletedTagByExternalId(db, ownerHash, item.externalProvider, item.externalItemId) ??
          updatedItem;
      }

      const result: ChangeApiResponseModel = { item: updatedItem! };
      response.send(result);
    })
  );
};
