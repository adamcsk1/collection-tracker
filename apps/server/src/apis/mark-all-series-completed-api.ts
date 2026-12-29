import { API_PREFIX } from '@shared/constants/api-const';
import { MarkAllSeriesCompletedApiResponseModel } from '@shared/models/api-model';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import {
  findCollectionItemByExternalId,
  syncTrackingCompletedTagByExternalId,
} from '../core/database/repositories/collection';
import {
  findExactTrackingSeriesId,
  findTrackingSeasonsByExternalId,
  initializeTrackingSeasonsByExternalId,
} from '../core/database/repositories/tracking-season-repository';
import {
  findOwnTrackingItems,
  findTrackingItemsForLibrarySeries,
  markAllSeriesAsCompleted,
} from '../core/database/repositories/tracking-series-repository';
import { markAllEpisodesCompletedByExternalId } from '../core/database/repositories/series-completed-episodes-repository';
import { findAccessibleShareItemIds } from '../core/database/repositories/share-repository';
import { resolveCollectionOwner } from '../core/utils/collection-item-share-target-util';
import { jwtGuard } from '../core/jwt';
import { debugLog } from '../core/logger';
import { tryFetchSeriesSeasonMetadata } from '../core/external-metadata/series-season-metadata';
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
      `POST /collection-items/actions/mark-series-completed source owner resolved: ownerShareCode=${query.ownerShareCode ?? ''}, requester=${request.usernameHash}, sourceOwner=${ownerHash}`
    );
    const insertedItems = markAllSeriesAsCompleted(db, request.usernameHash, ownerHash, access.itemIds);
    const selectedOwnLibrary = query.ownerShareCode === undefined;

    // Snapshot the entire target set before the first fetch. Imports replace rows, even for identical IDs.
    const insertedIds = new Set(
      insertedItems.map((item) =>
        findExactTrackingSeriesId(db, request.usernameHash, item.externalProvider, item.externalItemId)
      )
    );
    const trackerItems = selectedOwnLibrary
      ? findOwnTrackingItems(db, request.usernameHash)
      : findTrackingItemsForLibrarySeries(db, request.usernameHash, ownerHash, access.itemIds);
    let progressChangedCount = 0;

    for (const { externalProvider, externalItemId, itemId, hash, progressRevision } of trackerItems) {
      const needsMetadata = insertedIds.has(itemId);
      if (
        needsMetadata &&
        findExactTrackingSeriesId(db, request.usernameHash, externalProvider, externalItemId) !== itemId
      )
        continue;
      const fetched = needsMetadata ? await tryFetchSeriesSeasonMetadata(externalProvider, externalItemId) : undefined;
      const current = findCollectionItemByExternalId(
        db,
        request.usernameHash,
        externalProvider,
        externalItemId,
        'tracking'
      );
      if (current?.id !== itemId || current.content_type !== 'series' || current.progress_revision !== progressRevision)
        continue;
      const seasons = fetched
        ? initializeTrackingSeasonsByExternalId(
            db,
            request.usernameHash,
            externalProvider,
            externalItemId,
            itemId,
            hash,
            fetched
          )
        : findTrackingSeasonsByExternalId(db, request.usernameHash, externalProvider, externalItemId);
      if (!seasons?.length) continue;

      const completion = markAllEpisodesCompletedByExternalId(
        db,
        request.usernameHash,
        externalProvider,
        externalItemId,
        seasons
      );
      if (!completion) continue;
      const syncedItem = syncTrackingCompletedTagByExternalId(
        db,
        request.usernameHash,
        externalProvider,
        externalItemId
      );
      if (completion.changed || Boolean(current.watched_at) !== Boolean(syncedItem?.watchedAt)) {
        progressChangedCount++;
      }
    }
    await debugLog(
      `POST /collection-items/actions/mark-series-completed finished: tracked=${insertedItems.length}, progressChanged=${progressChangedCount}`
    );

    const result: MarkAllSeriesCompletedApiResponseModel = {
      trackedCount: insertedItems.length,
      progressChangedCount,
    };
    response.send(result);
  });

  app.post(`${API_PREFIX}/collection-items/actions/mark-series-completed`, { preHandler: jwtGuard }, handler);
};
