# SupportFlow threat model

Last updated: 2 January 2027 (T-105). Revisit at the end of each milestone.

This model separates controls that exist in the repository now from controls that are planned. "Existing" means the cited file enforces the control and a test or CI job covers it. "Planned" means the control is specified but not built yet. Tasks without a citation are not built.

## Scope

In scope: the SupportFlow web app, API, worker, PostgreSQL, Redis, Caddy proxy, Ollama integration and webhook delivery as described in `docs/PLAN.md`.

Out of scope: the developer laptop, GitHub, the hosting provider, customer networks, and features listed as out of scope in `docs/PLAN.md` section A. Version 1.x features (AI, widget, public API, webhooks) are modeled because their data paths touch version 1.0 code.

## Assets

| Asset | Why it matters |
| --- | --- |
| Tenant data: tickets, messages, notes, contacts, attachments | Cross-tenant access or note leaks break customer trust and contracts |
| Accounts and sessions | Takeover gives full access to a tenant |
| Invitations, reset tokens, magic links, API keys | Single-use secrets that grant access |
| Audit records | Must be trustworthy for investigations |
| Stored secrets: webhook and widget secrets, database passwords | Leakage gives access to external systems or the database |
| Availability of the API, worker and database | SLA promises depend on it |

## Actors

| Actor | Goal | Capability |
| --- | --- | --- |
| Anonymous internet user | Find open endpoints, register, probe tokens | HTTP to the public origin |
| Customer (portal or widget visitor) | Get help; may try to read other tickets or notes | Customer session or visitor token |
| Staff member (agent, admin, owner) | Do their job; a malicious or careless one may exceed their role | Staff session |
| Other tenant's staff or admin | Read or change another organization's data | Full control of their own tenant |
| Compromised dependency or CI job | Steal secrets or inject code | Build and dependency access |
| AI model output (hostile text) | Inject instructions through ticket text | Text only, no tools |

## Trust boundaries

1. Browser and internet to Caddy: all requests enter here. One origin serves web, API, docs and sockets (`infra/caddy/Caddyfile`).
2. Caddy to Next.js and the API: the proxy is not an authentication layer. The API must check every request itself.
3. API and worker to PostgreSQL: the app connects as `sf_app`; migrations connect as `sf_migrator`. Both are separated from the admin user used only for role bootstrap.
4. API and worker to Redis and Mailpit: local services in development with no authentication (`infra/compose/dev.yml`).
5. Worker to Ollama and external webhook receivers: outbound network calls with hostile input and possible SSRF.
6. Git repository and CI to secrets: CI holds database passwords and scans Git history for secrets.

## Existing controls

