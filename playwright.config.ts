import { defineConfig, devices } from '@playwright/test';

const databaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgresql://sf_app@localhost:5432/supportflow';
const caddyBin = process.env.CADDY_BIN ?? 'caddy';
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379/0';
const deviceCookieSecret =
  process.env.DEVICE_COOKIE_SECRET ?? 'e2e-device-secret-0123456789abcdef';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  reporter: 'line',
  use: {
    baseURL: 'http://127.0.0.1:8080',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile-360',
      use: { ...devices['Desktop Chrome'], viewport: { width: 360, height: 800 } },
    },
  ],
  webServer: [
    {
      command: 'node apps/api/dist/main.js',
      url: 'http://127.0.0.1:3000/health/live',
      reuseExistingServer: !process.env.CI,
      timeout: 30000,
      env: {
        NODE_ENV: 'test',
        PORT: '3000',
        DATABASE_URL: databaseUrl,
        REDIS_URL: redisUrl,
        ALLOWED_ORIGINS: 'http://127.0.0.1:8080',
        TRUSTED_PROXY_IPS: '127.0.0.1,::1',
        SESSION_COOKIE_SECURE: 'false',
        DEVICE_COOKIE_SECRET: deviceCookieSecret,
      },
    },
    {
      command: 'node apps/web/node_modules/next/dist/bin/next start apps/web -p 3001',
      url: 'http://127.0.0.1:3001/',
      reuseExistingServer: !process.env.CI,
      timeout: 30000,
      env: {
        NEXT_TELEMETRY_DISABLED: '1',
      },
    },
    {
      command: `${caddyBin} run --config infra/caddy/Caddyfile --adapter caddyfile`,
      url: 'http://127.0.0.1:8080/health/live',
      reuseExistingServer: !process.env.CI,
      timeout: 30000,
    },
  ],
});
