import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { coverageExclude } from '../../vitest.coverage-exclude.mts';

export default defineConfig({
  root: resolve(import.meta.dirname, '../..'),
  cacheDir: 'node_modules/.vitest/apps/mcp',
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'node',
    testTimeout: 30000,
    include: ['apps/mcp/src/**/*.spec.ts', 'apps/server/test/mcp-contract.spec.ts'],
    setupFiles: ['vitest.setup.ts'],
    coverage: {
      enabled: true,
      provider: 'v8',
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage/apps/mcp',
      include: ['apps/mcp/src/**/*.ts'],
      exclude: [...coverageExclude],
    },
  },
});
