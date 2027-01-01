import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

const ROOT = path.resolve(import.meta.dirname, '..');
const MIGRATOR_PASSWORD = 'sf_migrator_integration';
const APP_PASSWORD = 'sf_app_integration';

function run(command: string, args: string[], env: NodeJS.ProcessEnv): void {
  execFileSync(command, args, { cwd: ROOT, env, stdio: 'inherit' });
}

function runIntegrationTests(env: NodeJS.ProcessEnv): void {
  run(
    process.execPath,
    [path.join(ROOT, 'node_modules/vitest/vitest.mjs'), 'run', '--project', 'integration'],
    env,
  );
}

async function main(): Promise<void> {
  run(
    process.execPath,
    [
      path.join(ROOT, 'node_modules/prisma/build/index.js'),
      'generate',
      '--config',
      path.join(ROOT, 'packages/database/prisma.config.ts'),
    ],
    process.env,
  );

  run(
    process.execPath,
    [
      path.join(ROOT, 'node_modules/typescript/bin/tsc'),
      '-p',
      path.join(ROOT, 'packages/database/tsconfig.build.json'),
    ],
    process.env,
  );

  const existingDatabaseUrl = process.env.TEST_DATABASE_URL;
  if (existingDatabaseUrl !== undefined && existingDatabaseUrl.length > 0) {
    runIntegrationTests(process.env);
    return;
  }

  const container = await new PostgreSqlContainer('postgres:16.16')
    .withDatabase('supportflow')
    .withUsername('postgres')
    .withPassword('postgres')
    .start();
  try {
    const host = container.getHost();
    const port = container.getMappedPort(5432);
    const adminUrl = `postgresql://postgres:postgres@${host}:${String(port)}/supportflow`;
    const migratorUrl = `postgresql://sf_migrator:${MIGRATOR_PASSWORD}@${host}:${String(port)}/supportflow`;
    const appUrl = `postgresql://sf_app:${APP_PASSWORD}@${host}:${String(port)}/supportflow`;

    run(process.execPath, [path.join(ROOT, 'packages/database/scripts/bootstrap-roles.ts')], {
      ...process.env,
      ADMIN_DATABASE_URL: adminUrl,
      SF_MIGRATOR_PASSWORD: MIGRATOR_PASSWORD,
      SF_APP_PASSWORD: APP_PASSWORD,
    });

    run(
      process.execPath,
      [
        path.join(ROOT, 'node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--config',
        path.join(ROOT, 'packages/database/prisma.config.ts'),
      ],
      {
        ...process.env,
        MIGRATION_DATABASE_URL: migratorUrl,
      },
    );

    runIntegrationTests({
      ...process.env,
      TEST_DATABASE_URL: appUrl,
      APP_DATABASE_URL: appUrl,
      MIGRATION_DATABASE_URL: migratorUrl,
    });
  } finally {
    await container.stop();
  }
}

try {
  await main();
} catch (error: unknown) {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
  console.error(message);
  process.exitCode = 1;
}
