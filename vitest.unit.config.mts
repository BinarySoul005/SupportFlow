import { defineConfig, mergeConfig } from 'vitest/config';
import { sharedConfig } from './vitest.shared.mts';

export default mergeConfig(
  sharedConfig,
  defineConfig({
    test: {
      name: 'unit',
      environment: 'node',
      include: ['apps/api/test/unit/**/*.test.ts', 'packages/*/test/unit/**/*.test.ts'],
    },
  }),
);