| Area | Control | Where |
| --- | --- | --- |
| Service pins | PostgreSQL 16.16, Redis 7.0.15 and Mailpit 1.35.1 are pinned and bound to `127.0.0.1` with health checks | `infra/compose/dev.yml` |
| Redis durability | `appendonly yes` and `maxmemory-policy noeviction` | `infra/compose/dev.yml` |
| Database roles | Bootstrap creates `sf_migrator` and `sf_app` as `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS` and `sf_lookup` as `NOLOGIN` with the same restrictions, moves the database and `public` schema to `sf_migrator`, revokes `CREATE` from `PUBLIC`, `sf_app` and `sf_lookup`, grants `CONNECT` and `USAGE`; it grants no membership | `packages/database/scripts/bootstrap-roles.ts` |
| Tenant isolation | `organizations` and `memberships` have `ENABLE` and `FORCE ROW LEVEL SECURITY` with `USING` and `WITH CHECK` on `app.org_id`; `REVOKE ALL` from `PUBLIC` and `sf_app`, then explicit grants to `sf_app`; `tenant_test_items` is dropped | `packages/database/prisma/migrations/20261230000000_init/migration.sql`, `packages/database/prisma/migrations/20270102000000_organizations_memberships/migration.sql` |
| Tenant lookup role | `lookup_user_memberships(p_user_id)` is `SECURITY DEFINER` with fixed `search_path`, returns only `membership_id`, `organization_id`, `role` for active memberships and is owned by `sf_lookup`; `sf_lookup` has a `SELECT` policy for active rows, column-level `SELECT` on five columns and no login or schema `CREATE`; `EXECUTE` is revoked from `PUBLIC` and granted to `sf_app` before ownership transfer; the admin migration wrapper grants `sf_lookup` to `sf_migrator` `WITH INHERIT FALSE, SET TRUE` before `prisma migrate deploy` and revokes it in `finally`, also on failure; final-state tests require no `sf_migrator` membership and no `PUBLIC` execute | `packages/database/prisma/migrations/20270102000000_organizations_memberships/migration.sql`, `packages/database/scripts/migrate.ts`, `packages/database/scripts/bootstrap-roles.ts`, `docs/adr/0010-lookup-role.md`, `packages/database/test/integration/lookup-role.test.ts`, `packages/database/test/integration/migrate-wrapper.test.ts` |
| Organization API and tenant guard | `POST /api/v1/orgs` needs a session, CSRF, allowed Origin, verified active user and Redis limits of 5 per user and 10 per IP per hour (503 on Redis failure); the organization and owner membership are inserted in one transaction under `app.org_id`; slugs are validated, reserved slugs return 422 and duplicates return 409; `GET` and `PATCH /api/v1/orgs/{orgId}` resolve the membership only from the session and URL through `lookup_user_memberships`, store it in `AsyncLocalStorage` and return the same 404 for non-members, missing or invalid ids and suspended memberships; agents cannot update because they lack `organization:update`; `/auth/me` lists active memberships | `apps/api/src/organizations/`, `apps/api/src/auth/verified-user.ts`, `apps/api/src/auth/rate-limit.service.ts`, `docs/adr/0014-organizations-memberships.md`, `apps/api/test/integration/organizations.test.ts` |
| Route authorization | Global `AccessGuard` runs after `OriginGuard` and reads `@Access` metadata from the route handler only, with no class-level fallback; missing or unknown rules return 403 `FORBIDDEN`; `Public` allows; `Session` runs `SessionGuard` (session, revocation and CSRF checks); a permission runs `SessionGuard`, then `TenantGuard`, then `roleHasPermission`; owner and admin have `organization:read` and `organization:update`, agents have `organization:read` only; a route catalog test discovers controllers through Nest metadata and fails on an undeclared route, and the matrix checks anonymous, session-only, agent, admin, owner, suspended and other-organization actors against every route with expected results kept separately | `apps/api/src/access/access.decorator.ts`, `apps/api/src/access/access.guard.ts`, `apps/api/src/app.module.ts`, `packages/contracts/src/index.ts`, `docs/adr/0015-permission-map-and-default-deny.md`, `apps/api/test/api/access.guard.test.ts`, `apps/api/test/api/route-access.test.ts`, `apps/api/test/integration/access-matrix.test.ts` |
| Tenant context | `withTenant()` validates the UUID, opens a transaction and sets `set_config('app.org_id', $1, true)` so the setting ends with the transaction | `packages/database/src/client.ts` |
| Isolation tests | Tests connect as `sf_app`, assert no superuser or `BYPASSRLS`, no `CREATE` on any schema or database, no access to `_prisma_migrations`, RLS flags and policy shape, a catalog test for every table with `organization_id`, zero rows without context, cross-tenant read/update/delete/insert and cascade refusal on `organizations` and `memberships`, and 100 interleaved requests | `packages/database/test/integration/tenancy.test.ts` |
| Env validation | Zod schema fails startup on missing or invalid `DATABASE_URL` | `apps/api/src/config/env.ts` |
| Input validation | `ZodValidationPipe` rejects invalid bodies with `VALIDATION_ERROR` and field errors | `apps/api/src/common/pipes/zod-validation.pipe.ts` |
| Error responses | Problem-details filter returns `type`, `title`, `status`, `code`, `detail`, `errors`, `requestId`; unknown errors return "Internal server error" without the exception message | `apps/api/src/common/filters/problem-details.filter.ts` |
| Log redaction | Connection strings, URL credentials, sensitive query parameters, auth headers and keys matching password, secret, token, cookie, authorization or API key are redacted | `apps/api/src/common/logging/redact.ts` |
| Request tracing | Each request gets an `x-request-id` response header; request logs include method, URL, status and duration | `apps/api/src/common/middleware/request-id.middleware.ts`, `apps/api/src/common/middleware/request-log.middleware.ts` |
| Readiness | `/health/ready` returns 503 with a generic code when the database fails, logs the error, and uses a 2 s query timeout | `apps/api/src/health/health.controller.ts`, `apps/api/src/database/database.service.ts` |
| Same-origin proxy | Caddy routes `/api/*`, `/health/*`, `/docs*` and `/socket.io/*` to the API on port 3000 and the rest to Next on 3001, so the browser needs no CORS | `infra/caddy/Caddyfile` |
| Contracts | Request and response shapes come from shared Zod schemas; OpenAPI schemas are generated from those contracts | `packages/contracts/src/index.ts`, `apps/api/src/openapi.ts` |
| Registration and verification | `POST /auth/register`, `/auth/verify-email`, `/auth/resend-verification`; argon2id, common-password blocklist, single-use hashed tokens, same response for new and known emails | `apps/api/src/auth/auth.service.ts`, `apps/api/test/integration/auth.test.ts` |
| Sessions and login | `POST /auth/login`, `/auth/logout`, `/auth/logout-all`, `GET /auth/me`; `sf_session` cookie is `HttpOnly`, `SameSite=Lax`, `Secure` configurable, 7-day idle and 30-day absolute expiry; only SHA-256 hashes stored; new token at login with old presented session deleted; disabled users and revoked sessions get 401 | `apps/api/src/auth/session.service.ts`, `apps/api/src/auth/session.guard.ts`, `apps/api/test/integration/sessions.test.ts` |
| CSRF and Origin | Global `OriginGuard` rejects unsafe methods without an exact allowed `Origin`; CSRF token is derived from the session token and checked via `X-CSRF-Token` on unsafe session requests | `apps/api/src/common/guards/origin.guard.ts`, `apps/api/src/auth/session.guard.ts`, `apps/api/test/integration/sessions.test.ts` |
| Auth throttling | Redis Lua reserves attempts atomically before the password check and releases on success; 20 failures per IP per 15 minutes across all emails, 5 failures per `(email, IP)` per 15 minutes, 50 per account per hour, signed `HttpOnly` known-device cookie with 5 failures per 15 minutes; same behavior for unknown and known emails; Redis errors return 503; register and resend have per-IP and per-email limits | `apps/api/src/auth/rate-limit.service.ts`, `apps/api/src/auth/auth.service.ts`, `apps/api/src/auth/device-cookie.ts`, `apps/api/test/integration/login-throttle.test.ts`, `apps/api/test/integration/auth-rate-limits.test.ts` |
| Password reset | `POST /auth/password/forgot` always returns 202 and sends mail only for verified, active accounts; `POST /auth/password/reset` uses a hashed, expiring, single-use token claimed under a user row lock in one transaction that changes the password, deletes all sessions and voids other reset tokens; 12-character minimum and common-password blocklist on register and reset; old device cookies stop matching the new password hash; account login failures are cleared but per-IP limits stay; Redis errors return 503; both routes require an allowed Origin | `apps/api/src/auth/password-reset.service.ts`, `apps/api/src/auth/rate-limit.service.ts`, `docs/adr/0013-password-reset.md`, `apps/api/test/integration/password-reset.test.ts` |
| Client IP trust | `X-Forwarded-For` is used only from peers in `TRUSTED_PROXY_IPS` (default loopback), read right-to-left skipping trusted proxies | `apps/api/src/common/http/client-ip.ts`, `apps/api/test/unit/client-ip.test.ts` |
| Secret handling in Git | `.env` and `.env.*` are ignored, `.env.example` holds only local values | `.gitignore`, `.env.example` |
| Lint gates | `no-explicit-any`, `ts-ignore` and `no-floating-promises` are errors | `eslint.config.mjs` |
| CI gates | Pinned action SHAs, frozen lockfile, `pnpm audit --audit-level=high`, role bootstrap, migrations, `pnpm verify`, integration tests on Testcontainers, Playwright with Caddy, gitleaks on Git history and Compose smoke | `.github/workflows/ci.yml` |
| Proxy behavior test | Playwright asserts health loads through the proxy at `127.0.0.1:8080` with no CORS header | `e2e/smoke.spec.ts` |

