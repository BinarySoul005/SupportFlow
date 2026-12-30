import path from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    swc.vite({
      jsc: {
        target: 'es2022',
        parser: { syntax: 'typescript', decorators: true },
        transform: { legacyDecorator: true, decoratorMetadata: true },
        keepClassNames: true,
      },
      module: { type: 'es6' },
    }),
  ],
  resolve: {
    alias: {
      '@supportflow/contracts': path.resolve(
        import.meta.dirname,
        'packages/contracts/src/index.ts',
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['apps/api/test/**/*.test.ts', 'packages/*/test/**/*.test.ts'],
  },
});
