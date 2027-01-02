# ADR-0015: Permission map and default-deny access guard

## Status
Accepted.

## Context
T-105 replaces the one-off role checks from T-104 with one access model. Invariant 4 in `AGENTS.md` says every route declares its access rule and access is denied by default. `docs/PLAN.md` section E lists access codes and requires `Agent`, `Admin` and `Owner` style access; T-105 asks for a role-to-permission map in `packages/contracts`, an `@Access()` decorator and a global guard that denies by default. A route without a declaration must fail a test, and the role matrix must be generated from route metadata with expected results written separately so a wrong declaration is caught.

## Options considered
1. Keep per-route `@UseGuards(...)` and role checks inside services. This works for a few routes but a new route can forget its guard and silently become public.
2. Put a class-level `@Access()` default on each controller and override it per method. This hides missing declarations and lets a new method inherit a rule it did not declare.
3. Use a global guard that reads method metadata only. Every route method declares its own `@Access(rule)`. Missing or unknown metadata denies with 403. Expected results live in a separate table keyed by method and path, and the route list comes from Nest discovery metadata.

## Choice
Option 3.

Contracts (`packages/contracts/src/index.ts`):
- Permissions are `organization:read` and `organization:update`.
- The role map is `rolePermissions`: owner and admin have both permissions; agent has `organization:read` only.
- `roleHasPermission(role, permission)` reads that map.
- `accessRuleSchema` is `Public`, `Session` or a declared permission.

Decorator and guard:
- `@Access(rule)` stores the rule on the method function only (`apps/api/src/access/access.decorator.ts`). It is typed as a method decorator. There is no class-level fallback.
- `AccessGuard` is a global `APP_GUARD` after `OriginGuard` (`apps/api/src/app.module.ts`, `apps/api/src/access/access.guard.ts`). It reads metadata from `context.getHandler()` only.
- A missing or invalid rule returns 403 `FORBIDDEN`.
- `Public` allows the request.
- `Session` delegates to `SessionGuard` (session, revocation and CSRF checks).
- A permission delegates to `SessionGuard`, then `TenantGuard` (so non-members, invalid ids, missing organizations and suspended memberships still return 404 `ORGANIZATION_NOT_FOUND`), then checks `roleHasPermission`. A role without the permission gets 403 `FORBIDDEN`.

Route declarations:
- `GET /health/live` and `GET /health/ready`: `Public`.
- Auth register, verify-email, resend-verification, password forgot, password reset and login: `Public`.
- Auth logout, logout-all and me: `Session`.
- `POST /api/v1/orgs`: `Session`; the verified-user check stays in the service.
- `GET /api/v1/orgs/{orgId}`: `organization:read`.
- `PATCH /api/v1/orgs/{orgId}`: `organization:update`.
- The one-off role check in `OrganizationsService.update` is removed. Per-route `@UseGuards(SessionGuard)` and `@UseGuards(TenantGuard)` are removed; `TenantContextInterceptor` stays on tenant routes.

Tests:
- `apps/api/test/unit/access.test.ts` checks the role map and accepted rules.
- `apps/api/test/api/access.guard.test.ts` checks that a marked controller allows its declared method, denies an unmarked method even when class metadata exists, and denies an unknown rule.
- `apps/api/test/api/route-access.test.ts` discovers all controllers through Nest `DiscoveryService` and `MetadataScanner` and fails if any route has no valid declaration.
- `apps/api/test/integration/access-matrix.test.ts` builds the route list from the same metadata, requires one expected row per route and checks every actor against every route: anonymous, session-only, agent, admin, owner, suspended member and member of another organization.

## Consequences
- A new controller or route without `@Access` fails the catalog and matrix tests and returns 403 at runtime.
- `AccessGuard` calls `SessionGuard` and `TenantGuard` explicitly, so `AuthModule` exports `SessionGuard` and `OrganizationsModule` exports `TenantGuard`.
- Swagger serves `/docs` and `/docs-json` through Nest's HTTP adapter middleware, not through controller handlers. The global guard does not cover these two paths, and Caddy proxies `/docs*` publicly. This gap is recorded in `docs/security/threat-model.md` and must be decided before release.
- `AppModule` imports `DiscoveryModule` so tests and tooling can read controller metadata from the running application.
- The permission names are internal to the API. No response shape changes in this task.
