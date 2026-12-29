import { API_PREFIX } from '@shared/constants/api-const';
import { MarkAllUncompletedApiResponseModel } from '@shared/models/api-model';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { syncTrackingCompletedTagByExternalId } from '../core/database/repositories/collection';
import {
  findOwnTrackingItems,
  findTrackingItemsForLibrarySeries,
} from '../core/database/repositories/tracking-series-repository';
import { clearCompletedEpisodesByItemId } from '../core/database/repositories/series-completed-episodes-repository';
import { findAccessibleShareItemIds } from '../core/database/repositories/share-repository';
import { resolveCollectionOwner } from '../core/utils/collection-item-share-target-util';
import { jwtGuard } from '../core/jwt';
import { debugLog } from '../core/logger';
import { withErrorHandler } from '../core/utils/api-error-handler';

export const register = (app: FastifyInstance): void => {
  const handler = withErrorHandler(async (request, response) => {
    const db = getDatabase();
    const query = (request.query ?? {}) as Record<string, unknown>;
    const ownerHash = resolveCollectionOwner(db, request.usernameHash, query.ownerShareCode);
    if (typeof ownerHash === 'number') return response.code(ownerHash).send();

    const access = findAccessibleShareItemIds(db, request.usernameHash, ownerHash, 'library', ['series'], 'read');
    if (!access.authorized) {
      return response.code(403).send();
    }

    void debugLog(
      `POST /collection-items/actions/mark-series-uncompleted source owner resolved: ownerShareCode=${query.ownerShareCode ?? ''}, requester=${request.usernameHash}, sourceOwner=${ownerHash}`
    );
    let changedCount = 0;
    const selectedOwnLibrary = query.ownerShareCode === undefined;
    const trackerItems = selectedOwnLibrary
      ? findOwnTrackingItems(db, request.usernameHash)
      : findTrackingItemsForLibrarySeries(db, request.usernameHash, ownerHash, access.itemIds);

    db.transaction(() => {
      for (const item of trackerItems) {
        const cleared = clearCompletedEpisodesByItemId(db, item.itemId);
        if (!cleared && !item.watchedAt) continue;
        syncTrackingCompletedTagByExternalId(db, request.usernameHash, item.externalProvider, item.externalItemId);
        changedCount++;
      }
    })();
    await debugLog(`POST /collection-items/actions/mark-series-uncompleted finished: changed=${changedCount}`);

    const result: MarkAllUncompletedApiResponseModel = { changedCount };
    response.send(result);
  });

  app.post(`${API_PREFIX}/collection-items/actions/mark-series-uncompleted`, { preHandler: jwtGuard }, handler);
};
