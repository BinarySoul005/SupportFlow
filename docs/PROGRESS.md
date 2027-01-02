# Progress
Check a box only when all its acceptance criteria pass.

## M0 Foundation
- [x] T-001
- [x] T-002
- [x] T-003
- [x] T-004
- [x] T-005
- [x] T-006
- [x] T-007
## M1 Identity and tenancy
- [x] T-101
- [x] T-102
- [x] T-103
- [x] T-104
- [x] T-105
- [ ] T-106
- [ ] T-107
- [ ] T-108
- [ ] T-109
## M2 Tickets
- [ ] T-201
- [ ] T-202
- [ ] T-203
- [ ] T-204
- [ ] T-205
- [ ] T-206
- [ ] T-207
## M3 Real time
- [ ] T-301
- [ ] T-302
- [ ] T-303
- [ ] T-304
## M4 Jobs and SLA
- [ ] T-401
- [ ] T-402
- [ ] T-403
- [ ] T-404
## M5 Files and portal
- [ ] T-501
- [ ] T-502
- [ ] T-503
## M6 Release 1.0
- [ ] T-601
- [ ] T-602
- [ ] T-603
- [ ] T-604

## Notes from the last session
- T-001: monorepo created at the repository root, and docs moved to `docs/`. Task-file checks pass: frozen install, `pnpm verify`, and the deliberate `any` lint failure. WSL2 remains NOT VERIFIED and is never recorded as PASS. The WSL2 platform check is replaced by the GitHub Actions clean-install check: Node from `.nvmrc`, pinned pnpm, `pnpm install --frozen-lockfile`, and `pnpm verify`. The GitHub Actions clean-install run passed. T-001 is checked.
- Versions: Node v24.22.1 (machine), .nvmrc 24, pnpm 12.30.1 via corepack, Turborepo 2.11.17, TypeScript 6.0.3, ESLint 10.17.0, @eslint/js 10.0.1, typescript-eslint 8.77.0, Prettier 3.10.3, Vitest 5.1.2.
- TypeScript is pinned to 6.0.3 because typescript-eslint 8.77.0 supports TypeScript below 6.1.0. The latest release is 7.1.2.
- Docker is not installed in this sandbox. T-002 will provide a native service script here; the T-002 Compose file will be verified in GitHub Actions.
- pnpm is not on PATH. Checks use `corepack pnpm`; the root scripts do not call pnpm recursively.
- Turbo 2.11 shared worktree cache points at `/workspace/.turbo/cache` in this workspace and fails there. Scripts pass `--cache-dir=.turbo/cache`.
- `.github/workflows/ci.yml` is a minimal part of T-005. It runs on every push and pull request with Node from `.nvmrc`, the pinned pnpm, `pnpm install --frozen-lockfile`, and `pnpm verify`.
- T-005 still has remaining work: Vitest unit and integration harness, Testcontainers, Playwright, integration tests in CI, dependency audit, and secret scan.
- T-002: Compose file at `infra/compose/dev.yml` (postgres:16.16, redis:7.0.15, axllent/mailpit:v1.35.1), native script `scripts/dev-services.sh` with SHA-256 verification, reset scripts, ADR-0001, and a `compose-smoke` CI job. Native smoke passed: a database row and a Redis key survived service restart. Compose verified in CI: run 51891005236 success. T-002 checked.
- No test files exist yet. The test step uses `vitest run --passWithNoTests`; T-005 adds the real harness.
- T-003: NestJS 12.7.6 API skeleton in `apps/api` (Zod env validation, request-id middleware, problem-details filter, Zod validation pipe, `/health/live`, `/health/ready`, OpenAPI at `/docs`). Local `pnpm verify` passed. CI run 51892305198 passed (`verify` and `compose-smoke`). Merged to `main` as 8b503aff. T-003 stays unchecked: no tests yet for missing env, invalid body and ready 503; `/health/ready` does not check the database yet; logs are not structured with redaction.
- T-003 finish work on branch `feature/t-003-complete`: `pg` readiness query with a 2 s timeout, JSON logs with request id and redaction, OpenAPI schemas from `@supportflow/contracts`, Vitest with SWC tests, and a PostgreSQL 16.16 service in the CI `verify` job. The first CI run (52682465147) failed because `packages/contracts/dist` did not exist at lint time on a fresh checkout; the fix builds contracts before lint. CI run 52683004194 passed (`verify` and `compose-smoke`). T-003 checked.
- T-004: Prisma 7.10.1 with pg adapter, `organizations` and `tenant_test_items` with ENABLE/FORCE RLS, `withTenant()`, role bootstrap (`sf_migrator`, `sf_app`, no BYPASSRLS), 13 database tests as `sf_app` including organization isolation and 100 interleaved requests, red-run proof with `DISABLE ROW LEVEL SECURITY` on both tables (8 failed, 5 passed). Local `pnpm verify` passed: 7 files, 26 tests. CI run 52688388723 passed (`verify` and `compose-smoke`). Merged to `main` as 4db19b3. T-004 checked. The T-002 CI smoke job leaves `_supportflow_smoke` in the database; T-005 must make it clean up.
- T-005 work on branch `feature/t-005-test-harness`: tests split into unit (2 files, 4 tests), api (3 files, 6 tests) and integration (2 files, 16 tests); total stayed 7 files and 26 tests. `scripts/run-integration-tests.mts` runs the real integration suite on Testcontainers PostgreSQL 16.16 in CI (16 tests including 13 tenancy tests) and on native PostgreSQL when `TEST_DATABASE_URL` is set. Playwright Chromium smoke test passed in CI. New CI jobs `integration`, `e2e`, `security` (gitleaks 8.30.1 with checksum) and `verify` (with `pnpm audit --audit-level=high`) all passed on run 52690965515. Local native smoke script `scripts/smoke-services.sh` removes its table and key on success and on forced failure. Red-run proof on temporary branch `red-run/t-005-temp` (commit e2910d4): CI run 52691271101 failed in `verify`; branch deleted afterwards. This run failed in `apps/api/test/unit/env.test.ts` line 18 (`expected 4000 to be 4001`), which was the deliberately broken assertion; no other failure. Merged to `main` as a182c1a. T-005 checked.
- T-006 work on branch `feature/t-006-web-shell`: Next.js 16.5.3, React 19.3.1, Tailwind 4.3.5 with design tokens, shadcn/ui button, API health panel with loading, healthy and error states, and Caddy 2.11.9 as a same-origin proxy (`/api/*`, `/health/*`, `/docs*`, `/socket.io/*` to the API on 3000; other paths to Next on 3001). Playwright runs on desktop 1280x800 and mobile-360 360x800, checks API health through the proxy with no CORS headers, tests the error state and keyboard use of "Check again", and uploads `home-desktop.png` and `home-mobile-360.png` as the `playwright-screenshots` artifact. Local `pnpm verify` passed (7 files, 26 tests, Next build). First e2e CI run 52694008682 failed in the error-state test because Next added a second `role="alert"` route announcer; fixed by scoping the locator to the API health panel. CI run 52694569467 passed all 5 jobs. WebSocket upgrade probe on temporary branch `ws-probe/t-006-temp` (commit d3cc3ba) passed CI run 52695206753 (6 Playwright tests, including the probe on desktop and mobile-360); the branch is deleted locally and remotely and the probe is not in the feature branch. Merged to `main` and T-006 checked.
- T-007 work on branch `feature/t-007-threat-model`: threat model at `docs/security/threat-model.md`, ADRs 0002 to 0010, and updated sections in `docs/PLAN.md` section D and `docs/tasks/M1.md` T-104. Docs only; ticked and merged after review, CI run 52702655441 green.

## Version 1.x
- [ ] T-701
- [ ] T-702
- [ ] T-703
- [ ] T-801
- [ ] T-802
- [ ] T-901
- [ ] T-902
- [ ] T-903
- [ ] T-1001
