import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../src/client.js';
import type { Database } from '../../src/client.js';

const appDatabaseUrl =
  process.env.APP_DATABASE_URL ??
  process.env.TEST_DATABASE_URL ??
  'postgresql://sf_app@localhost:5432/supportflow';

type Organization = {
  id: string;
  slug: string;
  userId: string;
  membershipId: string;
};

let pool: Pool;
let db: Database;

async function createUser(prefix: string): Promise<string> {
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

async function seedMembership(
  organizationId: string,
  userId: string,
  role: 'owner' | 'admin' | 'agent' = 'agent',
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

async function createOrganization(prefix: string): Promise<Organization> {
  const id = randomUUID();
  const slug = `${prefix}-${randomUUID()}`;
  const userId = await createUser(`${prefix}-user`);
  await db.withTenant(id, (tx) => tx.organization.create({ data: { id, name: prefix, slug } }));
  const membershipId = await seedMembership(id, userId, 'owner');
  return { id, slug, userId, membershipId };
}

async function countWithoutTenant(table: 'organizations' | 'memberships'): Promise<number> {
  const result = await pool.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`);
  const count = result.rows[0]?.count;
  if (count === undefined) {
    throw new Error('Count query returned no row');
  }
  return count;
}

beforeAll(() => {
  pool = new Pool({ connectionString: appDatabaseUrl, max: 4 });
  db = createDatabase(appDatabaseUrl);
});

afterAll(async () => {
  await db.close();
  await pool.end();
});

describe('database roles and privileges', () => {
  it('connects as sf_app without superuser or bypassrls', async () => {
    const result = await pool.query<{
      role_name: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      'SELECT current_user::text AS role_name, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user',
    );
    const role = result.rows[0];
    expect(role).toBeDefined();
    expect(role?.role_name).toBe('sf_app');
    expect(role?.rolsuper).toBe(false);
    expect(role?.rolbypassrls).toBe(false);
  });

  it('gives sf_app no CREATE on any schema or database', async () => {
    const schemas = await pool.query<{ name: string }>(
      "SELECT n.nspname AS name FROM pg_namespace n WHERE has_schema_privilege(current_user, n.oid, 'CREATE') ORDER BY n.nspname",
    );
    expect(schemas.rows).toEqual([]);

    const database = await pool.query<{ can_create: boolean }>(
      "SELECT has_database_privilege(current_user, current_database(), 'CREATE') AS can_create",
    );
    expect(database.rows[0]?.can_create).toBe(false);
  });

  it('gives sf_app no access to _prisma_migrations', async () => {
    const privileges = await pool.query<{
      can_select: boolean;
      can_insert: boolean;
      can_update: boolean;
      can_delete: boolean;
    }>(
      `SELECT
        has_table_privilege(current_user, 'public."_prisma_migrations"', 'SELECT') AS can_select,
        has_table_privilege(current_user, 'public."_prisma_migrations"', 'INSERT') AS can_insert,
        has_table_privilege(current_user, 'public."_prisma_migrations"', 'UPDATE') AS can_update,
        has_table_privilege(current_user, 'public."_prisma_migrations"', 'DELETE') AS can_delete`,
    );
    expect(privileges.rows[0]).toEqual({
      can_select: false,
      can_insert: false,
      can_update: false,
      can_delete: false,
    });
    await expect(pool.query('SELECT 1 FROM "_prisma_migrations" LIMIT 1')).rejects.toThrow(
      /permission denied/i,
    );
  });

  it('drops the T-004 tenant_test_items table', async () => {
    const table = await pool.query<{ name: string | null }>(
      "SELECT to_regclass('public.tenant_test_items')::text AS name",
    );
    expect(table.rows[0]?.name).toBeNull();
  });
});

describe('RLS catalog guards', () => {
  it('enables and forces RLS on organizations and memberships with the expected policies', async () => {
    const tables = [
      { table: 'organizations', policy: 'organizations_tenant_isolation', column: 'id' },
      { table: 'memberships', policy: 'memberships_tenant_isolation', column: 'organization_id' },
    ];
    for (const entry of tables) {
      const rls = await pool.query<{
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = $1`,
        [entry.table],
      );
      expect(rls.rows[0]).toEqual({
        relrowsecurity: true,
        relforcerowsecurity: true,
      });

      const policies = await pool.query<{
        policyname: string;
        qual: string | null;
        with_check: string | null;
      }>(
        `SELECT policyname, qual, with_check
         FROM pg_policies
         WHERE schemaname = 'public' AND tablename = $1 AND policyname = $2`,
        [entry.table, entry.policy],
      );
      expect(policies.rows).toHaveLength(1);
      const policy = policies.rows[0];
      const columnPattern = new RegExp(`\\b${entry.column} = `);
      expect(policy?.qual).toMatch(/app\.org_id/);
      expect(policy?.qual).toMatch(columnPattern);
      expect(policy?.with_check).toMatch(/app\.org_id/);
      expect(policy?.with_check).toMatch(columnPattern);
    }

    const lookupPolicies = await pool.query<{
      policyname: string;
      cmd: string;
      roles: string[];
      qual: string | null;
      with_check: string | null;
    }>(
      `SELECT policyname, cmd, roles::text[] AS roles, qual, with_check
       FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'memberships' AND policyname = 'memberships_lookup_active'`,
    );
    expect(lookupPolicies.rows).toHaveLength(1);
    expect(lookupPolicies.rows[0]?.cmd).toBe('SELECT');
    expect(lookupPolicies.rows[0]?.roles).toEqual(['sf_lookup']);
    expect(lookupPolicies.rows[0]?.qual).toMatch(/status/);
    expect(lookupPolicies.rows[0]?.with_check).toBeNull();
  });

  it('lists every table with organization_id and fails if RLS is missing', async () => {
    const tenantTables = await pool.query<{ relname: string }>(
      `SELECT DISTINCT c.relname
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid
       WHERE n.nspname = 'public'
         AND c.relkind = 'r'
         AND a.attname = 'organization_id'
         AND NOT a.attisdropped
       ORDER BY c.relname`,
    );
    expect(tenantTables.rows.map((row) => row.relname)).toEqual(['memberships']);

    for (const { relname } of tenantTables.rows) {
      const rls = await pool.query<{
        relrowsecurity: boolean;
        relforcerowsecurity: boolean;
      }>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = $1`,
        [relname],
      );
      expect(rls.rows[0], `${relname} must force RLS`).toEqual({
        relrowsecurity: true,
        relforcerowsecurity: true,
      });
      const policies = await pool.query<{ policyname: string; qual: string | null }>(
        `SELECT policyname, qual
         FROM pg_policies
         WHERE schemaname = 'public' AND tablename = $1
           AND qual LIKE '%app.org_id%'`,
        [relname],
      );
      expect(policies.rows.length, `${relname} must have a tenant policy`).toBeGreaterThan(0);
    }
  });

  it('has unique indexes on organization_id and id and on organization_id and user_id', async () => {
    const indexes = await pool.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
       FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'memberships'`,
    );
    const byName = new Map(indexes.rows.map((row) => [row.indexname, row.indexdef]));
    expect(byName.get('memberships_organization_id_id_key')).toMatch(/UNIQUE INDEX/);
    expect(byName.get('memberships_organization_id_id_key')).toMatch(/\(organization_id, id\)/);
    expect(byName.get('memberships_organization_id_user_id_key')).toMatch(/UNIQUE INDEX/);
    expect(byName.get('memberships_organization_id_user_id_key')).toMatch(
      /\(organization_id, user_id\)/,
    );
  });
});

