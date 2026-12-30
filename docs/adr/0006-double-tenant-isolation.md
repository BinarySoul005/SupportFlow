# ADR-0006: Tenant isolation enforced twice

## Status
Accepted.

## Context
Cross-tenant access is the first risk in `docs/PLAN.md` section F. A single forgotten `where organization_id = ...` in a query, a join or a background job must not leak another tenant's row. The database design puts `organization_id` on every tenant table and uses composite foreign keys, which stops cross-tenant links but not a query that omits the tenant filter.

The repository already enforces row-level security on `organizations` and `tenant_test_items`: `ENABLE` and `FORCE ROW LEVEL SECURITY`, policies on `app.org_id`, and `REVOKE ALL` before explicit `sf_app` grants (`packages/database/prisma/migrations/20261230000000_init/migration.sql`). `sf_app` is not the owner and has no `BYPASSRLS` (`packages/database/scripts/bootstrap-roles.ts`). Tests connect as `sf_app` and include a 100-request interleaved run (`packages/database/test/integration/tenancy.test.ts`).

## Options considered
1. Application scoping only, with strict review and tests. Simpler queries, but one missed filter leaks data.
2. Row-level security only, with no app filter. Strong at the database, but application code loses an explicit tenant check and errors are harder to read.
3. Both: every query goes through `withTenant()` and sets the tenant in a transaction, and PostgreSQL RLS rejects rows outside that tenant even if the query omits the filter.

## Choice
Option 3. The tenant comes only from the URL `/api/v1/orgs/{orgId}/...` and an accepted membership. `withTenant(organizationId, fn)` validates the UUID, opens a transaction and runs `set_config('app.org_id', $1, true)` so the setting ends with the transaction (`packages/database/src/client.ts`). Every tenant table has `ENABLE` and `FORCE ROW LEVEL SECURITY` with `USING` and `WITH CHECK` on `organization_id`. A missing setting returns no rows. Worker jobs carry `organizationId` and set the same context. A CI test lists every table with `organization_id` and fails if RLS is missing.

## Consequences
- Every tenant query runs inside a transaction, which adds a small cost that T-603 measures.
- Migrations run as `sf_migrator`, which is also subject to `FORCE RLS`; no role has `BYPASSRLS`. Lookups before the tenant is known use the `sf_lookup` `SECURITY DEFINER` functions in ADR-0010, not a wider role.
- Tests must connect as `sf_app`, not as the migration owner, or they prove nothing.
- `organizations` uses `id = app.org_id` in its policy; other tenant tables use `organization_id = app.org_id`. Composite foreign keys add a second guard against cross-tenant references.
