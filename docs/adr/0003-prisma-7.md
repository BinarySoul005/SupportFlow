# ADR-0003: Pin Prisma ORM 7

## Status
Accepted.

## Context
The project uses Prisma for schema migrations and typed queries against PostgreSQL, with hand-written SQL for RLS, roles, partial indexes and triggers. Prisma 8.0 shipped on 22 December 2026 as a rebuild with a new API. Prisma 7 is already installed and working: `packages/database` uses `prisma@7.10.1` with the `@prisma/adapter-pg` driver adapter and `prisma.config.ts`, and the migration in `packages/database/prisma/migrations/20261230000000_init` is applied in CI.

A move to 8 during M0 would change the client setup and query API before any domain code exists, with no feature gain.

## Options considered
1. Use Prisma 8 now, with the new API. Newest release, but every document, adapter and generated type in the repository would follow a brand new major version.
2. Pin Prisma 7 and `@prisma/client` 7. Version 7 gets fixes until 22 June 2028 and matches the installed adapters, docs and migration workflow.
3. Drop Prisma for raw SQL and a query builder. Full control over RLS and SQL, but loses generated types, migration tooling and the existing test setup.

## Choice
Option 2. `prisma@7.10.1` with `@prisma/client@7.10.1` and the pg driver adapter. Do not install `@latest`. Read the v7 documentation before using a feature.

## Consequences
- The codebase must not copy Prisma 8 examples or APIs; contributors check the installed types and v7 docs first.
- A later migration to 8 is a separate decision with its own ADR and compatibility pass.
- Raw tenant queries still go through `withTenant()`; Prisma parameterizes queries, and raw SQL uses tagged templates only, as planned in T-601 lint rules.
- Database migrations remain committed SQL checked in CI on an empty and an existing database.
