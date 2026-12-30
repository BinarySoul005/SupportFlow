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
};

let pool: Pool;
let db: Database;

async function createOrganization(prefix: string): Promise<Organization> {
  const id = randomUUID();
  const slug = `${prefix}-${randomUUID()}`;
  await db.withTenant(id, (tx) => tx.organization.create({ data: { id, name: prefix, slug } }));
  return { id, slug };
}

async function seedItem(organization: Organization, label: string): Promise<string> {
  const item = await db.withTenant(organization.id, (tx) =>
    tx.tenantTestItem.create({ data: { organizationId: organization.id, label } }),
  );
  return item.id;
}

async function countWithoutTenant(table: 'organizations' | 'tenant_test_items'): Promise<number> {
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
});

describe('RLS catalog guards', () => {
  it('enables and forces RLS with one policy on each tenant table', async () => {
    const expected = [
      { table: 'organizations', policy: 'organizations_tenant_isolation', column: 'id' },
      {
        table: 'tenant_test_items',
        policy: 'tenant_test_items_tenant_isolation',
        column: 'organization_id',
      },
    ];
    for (const entry of expected) {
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
         WHERE schemaname = 'public' AND tablename = $1`,
        [entry.table],
      );
      expect(policies.rows.map((row) => row.policyname)).toEqual([entry.policy]);
      const policy = policies.rows[0];
      const columnPattern = new RegExp(`\\b${entry.column} = `);
      expect(policy?.qual).toMatch(/app\.org_id/);
      expect(policy?.qual).toMatch(columnPattern);
      expect(policy?.with_check).toMatch(/app\.org_id/);
      expect(policy?.with_check).toMatch(columnPattern);
    }
  });

  it('has a unique index on organization_id and id', async () => {
    const index = await pool.query<{ indexdef: string }>(
      `SELECT indexdef
       FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename = 'tenant_test_items'
         AND indexname = 'tenant_test_items_organization_id_id_key'`,
    );
    const definition = index.rows[0]?.indexdef;
    expect(definition).toBeDefined();
    expect(definition).toMatch(/UNIQUE INDEX/);
    expect(definition).toMatch(/\(organization_id, id\)/);
  });
});

describe('tenant isolation', () => {
  it('returns zero organization and item rows when no tenant is set', async () => {
    const organization = await createOrganization('no-tenant');
    await seedItem(organization, `no-tenant-${randomUUID()}`);

    expect(await countWithoutTenant('organizations')).toBe(0);
    expect(await countWithoutTenant('tenant_test_items')).toBe(0);
    const rawOrganizations = await pool.query('SELECT id FROM organizations');
    expect(rawOrganizations.rows).toEqual([]);

    const visible = await db.withTenant(organization.id, (tx) =>
      tx.tenantTestItem.findMany({ where: { organizationId: organization.id } }),
    );
    expect(visible).toHaveLength(1);
    expect(visible[0]?.organizationId).toBe(organization.id);

    expect(await countWithoutTenant('organizations')).toBe(0);
    expect(await countWithoutTenant('tenant_test_items')).toBe(0);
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

  it("blocks org A from cascade-deleting org B's items through organizations", async () => {
    const orgA = await createOrganization('org-delete-a');
    const orgB = await createOrganization('org-delete-b');
    const itemB = await seedItem(orgB, `b-cascade-${randomUUID()}`);

    const result = await db.withTenant(orgA.id, (tx) =>
      tx.organization.deleteMany({ where: { id: orgB.id } }),
    );
    expect(result.count).toBe(0);

    const orgBRow = await db.withTenant(orgB.id, (tx) =>
      tx.organization.findUnique({ where: { id: orgB.id } }),
    );
    expect(orgBRow?.id).toBe(orgB.id);

    const itemsB = await db.withTenant(orgB.id, (tx) =>
      tx.tenantTestItem.findMany({ where: { id: itemB } }),
    );
    expect(itemsB).toHaveLength(1);
  });

  it('rejects an invalid organization id before opening a transaction', async () => {
    await expect(db.withTenant('not-a-uuid', (tx) => tx.tenantTestItem.findMany())).rejects.toThrow(
      'Invalid organization id',
    );
  });

  it('blocks org A from reading, inserting, updating, or deleting org B rows', async () => {
    const orgA = await createOrganization('org-a');
    const orgB = await createOrganization('org-b');
    const seedA = await seedItem(orgA, `a-seed-${randomUUID()}`);
    const seedB = await seedItem(orgB, `b-seed-${randomUUID()}`);

    const visibleToA = await db.withTenant(orgA.id, (tx) => tx.tenantTestItem.findMany());
    expect(visibleToA.length).toBeGreaterThan(0);
    expect(visibleToA.every((row) => row.organizationId === orgA.id)).toBe(true);
    expect(visibleToA.some((row) => row.id === seedB)).toBe(false);
    expect(visibleToA.some((row) => row.id === seedA)).toBe(true);

    const bRowsVisibleToA = await db.withTenant(orgA.id, (tx) =>
      tx.tenantTestItem.findMany({ where: { organizationId: orgB.id } }),
    );
    expect(bRowsVisibleToA).toEqual([]);

    const updateResult = await db.withTenant(orgA.id, (tx) =>
      tx.tenantTestItem.updateMany({
        where: { id: seedB },
        data: { label: 'updated-by-a' },
      }),
    );
    expect(updateResult.count).toBe(0);

    const deleteResult = await db.withTenant(orgA.id, (tx) =>
      tx.tenantTestItem.deleteMany({ where: { id: seedB } }),
    );
    expect(deleteResult.count).toBe(0);

    await expect(
      db.withTenant(orgA.id, (tx) =>
        tx.tenantTestItem.create({
          data: { organizationId: orgB.id, label: 'inserted-by-a' },
        }),
      ),
    ).rejects.toThrow(/row-level security|permission denied/i);

    const bRowsVisibleToB = await db.withTenant(orgB.id, (tx) =>
      tx.tenantTestItem.findMany({ where: { id: seedB } }),
    );
    expect(bRowsVisibleToB).toHaveLength(1);
    expect(bRowsVisibleToB[0]?.label).toMatch(/^b-seed-/);
  });

  it('keeps 100 interleaved tenant requests separate', async () => {
    const orgA = await createOrganization('interleave-a');
    const orgB = await createOrganization('interleave-b');
    await seedItem(orgA, `interleave-a-seed-${randomUUID()}`);
    await seedItem(orgB, `interleave-b-seed-${randomUUID()}`);

    const requests = Array.from({ length: 100 }, (_, index) => {
      const organization = index % 2 === 0 ? orgA : orgB;
      const label = `interleaved-${String(index)}`;
      return db.withTenant(organization.id, async (tx) => {
        const setting = await tx.$queryRaw<Array<{ current_org: string | null }>>`
          SELECT current_setting('app.org_id', true) AS current_org
        `;
        expect(setting[0]?.current_org).toBe(organization.id);

        const rows = await tx.tenantTestItem.findMany();
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every((row) => row.organizationId === organization.id)).toBe(true);

        const created = await tx.tenantTestItem.create({
          data: { organizationId: organization.id, label },
        });
        expect(created.organizationId).toBe(organization.id);
        return created.id;
      });
    });

    const createdIds = await Promise.all(requests);
    expect(new Set(createdIds).size).toBe(100);

    const rowsA = await db.withTenant(orgA.id, (tx) =>
      tx.tenantTestItem.findMany({ where: { organizationId: orgA.id } }),
    );
    const rowsB = await db.withTenant(orgB.id, (tx) =>
      tx.tenantTestItem.findMany({ where: { organizationId: orgB.id } }),
    );
    expect(rowsA).toHaveLength(51);
    expect(rowsB).toHaveLength(51);
    expect(await countWithoutTenant('tenant_test_items')).toBe(0);
    expect(await countWithoutTenant('organizations')).toBe(0);
  }, 30000);
});
