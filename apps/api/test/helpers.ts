import { loadEnv } from '../src/config/env.js';
import type { Env } from '../src/config/env.js';

export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgresql://sf_app@localhost:5432/supportflow';

export const unreachableDatabaseUrl = 'postgresql://sf_app@127.0.0.1:1/supportflow';

export const TEST_ORIGIN = 'http://localhost:8080';

export const TEST_REDIS_URL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379/0';

export const TEST_DEVICE_SECRET = 'test-device-secret-0123456789abcdef';

export function envFor(
  databaseUrl: string,
  overrides: Partial<Record<keyof Env, string | number | boolean>> = {},
): Env {
  const source: NodeJS.ProcessEnv = {
    DATABASE_URL: databaseUrl,
    REDIS_URL: TEST_REDIS_URL,
    DEVICE_COOKIE_SECRET: TEST_DEVICE_SECRET,
    ALLOWED_ORIGINS: TEST_ORIGIN,
    SESSION_COOKIE_SECURE: 'false',
  };
  for (const [key, value] of Object.entries(overrides)) {
    source[key] = String(value);
  }
  return loadEnv(source);
}
