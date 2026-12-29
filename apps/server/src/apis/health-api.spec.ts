import { API_PREFIX } from '@shared/constants/api-const';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../test/mocks/build-app-mock';
import { mockResponse } from '../../test/mocks/response-mock';

vi.mock('@server/core/health/health', () => ({
  getHealth: vi.fn().mockResolvedValue({ status: 'warn', memory: { usedPercent: 85 } }),
}));

describe('health-api', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns only aggregate status publicly', async () => {
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({}, response);
    const { register } = await import('./health-api');

    register(app);
    await handlerPromise();

    expect(response.send).toHaveBeenCalledWith({ status: 'warn' });
    expect(response.header).toHaveBeenCalledWith('X-Tracker-Write-Contract', '4');
  });

  it('advertises the write contract on HEAD without collecting diagnostics', async () => {
    const response = mockResponse();
    const { app, handlerPromise } = buildApp({ method: 'HEAD' }, response);
    const { register } = await import('./health-api');
    const { getHealth } = await import('@server/core/health/health');
    vi.mocked(getHealth).mockClear();
    register(app);
    await handlerPromise();
    expect(getHealth).not.toHaveBeenCalled();
    expect(response.header).toHaveBeenCalledWith('X-Tracker-Write-Contract', '4');
    expect(response.send).toHaveBeenCalledWith();
  });

  it('registers the dedicated health rate limit', async () => {
    vi.stubEnv('HEALTH_RATE_LIMIT', '123');
    const { app } = buildApp({}, mockResponse());
    const { register } = await import('./health-api');

    register(app);

    expect(app.get).toHaveBeenCalledWith(
      `${API_PREFIX}/health`,
      {
        preHandler: expect.any(Function),
        config: { rateLimit: { max: 123, timeWindow: '1 minute', groupId: 'health' } },
      },
      expect.any(Function)
    );
  });
});
