import { loadEnv } from '../src/config/env.js';
import type { Env } from '../src/config/env.js';

export const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ??
  'postgresql://supportflow:supportflow@localhost:5432/supportflow';

export const unreachableDatabaseUrl =
  'postgresql://supportflow:supportflow@127.0.0.1:1/supportflow';

export function envFor(databaseUrl: string): Env {
  return loadEnv({ DATABASE_URL: databaseUrl });
}
