import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const MIGRATE_SCRIPT = path.join(ROOT, 'packages/database/scripts/migrate.ts');
const adminDatabaseUrl =
  process.env.ADMIN_DATABASE_URL ?? 'postgresql://postgres@localhost:5432/supportflow';

async function migratorIsLookupMember(): Promise<{
  member: boolean;
  rows: number;
}> {
  const client = new Client({ connectionString: adminDatabaseUrl });
  await client.connect();
  try {
    const member = await client.query<{ member: boolean }>(
      "SELECT pg_has_role('sf_migrator', 'sf_lookup', 'MEMBER') AS member",
    );
    const rows = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM pg_auth_members m
       JOIN pg_roles r ON r.oid = m.roleid
       JOIN pg_roles u ON u.oid = m.member
       WHERE r.rolname = 'sf_lookup' AND u.rolname = 'sf_migrator'`,
    );
    return { member: member.rows[0]?.member === true, rows: rows.rows[0]?.count ?? -1 };
  } finally {
    await client.end();
  }
}

describe('admin migration wrapper', () => {
  it('revokes sf_lookup from sf_migrator after a successful migration run', async () => {
    const before = await migratorIsLookupMember();
    expect(before).toEqual({ member: false, rows: 0 });

    const result = spawnSync(process.execPath, [MIGRATE_SCRIPT], {
      cwd: ROOT,
      env: { ...process.env, ADMIN_DATABASE_URL: adminDatabaseUrl },
      encoding: 'utf8',
    });
    expect(result.status, result.stderr).toBe(0);

    const after = await migratorIsLookupMember();
    expect(after).toEqual({ member: false, rows: 0 });
  });

  it('revokes sf_lookup from sf_migrator when the migration fails', async () => {
    const result = spawnSync(process.execPath, [MIGRATE_SCRIPT], {
      cwd: ROOT,
      env: {
        ...process.env,
        ADMIN_DATABASE_URL: adminDatabaseUrl,
        MIGRATION_DATABASE_URL: 'postgresql://sf_migrator:wrong@127.0.0.1:1/supportflow',
      },
      encoding: 'utf8',
    });
    expect(result.status).not.toBe(0);

    const after = await migratorIsLookupMember();
    expect(after).toEqual({ member: false, rows: 0 });
  });
});