## Planned controls

| Area | Control | Task |
| --- | --- | --- |
| Passwords | argon2id with tuned parameters, 12-character minimum, common-password blocklist, generic replies, hashed single-use tokens | T-101 |
| Members and invites | Role rules, last-owner protection under concurrency, hashed expiring invitations | T-106, T-107 |
| Audit | `audit_logs` where `sf_app` can only insert and select; failed logins recorded without passwords | T-108 |
| Tickets and messages | Per-ticket `seq`, `clientMessageId` deduplication, version checks, composite foreign keys, internal notes restricted to staff rooms | T-202, T-203, T-204, T-301 |
| Background jobs | Transactional outbox, idempotent processors, failed-job view | T-401, T-402 |
| Real-time | Cookie or visitor authentication at handshake, `Origin` check, server-side room membership, payload limits, disconnect on revocation | T-301, T-304 |
| File uploads | Size and type limits, magic-byte check, random storage keys, quarantine, `Content-Disposition: attachment`, `nosniff` | T-501 |
| Customer auth | Single-use expiring magic links, no account disclosure | T-502 |
| Hardening | CSP with nonces, security headers, rate limits on sensitive routes, updated threat model | T-601 |
| AI | Ticket text treated as hostile, no tools or secrets in prompts, public messages only, schema-validated output, human sends | T-701, T-702, T-703 |
| API keys | `sf_live_` prefix, 256 random bits, hash only, scopes, expiry, revocation | T-901 |
| Webhooks | HMAC signature with timestamp and event id, DNS-resolved address pinning, private and loopback range blocks, no redirects, short timeout | T-902 |
| Widget | Allowed origins and `frame-ancestors`, `postMessage` origin checks, short-lived visitor token, HMAC identity verification | T-903 |
| Release | Production Compose without default passwords, backup and restore, purge jobs | T-604 |

