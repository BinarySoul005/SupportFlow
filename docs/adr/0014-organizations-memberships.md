# ADR-0014: Organizations, memberships and the tenant guard

## Status
Accepted.

## Context
T-104 adds the organization and membership model and the first tenant-scoped routes. It must keep the double isolation in ADR-0006, the lookup role in ADR-0010 and the API rules in `docs/PLAN.md` sections D and E. The T-004 test table `tenant_test_items` is replaced by real tenant tables.

## Options considered
1. Keep organization reads in application code only and trust the URL parameter. Simpler, but one missing membership check leaks another tenant.
2. Use a separate schema or database per tenant. Strong isolation, but cross-tenant operations and migrations become expensive for the project size.
3. Use one shared schema with forced row-level security, a server-side tenant guard that resolves the membership through the `sf_lookup` function, and an `AsyncLocalStorage` context for services.

## Choice
Option 3.

Schema:
- `organizations` gets `settings jsonb NOT NULL DEFAULT '{}'` with a check that it is a JSON object, and `ai_enabled boolean NOT NULL DEFAULT true`.
- `memberships` has `id`, `organization_id`, `user_id`, `role` in `owner`, `admin`, `agent`, `status` in `active`, `suspended`, `created_at` and `updated_at`. Foreign keys to `organizations` and `users` cascade on delete. Unique indexes on `(organization_id, user_id)` and `(organization_id, id)`, plus an index on `user_id`.
- `memberships` has `ENABLE` and `FORCE ROW LEVEL SECURITY`. The tenant policy uses `organization_id = NULLIF(current_setting('app.org_id', true), '')::uuid` for `USING` and `WITH CHECK`. A second permissive `SELECT` policy `memberships_lookup_active` applies to `sf_lookup` with `status = 'active'`.
- `sf_app` gets `SELECT`, `INSERT`, `UPDATE`, `DELETE` on `memberships`. `sf_lookup` gets column-level `SELECT` only on `id`, `organization_id`, `user_id`, `role`, `status`.
- `tenant_test_items` is dropped in the same migration.

Lookup function:
- `public.lookup_user_memberships(p_user_id uuid)` returns `membership_id`, `organization_id`, `role` for active memberships only, ordered by organization and id. It is `STABLE`, `SECURITY DEFINER`, with `SET search_path = public, pg_temp`.
- `REVOKE ALL` and `GRANT EXECUTE TO sf_app` run before `ALTER FUNCTION ... OWNER TO sf_lookup`, so the `PUBLIC` grant from `CREATE FUNCTION` is removed while `sf_migrator` is still the owner.
- `sf_lookup` gets `CREATE` on schema `public` only for the ownership transfer and loses it right after.
- The `sf_lookup` membership on `sf_migrator` is managed outside the migration by `packages/database/scripts/migrate.ts`. The admin connection grants `sf_lookup` to `sf_migrator WITH INHERIT FALSE, SET TRUE` before `prisma migrate deploy` and revokes it in `finally`, including when the migration fails. Local scripts, CI and Testcontainers all use this wrapper.

API and tenant guard:
- `POST /api/v1/orgs` requires a session, CSRF and Origin checks, an active verified account and the rate limit of 5 per user per hour and 10 per IP per hour. In one transaction it locks the user row, sets `app.org_id` to the new organization id, inserts the organization and inserts the owner membership. Unique slug conflicts return 409 `SLUG_TAKEN`; reserved slugs return 422 `SLUG_RESERVED`; invalid slugs return 400.
- `GET /api/v1/orgs/{orgId}` requires any active membership. `PATCH /api/v1/orgs/{orgId}` requires owner or admin; an agent gets 403.
- The tenant guard reads the organization id only from the URL parameter and the user only from the session. It calls `lookup_user_memberships` and returns the same 404 `ORGANIZATION_NOT_FOUND` for a non-member, a missing organization, an invalid id and a suspended membership.
- The guard stores the membership in `AsyncLocalStorage`. The tenant interceptor subscribes the handler inside that context. Services read the context and run queries through `withTenant()`.
- `GET /api/v1/auth/me` lists the active memberships from the lookup function.

## Consequences
- Every organization request costs one lookup call before the tenant transaction.
- `sf_migrator` holds the `sf_lookup` membership only during a migration run. Final-state tests assert it has no membership and that `PUBLIC` has no `EXECUTE` on the function.
- `sf_app` can call the lookup function for any user id, so the API must pass only the session user id. The function returns only active memberships and minimal columns.
- The migration deletes the T-004 test table. Isolation tests now use `organizations` and `memberships`.
