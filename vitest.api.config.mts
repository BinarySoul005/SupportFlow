import { defineConfig, mergeConfig } from 'vitest/config';
import { sharedConfig } from './vitest.shared.mts';

export default mergeConfig(
  sharedConfig,
  defineConfig({
    test: {
      name: 'api',
      environment: 'node',
      include: ['apps/api/test/api/**/*.test.ts', 'packages/*/test/api/**/*.test.ts'],
    },
  }),
);