## Risks

Ranks match `docs/PLAN.md` section F. Status is what the repository enforces on 30 December 2026.

| Rank | Risk | Test approach | Status |
| --- | --- | --- | --- |
| 1 | Cross-tenant read or write | Two seeded organizations across every endpoint and socket event, expect 404 and no data change; raw `sf_app` query without context returns no rows | Partial: database proof exists for two tables in `packages/database/test/integration/tenancy.test.ts`; endpoint and socket tests are planned (T-104, T-105, T-303) |
| 2 | Internal note leaks | Plant a marker in a note; assert it never appears in portal, widget, public API, socket, email, webhook or AI output | Not implemented; messaging starts in T-203, leak suites follow in T-303, T-503, T-702 |
| 3 | Broken role checks | Generated matrix of each role against each endpoint | Partial: global default-deny guard and generated matrix exist for health, auth and organization routes in `apps/api/test/integration/access-matrix.test.ts`; member and team routes are planned (T-106, T-107) |
| 4 | Session or token theft and reuse | Reuse reset, invite and magic tokens; use a session after logout or role removal; check cookie flags | Partial: T-101 register/verify, T-102 login/session/logout/CSRF/expiry and T-103 password reset tests exist in `apps/api/test/integration/`; invite, magic links and role removal are planned (T-106, T-502) |
| 5 | Stored XSS | Payload corpus in every text field, rendered in Playwright, assert no script runs | Not implemented; UI text fields arrive with T-109, CSP with T-601 |
| 6 | SSRF through webhooks | Loopback, metadata, private ranges, IPv6 forms and DNS rebinding with a fake resolver | Not implemented; T-902 |
| 7 | Malicious upload | Wrong magic bytes, oversize files, traversal names, EICAR file when ClamAV is on | Not implemented; T-501 |
| 8 | Prompt injection | Customer text asks the model to reveal or send data; assert only a reviewable suggestion results | Not implemented; T-702, T-703 |

## Gaps and open items

- Swagger serves `/docs` and `/docs-json` through Nest's HTTP adapter middleware, not controller handlers, so the global `AccessGuard` does not cover them. Caddy proxies `/docs*` publicly (`infra/caddy/Caddyfile`). Decide before release whether `/docs` and `/docs-json` stay reachable; T-601 covers headers and limits.
- Global route checks cover Nest controller handlers only. Middleware, static files and adapter-level routes bypass `AccessGuard`; any new route registered outside a controller needs its own explicit protection and a test.
- The database connection string the API uses in development has no separate least-privilege check beyond the roles in `bootstrap-roles.ts`. The T-104 test set must keep proving `sf_app` cannot create objects or use lookup functions directly.
- Redis and Mailpit have no authentication in `infra/compose/dev.yml`. They are bound to `localhost`; production settings are planned in T-604.
- Development Compose defaults (`POSTGRES_PASSWORD`, `SF_*_PASSWORD` in `.env.example`) are local values only. T-604 requires no default passwords outside the demo seed.
- Auth throttling and Origin checks exist for auth endpoints; CSP, security headers and rate limits on other sensitive routes are planned in T-601.
- During an attack, a user on a new device (no known-device cookie) can be delayed by the per-account ceiling until the window expires; see ADR-0012.
- The only isolation proof covers `organizations` and `tenant_test_items`. Every new tenant table needs the RLS coverage test from T-104 and its own isolation tests.
- Lookup functions are planned, not built. Until T-104, no `SECURITY DEFINER` function exists, and none may be added without the `sf_lookup` design in `docs/adr/0010-lookup-role.md`.

## Review points

At the end of each milestone, update this file: move controls from planned to existing with file citations, update risk status and add new gaps.

| Milestone | Focus |
| --- | --- |
| M1 | Tenant guard, `sf_lookup`, role matrix, sessions, invites, audit |
| M2 | Ticket and message isolation, note leak paths, input validation |
| M3 | Socket auth, room membership, revocation, reconnect |
| M4 | Outbox and worker idempotency, email content, job data scoping |
| M5 | Upload pipeline, magic links, portal data exposure |
| M6 | CSP, headers, rate limits, production secrets, backup restore, full risk tests |
