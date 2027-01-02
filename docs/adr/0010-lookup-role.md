# ADR-0010: A `sf_lookup` role for pre-tenant lookups

## Status
Accepted.

## Context
Some reads happen before the organization is known: the memberships of a signed-in user, an API key by prefix, a widget by public key, an invitation by token. A request cannot set `app.org_id` yet, and RLS returns zero rows without it.

Today no role has `BYPASSRLS`, `FORCE ROW LEVEL SECURITY` applies to the table owner `sf_migrator`, and `sf_app` has no `CREATE` anywhere (`packages/database/scripts/bootstrap-roles.ts`, `packages/database/src/client.ts`). A `SECURITY DEFINER` function owned by `sf_migrator` therefore still runs under RLS as a non-exempt role and returns zero rows. It needs a way to read the lookup rows, and it must not become a general way to read tenant data.

## Options considered
1. Give `sf_migrator` or a lookup role `BYPASSRLS`. Simple, but a single function bug or injection would bypass RLS on every table.
2. Widen the existing owner policies so `sf_migrator` sees all rows. Every table policy changes, and any `SECURITY DEFINER` function owned by the schema owner inherits broad visibility.
3. A dedicated `NOLOGIN` role `sf_lookup` without `BYPASSRLS` that owns the lookup functions. It has `SELECT` policies `TO sf_lookup` only on the tables it needs, with column-level grants, so RLS still applies and the role sees only allowed rows and columns. Functions have a fixed `search_path`, return minimal columns, and have `EXECUTE` revoked from `PUBLIC` and granted to `sf_app`. `sf_app` is never a member of `sf_lookup`.

## Choice
Option 3.

Role and ownership:
- `sf_lookup` is created with `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`.
- `sf_lookup` owns the lookup functions and no tables. A table owner can be exempt from RLS when `FORCE` is not set, so `sf_lookup` must never own a table.
- Bootstrap creates `sf_lookup` with `NOLOGIN` and no membership grants.
- The migration runs as `sf_migrator`. The admin migration wrapper `packages/database/scripts/migrate.ts` connects with `ADMIN_DATABASE_URL`, grants `sf_lookup` to `sf_migrator` `WITH INHERIT FALSE, SET TRUE` before `prisma migrate deploy`, and revokes it in `finally` after the command, including when the migration fails. Local scripts, CI and Testcontainers all use the wrapper. The migration itself does not grant or revoke role membership, because after the ownership transfer `sf_migrator` is not the owner and a `REVOKE` would not remove the admin grant.
- The migration grants `CREATE` on schema `public` to `sf_lookup` only for the ownership-transfer step and revokes it after `ALTER FUNCTION ... OWNER TO sf_lookup`. No role keeps that schema grant or an `sf_lookup` membership after the migration.
- `EXECUTE` is revoked from `PUBLIC` and granted to `sf_app` before the ownership transfer, while `sf_migrator` still owns the function. After the transfer `sf_migrator` is no longer the owner and a `REVOKE` would only warn.
- `sf_app` is never a member of `sf_lookup`.

Access:
- Each lookup table gets `ENABLE` and `FORCE ROW LEVEL SECURITY` and one `SELECT` policy `TO sf_lookup` on the columns needed for the lookup, for example `token_hash` for an invitation or `public_key` for a widget. Policies cover only the rows that lookup needs.
- Grants to `sf_lookup` are column-level `SELECT` on the minimum columns. No table-wide `SELECT`, no `INSERT`, `UPDATE` or `DELETE`.
- Each function sets a fixed `search_path` (for example `SET search_path = public, pg_temp`), returns only the minimal columns the caller needs, and does not take table names or raw SQL as input.
- `EXECUTE` is revoked from `PUBLIC` and granted to `sf_app` only. Functions run as `sf_lookup`, so RLS applies with the `sf_lookup` policies; no role has `BYPASSRLS`.
- T-104 tests prove the design. `sf_lookup` cannot log in and has no `CREATE` on any schema after migration. `sf_app` cannot `SET ROLE sf_lookup` and cannot read other tenants' rows directly. `PUBLIC` cannot execute the lookup functions. The final state has no `sf_lookup` membership on `sf_migrator`, and `sf_app` can call the function with no tenant set and receives only the user's active memberships.

## Consequences
- Lookup functions are narrow by construction: one role, one policy per lookup table, column grants, fixed `search_path`, minimal return columns.
- A new lookup needs a migration that adds the policy, the column grant and the function, reviewed like any other schema change.
- A bug in a lookup function exposes only the rows and columns `sf_lookup` can read, not all tenant data.
- `sf_migrator` remains subject to `FORCE RLS` and owns the schema; it holds no long-lived membership in `sf_lookup`.
- The admin wrapper revokes the temporary `sf_lookup` membership after every run, and the migration revokes the temporary `CREATE` grant before it commits.
