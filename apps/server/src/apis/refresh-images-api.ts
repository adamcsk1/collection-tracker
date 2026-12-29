import { API_PREFIX } from '@shared/constants/api-const';
import { RefreshImagesApiResponseModel } from '@shared/models/api-model';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import {
  applyMetadataRefresh,
  findMetadataRefreshBatch,
  findMetadataRefreshTargets,
} from '../core/database/repositories/collection';
import { findAccessibleShareItemIds } from '../core/database/repositories/share-repository';
import { resolveCollectionOwner } from '../core/utils/collection-item-share-target-util';
import { fetchAndCacheImage } from '../core/image/image-proxy';
import { jwtGuard } from '../core/jwt';
import { debugLog } from '../core/logger';
import { getExternalMetadataProviderByName } from '../core/external-metadata/external-metadata-provider-factory';
import { withErrorHandler } from '../core/utils/api-error-handler';

export const register = (app: FastifyInstance): void => {
  app.post(
    `${API_PREFIX}/collection-items/actions/refresh-images`,
    { preHandler: jwtGuard },
    withErrorHandler(async (request, response) => {
      const db = getDatabase();
      const query = (request.query ?? {}) as Record<string, unknown>;
      const ownerHash = resolveCollectionOwner(db, request.usernameHash, query.ownerShareCode);
      if (typeof ownerHash === 'number') return response.code(ownerHash).send();

      const sharedOperation = ownerHash !== request.usernameHash;
      const access = sharedOperation
        ? findAccessibleShareItemIds(db, request.usernameHash, ownerHash, 'library', ['movie', 'series'], 'update')
        : undefined;
      if (access && !access.authorized) {
        return response.code(403).send();
      }

      const targets = findMetadataRefreshTargets(db, ownerHash, access?.itemIds);
      const totalItems = targets.length;
      const batchSize = 50;

      await debugLog(`POST /collection-items/actions/refresh-images started: ${totalItems} items to check`);

      let fixed = 0;
      let errors = 0;

      for (let offset = 0; offset < totalItems; offset += batchSize) {
        const batch = targets.slice(offset, offset + batchSize);
        const items = findMetadataRefreshBatch(db, batch);
        errors += batch.length - items.length;
        for (const item of items) {
          const logId = item.imdb_id ?? item.external_item_id;
          await debugLog(`[${logId}] Checking image availability: ${item.image}`);
          const imageAvailable = await fetchAndCacheImage(item.image);

          if (imageAvailable) {
            await debugLog(`[${logId}] Image is available`);
            continue;
          }

          await debugLog(`[${logId}] Image missing, fetching external metadata`);
          const provider = getExternalMetadataProviderByName(item.external_provider);
          if (!provider || !item.external_item_id) {
            await debugLog(`[${logId}] External metadata provider or item ID unavailable`);
            errors++;
            continue;
          }

          let metadataItem: Awaited<ReturnType<typeof provider.getItem>>;
          try {
            metadataItem = await provider.getItem(item.external_item_id);
          } catch {
            errors++;
            continue;
          }

          if (
            metadataItem?.providerItemId &&
            metadataItem.provider === item.external_provider &&
            metadataItem.providerItemId === item.external_item_id &&
            metadataItem.poster &&
            metadataItem.poster !== item.image
          ) {
            await debugLog(`[${logId}] New poster found, updating item`);
            if (applyMetadataRefresh(db, request.usernameHash, item, { image: metadataItem.poster })) fixed++;
            else errors++;
          } else {
            await debugLog(`[${logId}] No new poster available from external metadata`);
            errors++;
          }
        }
      }

      await debugLog(
        `POST /collection-items/actions/refresh-images finished: checked=${totalItems}, fixed=${fixed}, errors=${errors}`
      );

      const result: RefreshImagesApiResponseModel = {
        count: totalItems,
        checked: totalItems,
        fixed,
        errors,
      };

      response.send(result);
    })
  );
};
