import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Client } from 'pg';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const PRISMA_CLI = path.join(ROOT, 'node_modules/prisma/build/index.js');
const PRISMA_CONFIG = path.join(ROOT, 'packages/database/prisma.config.ts');

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.length === 0) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

async function main(): Promise<void> {
  const adminDatabaseUrl = requireEnv('ADMIN_DATABASE_URL');
  const migrationDatabaseUrl = requireEnv('MIGRATION_DATABASE_URL');

  const client = new Client({ connectionString: adminDatabaseUrl });
  await client.connect();

  let granted = false;
  let migrationStatus: number;
  let cleanupError: unknown = null;

  try {
    await client.query('GRANT sf_lookup TO sf_migrator WITH INHERIT FALSE, SET TRUE');
    granted = true;

    const result = spawnSync(
      process.execPath,
      [PRISMA_CLI, 'migrate', 'deploy', '--config', PRISMA_CONFIG],
      {
        cwd: ROOT,
        env: { ...process.env, MIGRATION_DATABASE_URL: migrationDatabaseUrl },
        stdio: 'inherit',
      },
    );
    if (result.error !== undefined) {
      throw result.error;
    }
    migrationStatus = result.status ?? 1;
  } finally {
    if (granted) {
      try {
        await client.query('REVOKE sf_lookup FROM sf_migrator');
      } catch (error: unknown) {
        cleanupError = error;
      }
    }
    await client.end();
  }

  if (cleanupError !== null) {
    if (cleanupError instanceof Error) {
      throw cleanupError;
    }
    throw new Error('Failed to revoke sf_lookup from sf_migrator');
  }
  if (migrationStatus !== 0) {
    process.exitCode = migrationStatus;
  }
}

try {
  await main();
} catch (error: unknown) {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(message);
  process.exitCode = 1;
}
