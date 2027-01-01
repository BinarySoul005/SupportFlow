import { loadEnv } from '../src/config/env.js';
import type { Env } from '../src/config/env.js';

export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgresql://sf_app@localhost:5432/supportflow';

export const unreachableDatabaseUrl = 'postgresql://sf_app@127.0.0.1:1/supportflow';

export function envFor(
  databaseUrl: string,
  overrides: Partial<Record<keyof Env, string | number>> = {},
): Env {
  const source: NodeJS.ProcessEnv = { DATABASE_URL: databaseUrl };
  for (const [key, value] of Object.entries(overrides)) {
    source[key] = String(value);
  }
  return loadEnv(source);
}
