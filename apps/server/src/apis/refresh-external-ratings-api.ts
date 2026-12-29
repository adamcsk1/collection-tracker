import { API_PREFIX } from '@shared/constants/api-const';
import { RefreshExternalRatingsApiResponseModel } from '@shared/models/api-model';
import { getExternalMetadataRating } from '@shared/utils/external-metadata-ratings-util';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import {
  applyMetadataRefresh,
  findMetadataRefreshBatch,
  findMetadataRefreshTargets,
} from '../core/database/repositories/collection';
import { findAccessibleShareItemIds } from '../core/database/repositories/share-repository';
import { resolveCollectionOwner } from '../core/utils/collection-item-share-target-util';
import { getExternalMetadataProviderByName } from '../core/external-metadata/external-metadata-provider-factory';
import { jwtGuard } from '../core/jwt';
import { debugLog } from '../core/logger';
import { withErrorHandler } from '../core/utils/api-error-handler';

export const register = (app: FastifyInstance): void => {
  app.post(
    `${API_PREFIX}/collection-items/actions/refresh-external-ratings`,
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

      const targets = findMetadataRefreshTargets(db, ownerHash, access?.itemIds, 'book');
      const totalItems = targets.length;
      const batchSize = 50;

      await debugLog(`POST /collection-items/actions/refresh-external-ratings started: ${totalItems} items to check`);

      let fixed = 0;
      let errors = 0;

      for (let offset = 0; offset < totalItems; offset += batchSize) {
        const batch = targets.slice(offset, offset + batchSize);
        const items = findMetadataRefreshBatch(db, batch);
        errors += batch.length - items.length;
        for (const item of items) {
          const logId = item.imdb_id ?? item.external_item_id;

          const provider = getExternalMetadataProviderByName(item.external_provider);
          if (!provider || !item.external_item_id) {
            await debugLog(`[${logId}] External metadata provider or item ID unavailable`);
            errors++;
            continue;
          }

          await debugLog(`[${logId}] Fetching external ratings`);
          let metadataItem: Awaited<ReturnType<typeof provider.getItem>>;
          try {
            metadataItem = await provider.getItem(item.external_item_id);
          } catch {
            errors++;
            continue;
          }

          if (
            !metadataItem?.providerItemId ||
            metadataItem.provider !== item.external_provider ||
            metadataItem.providerItemId !== item.external_item_id
          ) {
            await debugLog(`[${logId}] No external metadata item available`);
            errors++;
            continue;
          }

          const ratings = {
            rate: getExternalMetadataRating(metadataItem.ratings, 'Internet Movie Database') || item.rate,
            rottenTomatoesRate: getExternalMetadataRating(metadataItem.ratings, 'Rotten Tomatoes'),
            metacriticRate: getExternalMetadataRating(metadataItem.ratings, 'Metacritic'),
          };

          if (
            ratings.rate === item.rate &&
            ratings.rottenTomatoesRate === item.rotten_tomatoes_rate &&
            ratings.metacriticRate === item.metacritic_rate
          ) {
            await debugLog(`[${logId}] Ratings are unchanged`);
            continue;
          }

          await debugLog(`[${logId}] Ratings changed, updating item`);
          if (applyMetadataRefresh(db, request.usernameHash, item, ratings)) fixed++;
          else errors++;
        }
      }

      await debugLog(
        `POST /collection-items/actions/refresh-external-ratings finished: checked=${totalItems}, fixed=${fixed}, errors=${errors}`
      );

      const result: RefreshExternalRatingsApiResponseModel = {
        count: totalItems,
        checked: totalItems,
        fixed,
        errors,
      };

      response.send(result);
    })
  );
};
