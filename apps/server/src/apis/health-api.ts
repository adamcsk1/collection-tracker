import { API_PREFIX, WRITE_CONTRACT_HEADER, WRITE_CONTRACT_VERSION } from '@shared/constants/api-const';
import type { FastifyInstance } from 'fastify';
import { getHealth } from '@server/core/health/health';
import { HEALTH_RATE_LIMIT_GROUP_ID } from '../core/constants/rate-limit-const';
import { getGroupedRateLimitHook, getHealthRateLimit } from '../core/utils/rate-limit-util';

export const register = (app: FastifyInstance): void => {
  const rateLimit = getHealthRateLimit();
  app.get(
    `${API_PREFIX}/health`,
    {
      preHandler: getGroupedRateLimitHook(app, HEALTH_RATE_LIMIT_GROUP_ID, rateLimit),
      config: { rateLimit: { max: rateLimit, timeWindow: '1 minute', groupId: HEALTH_RATE_LIMIT_GROUP_ID } },
    },
    async (request, response) => {
      response.header(WRITE_CONTRACT_HEADER, WRITE_CONTRACT_VERSION);
      if (request.method === 'HEAD') return response.send();
      const { status } = await getHealth();
      response.send({ status });
    }
  );
};
