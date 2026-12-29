import { API_PREFIX } from '@shared/constants/api-const';
import { isExternalItemIdentitySourceName } from '@shared/utils/external-metadata-provider-util';
import { RefreshTrackingSeasonsApiResponseModel } from '@shared/models/api-model';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import { syncTrackingCompletedTagByExternalId } from '../core/database/repositories/collection';
import {
  findTrackingSeasonsByExternalId,
  replaceTrackingSeasonsByExternalId,
} from '../core/database/repositories/tracking-season-repository';
import { findCompletedEpisodesByExternalId } from '../core/database/repositories/series-completed-episodes-repository';
import { recheckTrackingSeriesUpdate, resolveTrackingSeriesTarget } from '../core/utils/tracking-series-target-util';
import { jwtGuard } from '../core/jwt';
import { fetchSeriesSeasonMetadata } from '../core/external-metadata/series-season-metadata';
import { withErrorHandler } from '../core/utils/api-error-handler';

export const register = (app: FastifyInstance): void => {
  const handler = withErrorHandler(async (request, response) => {
    const { externalIdentitySource, externalIdentityId } = request.params as Record<string, string>;
    if (!isExternalItemIdentitySourceName(externalIdentitySource)) return response.code(400).send();
    const db = getDatabase();
    const query = (request.query ?? {}) as Record<string, unknown>;
    const target = resolveTrackingSeriesTarget(
      db,
      request.usernameHash,
      query.ownerShareCode,
      externalIdentitySource,
      externalIdentityId,
      'update'
    );
    if (target.status !== 200) return response.code(target.status).send();
    const trackerItem = target.item;

    const trackerExternalItemId = trackerItem.external_item_id ?? trackerItem.imdb_id;
    if (!trackerExternalItemId) return response.code(404).send();

    const metadata = await fetchSeriesSeasonMetadata(trackerItem.external_provider, trackerExternalItemId).catch(
      () => undefined
    );
    const result = db.transaction((): RefreshTrackingSeasonsApiResponseModel | number => {
      const status = recheckTrackingSeriesUpdate(
        db,
        request.usernameHash,
        trackerItem,
        trackerExternalItemId,
        'refresh'
      );
      if (status !== 200) return status;
      if (!metadata?.seasons.length || metadata.partial) return 502;

      // Older providers cannot flag partial results. Only a manual edit may remove saved episodes.
      const identity = [db, target.ownerHash, trackerItem.external_provider, trackerExternalItemId] as const;
      const counts = new Map(metadata.seasons.map(({ season, episodes }) => [season, episodes]));
      const completedEpisodes = findCompletedEpisodesByExternalId(...identity);
      if (
        findTrackingSeasonsByExternalId(...identity).some(
          ({ season, episodes }) => (counts.get(season) ?? 0) < episodes
        ) ||
        completedEpisodes.some(({ season, episode }) => (counts.get(season) ?? 0) < episode)
      )
        return 502;

      const seasons = replaceTrackingSeasonsByExternalId(...identity, metadata.seasons);
      const item = syncTrackingCompletedTagByExternalId(...identity)!;
      return { seasons, item, completedEpisodes };
    })();
    if (typeof result === 'number') return response.code(result).send();
    response.send(result);
  });

  app.post(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId/tracking/seasons/refresh`,
    { preHandler: jwtGuard },
    handler
  );
};
