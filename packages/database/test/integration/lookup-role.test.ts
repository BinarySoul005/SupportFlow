import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/client.js';
import type { Database } from '../../src/client.js';

const appDatabaseUrl =
  process.env.APP_DATABASE_URL ??
  process.env.TEST_DATABASE_URL ??
  'postgresql://sf_app@localhost:5432/supportflow';

let pool: Pool;
let db: Database;

beforeAll(() => {
  pool = new Pool({ connectionString: appDatabaseUrl, max: 4 });
  db = createDatabase(appDatabaseUrl);
});

afterAll(async () => {
  await db.close();
  await pool.end();
});

async function seedUser(prefix: string): Promise<string> {
  const user = await db.transaction((tx) =>
    tx.user.create({
      data: {
        email: `${prefix}-${randomUUID()}@example.com`,
        passwordHash: 'fake:password',
        name: prefix,
      },
      select: { id: true },
    }),
  );
  return user.id;
}

async function seedOrganization(prefix: string): Promise<string> {
  const id = randomUUID();
  await db.withTenant(id, (tx) =>
    tx.organization.create({ data: { id, name: prefix, slug: `${prefix}-${randomUUID()}` } }),
  );
  return id;
}

async function seedMembership(
  organizationId: string,
  userId: string,
  role: 'owner' | 'admin' | 'agent',
  status: 'active' | 'suspended' = 'active',
): Promise<string> {
  const membership = await db.withTenant(organizationId, (tx) =>
    tx.membership.create({
      data: { organizationId, userId, role, status },
      select: { id: true },
    }),
  );
  return membership.id;
}