describe('tenant isolation', () => {
  it('returns zero organization and membership rows when no tenant is set', async () => {
    const organization = await createOrganization('no-tenant');

    expect(await countWithoutTenant('organizations')).toBe(0);
    expect(await countWithoutTenant('memberships')).toBe(0);
    const rawOrganizations = await pool.query('SELECT id FROM organizations');
    expect(rawOrganizations.rows).toEqual([]);
    const rawMemberships = await pool.query('SELECT id FROM memberships');
    expect(rawMemberships.rows).toEqual([]);

    const visible = await db.withTenant(organization.id, (tx) => tx.membership.findMany());
    expect(visible).toHaveLength(1);
    expect(visible[0]?.organizationId).toBe(organization.id);

    expect(await countWithoutTenant('organizations')).toBe(0);
    expect(await countWithoutTenant('memberships')).toBe(0);
  });

  it("blocks org A from reading org B's organization row", async () => {
    const orgA = await createOrganization('org-read-a');
    const orgB = await createOrganization('org-read-b');

    const visible = await db.withTenant(orgA.id, (tx) => tx.organization.findMany());
    expect(visible.map((row) => row.id)).toEqual([orgA.id]);

    const target = await db.withTenant(orgA.id, (tx) =>
      tx.organization.findUnique({ where: { id: orgB.id } }),
    );
    expect(target).toBeNull();

    const visibleToB = await db.withTenant(orgB.id, (tx) =>
      tx.organization.findUnique({ where: { id: orgB.id } }),
    );
    expect(visibleToB?.id).toBe(orgB.id);
  });

  it("blocks org A from updating org B's organization row", async () => {
    const orgA = await createOrganization('org-update-a');
    const orgB = await createOrganization('org-update-b');

    const result = await db.withTenant(orgA.id, (tx) =>
      tx.organization.updateMany({
        where: { id: orgB.id },
        data: { name: 'changed-by-a' },
      }),
    );
    expect(result.count).toBe(0);

    const orgBRow = await db.withTenant(orgB.id, (tx) =>
      tx.organization.findUnique({ where: { id: orgB.id } }),
    );
    expect(orgBRow?.name).toBe('org-update-b');
  });

  it('blocks org A from inserting an organization with another id', async () => {
    const orgA = await createOrganization('org-insert-a');
    const otherId = randomUUID();

    await expect(
      db.withTenant(orgA.id, (tx) =>
        tx.organization.create({
          data: { id: otherId, name: 'inserted-by-a', slug: `inserted-${randomUUID()}` },
        }),
      ),
    ).rejects.toThrow(/row-level security|permission denied/i);

    const orgARows = await db.withTenant(orgA.id, (tx) => tx.organization.findMany());
    expect(orgARows.map((row) => row.id)).toEqual([orgA.id]);
    const otherRow = await db.withTenant(otherId, (tx) =>
      tx.organization.findUnique({ where: { id: otherId } }),
    );
    expect(otherRow).toBeNull();
  });

  it("blocks org A from cascade-deleting org B's memberships through organizations", async () => {
    const orgA = await createOrganization('org-delete-a');
    const orgB = await createOrganization('org-delete-b');

    const result = await db.withTenant(orgA.id, (tx) =>
      tx.organization.deleteMany({ where: { id: orgB.id } }),
    );
    expect(result.count).toBe(0);

    const orgBRow = await db.withTenant(orgB.id, (tx) =>
      tx.organization.findUnique({ where: { id: orgB.id } }),
    );
    expect(orgBRow?.id).toBe(orgB.id);

    const membershipsB = await db.withTenant(orgB.id, (tx) =>
      tx.membership.findMany({ where: { id: orgB.membershipId } }),
    );
    expect(membershipsB).toHaveLength(1);
  });

  it('rejects an invalid organization id before opening a transaction', async () => {
    await expect(db.withTenant('not-a-uuid', (tx) => tx.membership.findMany())).rejects.toThrow(
      'Invalid organization id',
    );
  });

  it('rejects organization settings that are not JSON objects', async () => {
    const org = await createOrganization('settings-check');
    await expect(
      db.withTenant(org.id, (tx) =>
        tx.$executeRaw`UPDATE organizations SET settings = '"not-an-object"'::jsonb WHERE id = ${org.id}::uuid`,
      ),
    ).rejects.toThrow(/organizations_settings_object_check|check constraint/i);
  });

  it('blocks org A from reading, inserting, updating, or deleting org B memberships', async () => {
    const orgA = await createOrganization('org-a');
    const orgB = await createOrganization('org-b');
    const extraUserId = await createUser('extra-member');
    const seedA = await seedMembership(orgA.id, extraUserId, 'agent');
    const seedB = await seedMembership(orgB.id, extraUserId, 'agent');

    const visibleToA = await db.withTenant(orgA.id, (tx) => tx.membership.findMany());
    expect(visibleToA.length).toBeGreaterThan(0);
    expect(visibleToA.every((row) => row.organizationId === orgA.id)).toBe(true);
    expect(visibleToA.some((row) => row.id === seedB)).toBe(false);
    expect(visibleToA.some((row) => row.id === seedA)).toBe(true);

    const bRowsVisibleToA = await db.withTenant(orgA.id, (tx) =>
      tx.membership.findMany({ where: { organizationId: orgB.id } }),
    );
    expect(bRowsVisibleToA).toEqual([]);

    const updateResult = await db.withTenant(orgA.id, (tx) =>
      tx.membership.updateMany({
        where: { id: seedB },
        data: { role: 'owner' },
      }),
    );
    expect(updateResult.count).toBe(0);

    const deleteResult = await db.withTenant(orgA.id, (tx) =>
      tx.membership.deleteMany({ where: { id: seedB } }),
    );
    expect(deleteResult.count).toBe(0);

    const anotherUserId = await createUser('inserted-member');
    await expect(
      db.withTenant(orgA.id, (tx) =>
        tx.membership.create({
          data: { organizationId: orgB.id, userId: anotherUserId, role: 'owner' },
        }),
      ),
    ).rejects.toThrow(/row-level security|permission denied/i);

    const bRowsVisibleToB = await db.withTenant(orgB.id, (tx) =>
      tx.membership.findMany({ where: { id: seedB } }),
    );
    expect(bRowsVisibleToB).toHaveLength(1);
    expect(bRowsVisibleToB[0]?.role).toBe('agent');

    const aRaw = await db.withTenant(orgA.id, (tx) =>
      tx.$queryRaw<Array<{ role: string }>>`SELECT role FROM memberships WHERE id = ${seedA}::uuid`,
    );
    expect(aRaw).toEqual([{ role: 'agent' }]);
  });

  it('keeps 100 interleaved tenant requests separate', async () => {
    const orgA = await createOrganization('interleave-a');
    const orgB = await createOrganization('interleave-b');

    const requests = Array.from({ length: 100 }, (_, index) => {
      const organization = index % 2 === 0 ? orgA : orgB;
      const label = `interleaved-${String(index)}`;
      return db.withTenant(organization.id, async (tx) => {
        const setting = await tx.$queryRaw<Array<{ current_org: string | null }>>`
          SELECT current_setting('app.org_id', true) AS current_org
        `;
        expect(setting[0]?.current_org).toBe(organization.id);

        const rows = await tx.membership.findMany();
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((row) => row.organizationId === organization.id)).toBe(true);

        const user = await tx.user.create({
          data: { email: `${label}-${randomUUID()}@example.com`, passwordHash: 'fake:password', name: label },
          select: { id: true },
        });
        const created = await tx.membership.create({
          data: { organizationId: organization.id, userId: user.id, role: 'agent' },
        });
        expect(created.organizationId).toBe(organization.id);
        return created.id;
      });
    });

    const createdIds = await Promise.all(requests);
    expect(new Set(createdIds).size).toBe(100);

    const rowsA = await db.withTenant(orgA.id, (tx) =>
      tx.membership.findMany({ where: { organizationId: orgA.id } }),
    );
    const rowsB = await db.withTenant(orgB.id, (tx) =>
      tx.membership.findMany({ where: { organizationId: orgB.id } }),
    );
    expect(rowsA).toHaveLength(51);
    expect(rowsB).toHaveLength(51);
    expect(await countWithoutTenant('memberships')).toBe(0);
    expect(await countWithoutTenant('organizations')).toBe(0);
  }, 30000);
});
