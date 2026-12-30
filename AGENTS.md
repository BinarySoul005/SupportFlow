# SupportFlow: agent instructions

Multi-tenant, AI-assisted help desk. Production-quality portfolio project, one developer, local-only, no paid services.

## Read before working
1. This file.
2. `docs/PROGRESS.md` (what is done, what is next).
3. `docs/tasks/README.md` and the current milestone file in `docs/tasks/`.
4. The sections of `docs/PLAN.md` named by the task (schema, API, security, flows).

Order of authority: the user's latest message, this file, then for task order and build steps the task file, and for design PLAN.md. If they conflict, stop and say so.

## Work loop (one task per session)
1. Pick the first unchecked task in PROGRESS.md whose dependencies are checked.
2. Reply with a plan: files to touch, new dependencies and why, tests, risks. **Wait for "go".**
3. Write a failing test, then the code, then make it pass.
4. Run `pnpm verify` (lint, typecheck, test, build). Before T-001 creates it, run what exists.
5. Report using the format below, then stop. Do not start the next task.

## Done means proven
- Paste the real command and its real output summary (tests passed, failed, skipped).
- If you could not run something, write NOT VERIFIED and why. Never guess a result.
- After 3 failed attempts at the same problem, stop, show the error and give your best two hypotheses.

## Never do this
- Never merge into main until every acceptance criterion is PASS, CI is green and the user approves.
- Never add Freebuff co-author, generated-by or similar attribution lines to commits.
- Never weaken, skip or delete a test, lint rule, type check or security control to get green.
- No `any`, `@ts-ignore`, `eslint-disable`, empty `catch`, or casting to silence errors.
- No TODOs, stubs, mock data, fake buttons or "coming soon" in finished work.
- No features, files, abstractions or dependencies the task does not need.
- No invented APIs: check the installed version's types or official docs first.
- No comments that restate code. No emoji. No marketing wording in code, UI or docs.
- No change to architecture, schema or API contract without asking and adding `docs/adr/NNN-title.md`.
- No `prisma db push`, no editing an applied migration, no destructive command without approval.
- No secrets in code, logs or Git.

## Stack (pin exact versions)
pnpm + Turborepo, TypeScript strict, Next.js, Tailwind, shadcn/ui, TanStack Query, NestJS, PostgreSQL, **Prisma 7**, Redis, BullMQ, Socket.IO, Zod, Vitest, Supertest, Testcontainers, Playwright, Ollama (M7).

- **Do not install `prisma@latest`: it is Prisma 8, a different API.** Use `prisma@7` and `@prisma/client@7`, and read the v7 docs.
- Zod only. No class-validator. No MinIO.
- Vitest with NestJS needs an SWC transform for decorator metadata.

## Layout
`apps/web`, `apps/api` (`main.ts` and `worker.ts`), `packages/contracts`, `packages/database`, `packages/config`, `e2e`, `infra`, `docs`. `apps/web` never imports `database` and holds no business rules.

## Invariants (breaking one is a bug)
1. Every tenant table has `organization_id`, composite foreign keys and FORCE row-level security. All tenant queries go through `withTenant()`. The app database role is not owner and has no BYPASSRLS. Tests connect as that role.
2. Other tenant's resource returns 404.
3. Internal notes never reach customers: REST, sockets, email, webhooks, widget, AI prompts.
4. Every route declares its access rule; deny by default.
5. A ticket is the conversation. Messages are saved before they are emitted, ordered by per-ticket `seq`, deduplicated by `clientMessageId`.
6. Clients write over REST. Sockets push events, plus typing and presence.
7. Side effects go through the transactional outbox. Processors are idempotent.
8. Server-side sessions in HttpOnly cookies with CSRF and Origin checks. No JWT for the browser.
9. AI output is a suggestion. A human sends it.

## Code quality
- Controllers are thin; rules live in services; a module uses another only through its exports or events.
- Validate all input with schemas from `packages/contracts`; return the standard problem-details errors.
- Lists use cursor pagination. A new query on a large table needs its index and `EXPLAIN` output.
- Tests assert behavior and include denial cases. A test that cannot fail is not a test.

## UI
- Build a dense, calm work tool, not a landing page. One accent color, one font, a consistent spacing scale.
- No gradients, glassmorphism, hero sections, decorative stat cards or filler charts.
- Every screen has loading, empty, error and permission-denied states, works by keyboard and at 360 px.
- Use specific button labels ("Assign to me", not "Submit").
- After UI work, list the screens for the user to check by eye.

## Report format
Task ID / what changed (full file paths) / why / commands and results / acceptance criteria, each PASS, FAIL or NOT VERIFIED / limitations / suggested commit message.
Check the box in PROGRESS.md only when every criterion is PASS.
