import { defineConfig, mergeConfig } from 'vitest/config';
import { sharedConfig } from './vitest.shared.mts';

export default mergeConfig(
  sharedConfig,
  defineConfig({
    test: {
      name: 'integration',
      environment: 'node',
      include: [
        'apps/api/test/integration/**/*.test.ts',
        'packages/*/test/integration/**/*.test.ts',
      ],
      testTimeout: 30000,
      fileParallelism: false,
    },
  }),
);