describe('sf_lookup role and lookup_user_memberships', () => {
  it('gives sf_lookup no login, no role privileges and no owned tables', async () => {
    const role = await pool.query<{
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolcanlogin: boolean;
      rolinherit: boolean;
      rolreplication: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolsuper, rolcreatedb, rolcreaterole, rolcanlogin, rolinherit, rolreplication, rolbypassrls
       FROM pg_roles WHERE rolname = 'sf_lookup'`,
    );
    expect(role.rows[0]).toEqual({
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolcanlogin: false,
      rolinherit: false,
      rolreplication: false,
      rolbypassrls: false,
    });

    const ownedTables = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM pg_class c
       JOIN pg_roles r ON r.oid = c.relowner
       WHERE r.rolname = 'sf_lookup' AND c.relkind IN ('r', 'p')`,
    );
    expect(ownedTables.rows[0]?.count).toBe(0);

    const schemas = await pool.query<{ name: string }>(
      "SELECT n.nspname AS name FROM pg_namespace n WHERE has_schema_privilege('sf_lookup', n.oid, 'CREATE') ORDER BY n.nspname",
    );
    expect(schemas.rows).toEqual([]);

    const databases = await pool.query<{ name: string }>(
      "SELECT d.datname AS name FROM pg_database d WHERE has_database_privilege('sf_lookup', d.oid, 'CREATE') ORDER BY d.datname",
    );
    expect(databases.rows).toEqual([]);
  });

  it('leaves no sf_lookup membership on sf_migrator or sf_app after migration', async () => {
    const members = await pool.query<{ member: string }>(
      `SELECT u.rolname AS member
       FROM pg_auth_members m
       JOIN pg_roles r ON r.oid = m.roleid
       JOIN pg_roles u ON u.oid = m.member
       WHERE r.rolname = 'sf_lookup'
       ORDER BY u.rolname`,
    );
    expect(members.rows).toEqual([]);

    const membership = await pool.query<{ migrator_member: boolean }>(
      "SELECT pg_has_role('sf_migrator', 'sf_lookup', 'MEMBER') AS migrator_member",
    );
    expect(membership.rows[0]?.migrator_member).toBe(false);
  });

  it('revokes EXECUTE from PUBLIC and grants it only to sf_app', async () => {
    const rows = await pool.query<{
      owner: string;
      prosecdef: boolean;
      proconfig: string[] | null;
      args: string;
      result: string;
      app_execute: boolean;
      migrator_execute: boolean;
      public_grants: number;
      explicit_grants: string[];
    }>(
      `SELECT r.rolname AS owner,
              p.prosecdef,
              p.proconfig,
              pg_get_function_identity_arguments(p.oid) AS args,
              pg_get_function_result(p.oid) AS result,
              has_function_privilege('sf_app', p.oid, 'EXECUTE') AS app_execute,
              has_function_privilege('sf_migrator', p.oid, 'EXECUTE') AS migrator_execute,
              (SELECT count(*)::int FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS public_grants,
              COALESCE(
                (SELECT array_agg(DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END ORDER BY CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE g.rolname::text END)::text[]
                 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
                 LEFT JOIN pg_roles g ON g.oid = a.grantee
                 WHERE a.privilege_type = 'EXECUTE'),
                ARRAY[]::text[]
              ) AS explicit_grants
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       JOIN pg_roles r ON r.oid = p.proowner
       WHERE n.nspname = 'public' AND p.proname = 'lookup_user_memberships'`,
    );
    expect(rows.rows).toHaveLength(1);
    const fn = rows.rows[0];
    expect(fn?.owner).toBe('sf_lookup');
    expect(fn?.prosecdef).toBe(true);
    expect(fn?.proconfig).toContain('search_path=public, pg_temp');
    expect(fn?.args).toBe('p_user_id uuid');
    expect(fn?.result).toBe('TABLE(membership_id uuid, organization_id uuid, role text)');
    expect(fn?.app_execute).toBe(true);
    expect(fn?.migrator_execute).toBe(false);
    expect(fn?.public_grants).toBe(0);
    expect(fn?.explicit_grants).toEqual(['sf_app']);
  });

  it('grants sf_lookup only the lookup columns on memberships and gives sf_app table access', async () => {
    const privileges = await pool.query<{
      lookup_user_id: boolean;
      lookup_created_at: boolean;
      lookup_table_select: boolean;
      lookup_insert: boolean;
      lookup_update: boolean;
      lookup_delete: boolean;
      app_select: boolean;
      app_insert: boolean;
      app_update: boolean;
      app_delete: boolean;
    }>(
      `SELECT
        has_column_privilege('sf_lookup', 'public.memberships', 'user_id', 'SELECT') AS lookup_user_id,
        has_column_privilege('sf_lookup', 'public.memberships', 'created_at', 'SELECT') AS lookup_created_at,
        has_table_privilege('sf_lookup', 'public.memberships', 'SELECT') AS lookup_table_select,
        has_table_privilege('sf_lookup', 'public.memberships', 'INSERT') AS lookup_insert,
        has_table_privilege('sf_lookup', 'public.memberships', 'UPDATE') AS lookup_update,
        has_table_privilege('sf_lookup', 'public.memberships', 'DELETE') AS lookup_delete,
        has_table_privilege('sf_app', 'public.memberships', 'SELECT') AS app_select,
        has_table_privilege('sf_app', 'public.memberships', 'INSERT') AS app_insert,
        has_table_privilege('sf_app', 'public.memberships', 'UPDATE') AS app_update,
        has_table_privilege('sf_app', 'public.memberships', 'DELETE') AS app_delete`,
    );
    expect(privileges.rows[0]).toEqual({
      lookup_user_id: true,
      lookup_created_at: false,
      lookup_table_select: false,
      lookup_insert: false,
      lookup_update: false,
      lookup_delete: false,
      app_select: true,
      app_insert: true,
      app_update: true,
      app_delete: true,
    });

    for (const column of ['id', 'organization_id', 'user_id', 'role', 'status']) {
      const result = await pool.query<{ allowed: boolean }>(
        "SELECT has_column_privilege('sf_lookup', 'public.memberships', $1, 'SELECT') AS allowed",
        [column],
      );
      expect(result.rows[0]?.allowed, `sf_lookup needs SELECT on memberships.${column}`).toBe(true);
    }
  });

  it('prevents sf_app from becoming sf_lookup and from reading memberships without a tenant', async () => {
    const member = await pool.query<{ member: boolean }>(
      "SELECT pg_has_role(current_user, 'sf_lookup', 'MEMBER') AS member",
    );
    expect(member.rows[0]?.member).toBe(false);

    const client = await pool.connect();
    try {
      await expect(client.query('SET ROLE sf_lookup')).rejects.toThrow(/permission denied/i);
      const visible = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM memberships',
      );
      expect(visible.rows[0]?.count).toBe(0);
    } finally {
      client.release();
    }
  });

  it("returns only the user's active memberships when called as sf_app with no tenant set", async () => {
    const targetUser = await seedUser('lookup-target');
    const otherUser = await seedUser('lookup-other');
    const orgA = await seedOrganization('lookup-a');
    const orgB = await seedOrganization('lookup-b');
    const orgC = await seedOrganization('lookup-c');
    const orgD = await seedOrganization('lookup-d');

    const membershipA = await seedMembership(orgA, targetUser, 'owner');
    const membershipB = await seedMembership(orgB, targetUser, 'admin');
    await seedMembership(orgC, targetUser, 'owner', 'suspended');
    await seedMembership(orgD, otherUser, 'owner');
    await seedMembership(orgD, targetUser, 'agent');

    const client = await pool.connect();
    try {
      const setting = await client.query<{ value: string | null }>(
        "SELECT current_setting('app.org_id', true) AS value",
      );
      expect(setting.rows[0]?.value ?? '').toBe('');

      const direct = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM memberships',
      );
      expect(direct.rows[0]?.count).toBe(0);

      const result = await client.query<{
        membership_id: string;
        organization_id: string;
        role: string;
      }>('SELECT * FROM public.lookup_user_memberships($1::uuid)', [targetUser]);
      expect(result.fields.map((field) => field.name)).toEqual([
        'membership_id',
        'organization_id',
        'role',
      ]);
      const sorted = [...result.rows].sort((left, right) =>
        left.organization_id.localeCompare(right.organization_id),
      );
      const expected = [
        { membership_id: membershipA, organization_id: orgA, role: 'owner' },
        { membership_id: membershipB, organization_id: orgB, role: 'admin' },
        { membership_id: await membershipIdFrom(orgD, targetUser), organization_id: orgD, role: 'agent' },
      ].sort((left, right) => left.organization_id.localeCompare(right.organization_id));
      expect(sorted).toEqual(expected);

      expect(result.rows.some((row) => row.organization_id === orgC)).toBe(false);
      expect(result.rows.some((row) => row.organization_id === orgA && row.role !== 'owner')).toBe(
        false,
      );

      const unknown = await client.query<{ membership_id: string }>(
        'SELECT * FROM public.lookup_user_memberships($1::uuid)',
        [randomUUID()],
      );
      expect(unknown.rows).toEqual([]);
    } finally {
      client.release();
    }
  });
});

async function membershipIdFrom(organizationId: string, userId: string): Promise<string> {
  const rows = await db.withTenant(organizationId, (tx) =>
    tx.membership.findFirst({ where: { organizationId, userId }, select: { id: true } }),
  );
  if (rows === null) {
    throw new Error('Expected membership');
  }
  return rows.id;
}
