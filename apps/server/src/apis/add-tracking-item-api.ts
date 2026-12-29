import { API_PREFIX } from '@shared/constants/api-const';
import { TrackingApiResponseModel } from '@shared/models/api-model';
import type { FastifyInstance } from 'fastify';
import { getDatabase } from '../core/database/database';
import {
  copyItemToTracking,
  findCollectionItemByExternalIdOrCanonicalItemId,
} from '../core/database/repositories/collection';
import { canAccessShare } from '../core/database/repositories/share-repository';
import { resolveCollectionOwner } from '../core/utils/collection-item-share-target-util';
import { completeTrackingSeries, initializeCreatedTrackingSeries } from '../core/utils/tracking-series-target-util';
import { jwtGuard } from '../core/jwt';
import { withErrorHandler } from '../core/utils/api-error-handler';
import { isValidCollectionIdentity } from '../core/utils/collection-item-util';
import { parseBoolean, parseListType } from '../core/utils/query-parse-util';

export const register = (app: FastifyInstance): void => {
  const handler = withErrorHandler(async (request, response) => {
    const { externalIdentitySource, externalIdentityId } = request.params as Record<string, string>;
    const query = (request.query ?? {}) as Record<string, unknown>;
    if (!isValidCollectionIdentity(externalIdentitySource, externalIdentityId)) return response.code(400).send();
    const sourceListType = query.sourceListType === undefined ? 'library' : parseListType(query.sourceListType);
    const completeSeries =
      typeof query.completeSeries === 'boolean' ? query.completeSeries : parseBoolean(query.completeSeries);
    if (query.completeSeries !== undefined && completeSeries === undefined) return response.code(400).send();
    if (
      sourceListType !== 'up-next' &&
      sourceListType !== 'library' &&
      sourceListType !== 'books' &&
      sourceListType !== 'music'
    ) {
      return response.code(400).send();
    }

    const db = getDatabase();
    const ownerHash = resolveCollectionOwner(db, request.usernameHash, query.ownerShareCode);
    if (typeof ownerHash === 'number') return response.code(ownerHash).send();

    const moveFromUpNext = sourceListType === 'up-next' && ownerHash === request.usernameHash;
    const sourceRow = findCollectionItemByExternalIdOrCanonicalItemId(
      db,
      ownerHash,
      externalIdentitySource,
      externalIdentityId,
      sourceListType
    );
    if (!sourceRow) return response.code(404).send();

    if (
      !canAccessShare(
        db,
        request.usernameHash,
        ownerHash,
        sourceRow.list_type,
        sourceRow.content_type,
        'read',
        sourceRow.id
      )
    ) {
      return response.code(403).send();
    }
    const markCompleted = query.markCompleted === true || query.markCompleted === 'true';
    if (completeSeries && (sourceListType !== 'library' || sourceRow.content_type !== 'series'))
      return response.code(400).send();
    const copied = copyItemToTracking(db, request.usernameHash, sourceRow, markCompleted, moveFromUpNext);
    if (!copied) return response.code(409).send();
    if (completeSeries) {
      const { externalProvider, externalItemId } = copied.item;
      const result = await completeTrackingSeries(
        db,
        request.usernameHash,
        undefined,
        externalProvider,
        externalItemId
      );
      if (typeof result === 'number') return response.code(result).send();
      return response.send({ item: result.item });
    }
    const result: TrackingApiResponseModel = {
      item:
        copied.created && copied.item.contentType === 'series'
          ? await initializeCreatedTrackingSeries(db, request.usernameHash, request.usernameHash, copied.item)
          : copied.item,
    };
    response.send(result);
  });

  app.post(
    `${API_PREFIX}/collection-items/:externalIdentitySource/:externalIdentityId/tracking`,
    { preHandler: jwtGuard },
    handler
  );
};
