import { defineConfig } from '@playwright/test';

const port = 4010;
const databaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgresql://sf_app@localhost:5432/supportflow';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  reporter: 'line',
  use: {
    baseURL: `http://127.0.0.1:${String(port)}`,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node apps/api/dist/main.js',
    url: `http://127.0.0.1:${String(port)}/health/live`,
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
    env: {
      NODE_ENV: 'test',
      PORT: String(port),
      DATABASE_URL: databaseUrl,
    },
  },
});
