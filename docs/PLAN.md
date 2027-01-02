# SupportFlow: planning and architecture

Dec 26, 2026 · @Someone

## Review first: decisions that change your brief

Your stack is sound. I recommend the changes below; approve or reject each before any code is written.

| # | Decision | Why | Trade-off |
| --- | --- | --- | --- |
| 1 | A ticket **is** the conversation: one `tickets` table with `messages`, no separate `conversations` table | Two overlapping entities mean two statuses, two assignees and sync bugs | Cannot group several tickets into one chat history without a later change |
| 2 | Pin **Prisma ORM 7**, not 8 | [Prisma 8.0 shipped on 22 December 2026](https://www.prisma.io/docs/orm/release-status) as a rebuild with a new API; version 7 gets fixes until 22 June 2028 | A migration to 8 later |
| 3 | Zod only; drop class-validator | One schema shared by web and API | A small custom validation pipe and OpenAPI glue |
| 4 | Server-side sessions in cookies, not JWTs | Instant revocation on logout, role change or removal | A session lookup per request |
| 5 | Tenant isolation enforced twice: application scoping and PostgreSQL row-level security (RLS) | One forgotten `where` must not leak data | Every tenant query runs in a transaction |
| 6 | Clients send messages over REST; Socket.IO only pushes | One validated, idempotent write path | Slightly more latency than a socket emit |
| 7 | Transactional outbox between PostgreSQL and BullMQ | A crash cannot lose a job after a commit | One extra table and a relay |
| 8 | No MinIO: local disk adapter first, SeaweedFS optional | [MinIO’s community repository was archived](https://itsfoss.com/news/minio-moves-away-from-open-source.md) in April 2026 | You write a storage interface |
| 9 | Staff use passwords; customers use emailed magic links | Less password surface for customers | Needs local mail (Mailpit) |
| 10 | Ship milestones M0 to M6 as version 1.0; the rest is 1.x | A finished core beats ten half-features | Widget, public API and webhooks come later |

Open questions for you (my default applies if you say nothing):

- [ ] Accept the ten decisions above? Default: yes.
- [ ] What GPU and RAM does your machine have? This decides the Ollama model. Default: a small model chosen by benchmark in M7.
- [ ] Is a public hosted demo required? Default: no, a recorded demo plus one-command local start.
- [ ] One UI language (English) and 24/7 SLA clocks in version 1.0? Default: yes to both.

## A. Product requirements

SupportFlow is a self-hostable, multi-tenant help desk where small teams handle customer requests with AI assistance that never acts without a human.

**Problem.** Small support teams lose requests in shared inboxes, cannot see who owns what, and miss response targets. Hosted tools cost money and keep the data elsewhere.

**Target users.** Software and service businesses with 2 to 50 support staff.

### Personas

| Persona | Goal | Main frustration |
| --- | --- | --- |
| Maya, support agent | Clear her queue quickly | Re-reading long threads; two people answering one ticket |
| Daniel, organization admin | Meet response targets and control access | No visibility into SLA breaches or who changed what |
| Priya, customer | Get an answer and see progress | Silence, and repeating herself |
| Sam, integrating developer | Create tickets from his own product | Undocumented APIs and unreliable webhooks |

### User stories

| ID | As a | I want to | So that | Release |
| --- | --- | --- | --- | --- |
| US-01 | admin | create an organization and invite staff with roles | my team can work | 1.0 |
| US-02 | customer | open a ticket and reply to it | I get help | 1.0 |
| US-03 | customer | see only my own requests and their status | my data stays private | 1.0 |
| US-04 | agent | filter unassigned, mine and team queues | I pick up the right work | 1.0 |
| US-05 | agent | assign, prioritize, tag and resolve tickets | ownership is clear | 1.0 |
| US-06 | agent | write internal notes | colleagues get context the customer never sees | 1.0 |
| US-07 | agent and customer | see replies and typing live | the exchange feels immediate | 1.0 |
| US-08 | admin | set SLA targets and be alerted before a breach | we keep promises | 1.0 |
| US-09 | agent | get a summary and a suggested reply I can edit | I answer faster | 1.x |
| US-10 | admin | view response, resolution and SLA metrics by date range | I can improve the team | 1.x |
| US-11 | admin | embed a chat widget on our site | visitors can reach us | 1.x |
| US-12 | developer | use scoped API keys and signed webhooks | I can integrate | 1.x |

### Functional requirements

| Area | Requirement and rule |
| --- | --- |
| Auth | Register, verify email, log in, log out everywhere, reset password, accept invitation. Tokens are single-use and expire. |
| Roles | `owner`, `admin`, `agent` for staff; customers are a separate identity. An organization always keeps at least one owner. |
| Tickets | Statuses `open`, `pending` (waiting on customer), `resolved`, `closed`. A customer reply moves `pending` or `resolved` back to `open`. A closed ticket is read-only; a new message creates a follow-up ticket. |
| Priority | `low`, `normal`, `high`, `urgent`. |
| Messaging | Persisted before delivery, ordered per ticket, read markers, typing, presence, reconnect catch-up. |
| Inbox | Mine, unassigned, team, open, resolved; filters and full-text search; cursor pagination. |
| SLA | First-response and resolution targets per priority; clocks pause while `pending`. |
| Notifications | In-app first, email through local Mailpit; per-user preferences. |
| AI | Summary, reply draft, category and priority suggestion. A human accepts before anything changes or is sent. |
| Audit | Security-relevant and administrative actions are recorded and cannot be edited through the app. |

### Non-functional requirements

The numbers are targets to measure on your laptop, not promises.

| Quality | Target |
| --- | --- |
| API latency | p95 under 200 ms for ticket list and detail with 100,000 tickets seeded, 50 concurrent users |
| Real-time delivery | p95 under 500 ms from send to receive with 500 connected sockets |
| Isolation | Zero cross-tenant reads or writes; a test covers every tenant endpoint |
| Reliability | No acknowledged message or committed job is lost when the API or worker restarts |
| AI independence | Every core flow works with Ollama stopped |
| Accessibility | WCAG 2.2 AA on portal and core agent flows; keyboard usable |
| Setup | Clean clone to running app with documented commands, on WSL2 |
| Cost | No paid service required |

### Out of scope

- Email-to-ticket, social and messaging channels, voice and video
- Billing, subscriptions and plan limits
- Knowledge base and help center
- Workflow or automation builder, custom roles, custom fields
- Business-hours calendars for SLA (1.0), SSO and SAML, multi-factor authentication (good 1.x candidate)
- Autonomous AI replies, model training, vector search
- Native mobile apps, Kubernetes, microservices

## B. Competitive research

Learn patterns from all three and copy code from none. All three show recent activity, but their licenses differ sharply.

Checked 26 December 2026 from repository pages and release trackers. I reviewed READMEs, license files and release information, not their source code in depth. The patterns below are design lessons to confirm by reading the code.

| Project | Stack | Activity | License | Reuse advice |
| --- | --- | --- | --- | --- |
| [Chatwoot](https://github.com/chatwoot/chatwoot) | Ruby on Rails, Vue | About 41.8k stars; [v4.21.0 reported 17 December](https://starstruk.ai/repository/chatwoot/chatwoot/releases) | [MIT except `enterprise/`](https://github.com/chatwoot/chatwoot/blob/develop/LICENSE) | MIT parts may be reused with the notice kept; different stack, so little to gain |
| [Twenty](https://github.com/twentyhq/twenty) | TypeScript, NestJS, React, PostgreSQL | [v2.75.0 released 23 December](https://github.com/twentyhq/twenty/releases) | [AGPLv3, commercial enterprise files, some MIT packages](https://github.com/twentyhq/twenty/blob/main/LICENSE) | Do not copy application code; AGPL would apply to your project |
| [Novu](https://github.com/novuhq/novu) | TypeScript | [Issues opened 10 December](https://github.com/novuhq/novu/issues/) | [MIT core, commercial `enterprise/`](https://github.com/novuhq/novu) | Never touch `enterprise/`; do not add Novu as a dependency |

### What to take from each

| Project | Patterns worth adopting | Features to note | Pitfalls to avoid |
| --- | --- | --- | --- |
| Chatwoot | Contact separate from staff user; inbox and team routing; private notes in the message stream; widget isolated from the dashboard | Canned responses, labels, auto-assignment, CSAT, reports | Omnichannel breadth is a team-sized effort. Recent releases list [many security fixes](https://community-scripts.org/scripts/chatwoot) in access control, webhooks and notifications, so test those hardest. |
| Twenty | Monorepo with a NestJS server and React front end; workspace-scoped data; typed shared packages | Roles, API keys, webhooks, activity timeline | Custom objects and metadata-driven schemas add enormous complexity |
| Novu | Event, then workflow, then per-channel delivery; preferences checked at send time; delivery records and retries | In-app inbox, preference center | A generic notification engine is its own product. Build one in-app channel and one email channel. |

### Decisions that follow

- Keep the message stream as the single history: replies and notes differ by a `visibility` column.
- Keep a `webhook_deliveries` record per attempt, so failures are visible and replayable.
- Skip canned responses, CSAT and auto-assignment in 1.0. Canned responses are the cheapest to add afterwards.
- Write your own code and cite the inspiration in your decision records. An interviewer will ask about code you cannot explain.

## C. System architecture

SupportFlow is a modular monolith with two processes (API and worker) built from one NestJS codebase, plus a Next.js front end.

### High-level view

```mermaid
flowchart TB
  subgraph Clients
    P[Customer portal]
    A[Agent and admin UI]
    W[Chat widget iframe]
    X[API integrators]
  end
  Proxy[Caddy reverse proxy, one origin]
  Web[Next.js web]
  API[NestJS API: REST and Socket.IO]
  Worker[NestJS worker: BullMQ processors]
  PG[(PostgreSQL)]
  R[(Redis)]
  FS[(File storage)]
  O[Ollama]
  M[Mailpit]
  Hooks[Webhook receivers]
  P --> Proxy
  A --> Proxy
  W --> Proxy
  X --> Proxy
  Proxy --> Web
  Proxy --> API
  Web --> API
  API --> PG
  API --> R
  API --> FS
  Worker --> PG
  Worker --> R
  Worker --> FS
  Worker --> O
  Worker --> M
  Worker --> Hooks
```

### Component responsibilities

| Component | Does | Does not |
| --- | --- | --- |
| Next.js web | Rendering, routing, forms, client cache (TanStack Query) | Hold business rules or touch the database |
| API | Authentication, authorization, validation, domain logic, socket gateway | Run slow or retryable work inline |
| Worker | Outbox relay, email, SLA checks, AI calls, webhooks, file scanning | Serve HTTP traffic |
| PostgreSQL | Source of truth, constraints, RLS, full-text search |  |
| Redis | Queues, Socket.IO adapter, presence, rate limits, short caches | Hold anything that cannot be rebuilt, except queued jobs |

Backend modules: `auth`, `organizations`, `members`, `teams`, `contacts`, `tickets`, `messages`, `attachments`, `realtime`, `notifications`, `sla`, `analytics`, `ai`, `apikeys`, `webhooks`, `widget`, `audit`. A module calls another only through its exported service or through domain events. A lint rule enforces this.

Redis runs with `maxmemory-policy noeviction` and AOF persistence, because BullMQ must not lose keys. Every cache key gets a TTL.

### Frontend and backend communication

The browser calls `/api/v1/*` and `/socket.io` on the same origin as the pages, so there is no CORS for the main app. Zod schemas in `packages/contracts` type both requests and responses. Server components forward the session cookie for first paint; mutations go from the browser to the API.

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as Caddy
  participant N as Next.js
  participant A as API
  participant D as PostgreSQL
  B->>C: GET /app/acme/inbox
  C->>N: page request
  N->>A: GET tickets with session cookie
  A->>D: scoped query under RLS
  D-->>A: rows
  A-->>N: JSON
  N-->>B: rendered page
  B->>A: POST message via same origin
  A-->>B: 201 with saved message
```

### Authentication flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant R as Redis
  participant D as PostgreSQL
  B->>A: POST /auth/login
  A->>R: check attempt limits
  A->>D: load user
  A->>A: verify argon2id hash
  A->>D: store hash of a random session token
  A-->>B: HttpOnly Secure SameSite=Lax cookie and CSRF token
  B->>A: later request with cookie
  A->>D: find session and membership
  A->>A: set tenant context and check permission
  A-->>B: response
```

Sessions have a 7-day idle and 30-day absolute expiry. Password reset and role removal delete sessions and disconnect their sockets. The organization comes from the URL (`/api/v1/orgs/{orgId}/…`) and is accepted only if the session user has a membership there.

### Real-time messaging flow

```mermaid
sequenceDiagram
  participant C as Customer
  participant A as API
  participant D as PostgreSQL
  participant R as Redis adapter
  participant G as Agent
  C->>A: POST message with clientMessageId
  A->>D: one transaction: next seq, message, ticket update, outbox
  A-->>C: 201 with seq
  A->>R: publish message.created
  R-->>G: event
  Note over G: network drops
  G->>A: reconnect and re-authenticate
  G->>A: GET messages after last seq
  A-->>G: missed messages
```

- Socket.IO does not guarantee delivery to a disconnected client, so the database sequence is the recovery mechanism.
- Incrementing `tickets.last_message_seq` locks the ticket row, which gives gap-free ordering per ticket.
- A unique `clientMessageId` makes retries safe.
- Internal notes go only to the staff room, never to a room a customer can join.
- The API also publishes through the outbox relay if the direct emit fails; clients ignore duplicates by `seq`.

### Background job flow

```mermaid
flowchart LR
  S[Service] -->|same transaction| T[(domain rows and outbox_events)]
  T --> Rel[Relay: FOR UPDATE SKIP LOCKED]
  Rel --> Q[BullMQ queue]
  Q --> Pr[Processor]
  Pr -->|success| Done[Record result]
  Pr -->|error| Back[Exponential backoff]
  Back --> Q
  Back -->|attempts exhausted| F[Failed set and admin view]
  F -->|manual retry| Q
```

Delivery is at least once, so every processor is idempotent: the outbox event id is the job id, and side effects check a unique key first. SLA deadlines are columns on the ticket, scanned every minute. This survives lost Redis data better than one delayed job per ticket.

### AI integration flow

```mermaid
sequenceDiagram
  participant G as Agent
  participant A as API
  participant Q as Queue
  participant W as Worker
  participant O as Ollama
  G->>A: request reply suggestion
  A->>A: check permission, org AI setting, rate limit
  A->>Q: enqueue job
  A-->>G: 202 with suggestion id
  W->>W: build prompt from this ticket only, no internal notes
  W->>O: generate with timeout
  O-->>W: output
  W->>W: validate against schema
  W-->>G: ai.suggestion.ready or failed
  G->>A: edit and send as own message
```

An `AiProvider` interface has `OllamaProvider`, `FakeProvider` (tests) and `DisabledProvider`. A circuit breaker hides AI actions after repeated failures. The model has no tools and cannot write to the database. Its output is a stored suggestion.

### File upload flow

```mermaid
flowchart LR
  U[Client] -->|multipart, size limit| A[API]
  A --> C{Ticket access and type allowed?}
  C -->|no| E[Reject]
  C -->|yes| S[Stream to quarantine under random key]
  S --> M[Attachment row: pending]
  M --> J[Worker: verify magic bytes, hash, optional ClamAV]
  J -->|clean| R[ready]
  J -->|bad| X[rejected and deleted]
  R --> D[Download through authorized endpoint as attachment]
```

A `StorageProvider` interface has a local-disk implementation first. An S3-compatible one (SeaweedFS) is a later exercise. The API and worker share one Docker volume.

## D. Database design

One PostgreSQL database, shared schema, with `organization_id` on every tenant-owned row.

### Relationships

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  users ||--o{ memberships : joins
  organizations ||--o{ teams : has
  teams ||--o{ team_members : has
  memberships ||--o{ team_members : in
  organizations ||--o{ contacts : has
  contacts ||--o{ tickets : requests
  memberships o|--o{ tickets : assigned
  teams o|--o{ tickets : queues
  tickets ||--o{ messages : contains
  messages ||--o{ attachments : carries
  tickets ||--o{ ticket_events : logs
  tickets }o--o{ tags : ticket_tags
  categories o|--o{ tickets : classifies
  tickets ||--o{ ai_suggestions : receives
  webhook_endpoints ||--o{ webhook_deliveries : attempts
```

### Conventions

- `id uuid` primary key (UUIDv7, generated in the application), `created_at` and `updated_at` as `timestamptz`.
- Every tenant table also has `organization_id uuid NOT NULL` referencing `organizations`, and `UNIQUE (organization_id, id)`.
- Child rows use composite foreign keys such as `(organization_id, ticket_id)`, so the database rejects a link across tenants.
- Status-like columns are `text` with `CHECK` constraints, which are easier to change than enum types.
- Tokens and keys are stored only as hashes.
- Below, the standard columns are omitted. FK means foreign key, UQ unique, IX index; `org` means `organization_id`.

### Identity and access

| Table | Columns | Keys, constraints, indexes |
| --- | --- | --- |
| users | email, password\_hash, name, email\_verified\_at, disabled\_at | UQ lower(email) |
| organizations | name, slug, settings jsonb, ai\_enabled | UQ slug |
| memberships | org, user\_id, role, status | FK user; UQ (org, user\_id); IX (user\_id) |
| invitations | org, email, role, token\_hash, invited\_by, expires\_at, accepted\_at, revoked\_at | UQ token\_hash; partial UQ (org, lower(email)) while pending |
| sessions | user\_id null, contact\_id null, token\_hash, csrf\_hash, expires\_at, last\_seen\_at, ip, user\_agent | UQ token\_hash; CHECK exactly one principal; IX user\_id, contact\_id, expires\_at |
| auth\_tokens | user\_id null, contact\_id null, purpose, token\_hash, expires\_at, used\_at | UQ token\_hash; CHECK exactly one principal |
| teams | org, name | UQ (org, lower(name)) |
| team\_members | org, team\_id, membership\_id | PK (team\_id, membership\_id); composite FKs |
| contacts | org, email, name, external\_id, verified\_at | partial UQ (org, lower(email)) and (org, external\_id) |

### Tickets and messaging

| Table | Columns | Keys, constraints, indexes |
| --- | --- | --- |
| tickets | org, number, subject, status, priority, channel, contact\_id, assignee\_membership\_id, team\_id, category\_id, last\_message\_seq, last\_message\_at, first\_responded\_at, resolved\_at, closed\_at, first\_response\_due\_at, resolution\_due\_at, sla\_paused\_at, version, search\_vector, deleted\_at | UQ (org, number); composite FKs; indexes below |
| ticket\_counters | org, next\_number | PK org; locked to allocate numbers |
| messages | org, ticket\_id, seq, author\_type, author\_membership\_id, author\_contact\_id, visibility, body, client\_message\_id, search\_vector, redacted\_at | UQ (ticket\_id, seq); UQ (ticket\_id, client\_message\_id); CHECK author matches type; GIN search |
| attachments | org, ticket\_id, message\_id null, uploader, storage\_key, file\_name, mime\_type, size\_bytes, sha256, status | UQ storage\_key; IX (org, ticket\_id) |
| ticket\_reads | org, ticket\_id, membership\_id null, contact\_id null, last\_read\_seq | partial UQ per reader type |
| ticket\_events | org, ticket\_id, actor\_type, actor\_id, type, data jsonb | IX (org, ticket\_id, created\_at); append-only |
| categories | org, name | UQ (org, lower(name)) |
| tags | org, name, color | UQ (org, lower(name)) |
| ticket\_tags | org, ticket\_id, tag\_id | PK (ticket\_id, tag\_id); IX (org, tag\_id) |
| sla\_policies | org, priority, first\_response\_minutes, resolution\_minutes | UQ (org, priority) |

### Platform

| Table | Columns | Keys, constraints, indexes |
| --- | --- | --- |
| notifications | org, membership\_id, type, data, dedupe\_key, read\_at | UQ (membership\_id, dedupe\_key); IX unread by member |
| notification\_preferences | org, membership\_id, type, channel, enabled | PK (membership\_id, type, channel) |
| outbox\_events | org, type, payload, attempts, available\_at, processed\_at | partial IX (available\_at) where unprocessed |
| idempotency\_keys | org, principal, key, request\_hash, response, expires\_at | UQ (org, principal, key) |
| audit\_logs | org, actor\_type, actor\_id, action, target\_type, target\_id, metadata, ip | IX (org, created\_at); app role may only insert and select |
| ai\_suggestions | org, ticket\_id, type, status, model, prompt\_version, output jsonb, requested\_by, decided\_by, latency\_ms | IX (org, ticket\_id, created\_at) |
| api\_keys | org, name, prefix, secret\_hash, scopes, expires\_at, revoked\_at, last\_used\_at | UQ prefix |
| webhook\_endpoints | org, url, secret\_encrypted, events, enabled, failure\_count | IX (org) |
| webhook\_deliveries | org, endpoint\_id, event\_id, attempt, status\_code, error, duration\_ms | UQ (endpoint\_id, event\_id, attempt) |
| widget\_settings | org, public\_key, allowed\_origins, identity\_secret\_encrypted, appearance | UQ org; UQ public\_key |

### Inbox indexes

| Query | Index on tickets |
| --- | --- |
| Open inbox by recent activity | (org, status, last\_message\_at DESC, id) where deleted\_at is null |
| My tickets | (org, assignee\_membership\_id, status, last\_message\_at DESC) |
| Unassigned | partial (org, last\_message\_at DESC) where assignee is null and status is open |
| Team queue | (org, team\_id, status, last\_message\_at DESC) |
| Customer history | (org, contact\_id, created\_at DESC) |
| SLA scan | partial (first\_response\_due\_at) and (resolution\_due\_at) where not yet met and not paused |
| Search | GIN (search\_vector); pg\_trgm on subject only if measured need |

Add each index with its query and keep the `EXPLAIN (ANALYZE, BUFFERS)` output. Indexes without a proven query slow writes.

### Tenant isolation

1. A guard resolves the membership and stores the tenant context in request-scoped `AsyncLocalStorage`.
2. All tenant queries go through `withTenant()`, which opens a transaction and runs `set_config('app.org_id', …, true)`. The setting ends with the transaction, so pooled connections cannot leak it.
3. Each tenant table has `ENABLE` and `FORCE ROW LEVEL SECURITY` with `USING` and `WITH CHECK` on `organization_id`. A missing setting returns no rows.
4. `organizations` is a tenant table too. It has `ENABLE` and `FORCE ROW LEVEL SECURITY` with `USING` and `WITH CHECK` on `id = NULLIF(current_setting('app.org_id', true), '')::uuid`. Create a new organization and seed its rows inside `withTenant(itsNewId)`. Seed scripts also use tenant context. No role has `BYPASSRLS`: `FORCE RLS` applies to `sf_migrator` as well.
5. Roles: `sf_migrator` owns the schema; `sf_app` is neither owner nor `BYPASSRLS`; `sf_system` is limited to cross-tenant jobs (outbox relay, SLA scan) with grants on named tables only; `sf_lookup` is a `NOLOGIN` role without `BYPASSRLS` that owns the lookup functions and no tables.
6. Lookups that happen before the tenant is known (memberships of a user, API key by prefix, widget by public key, invitation by token) use narrow `SECURITY DEFINER` functions owned by `sf_lookup`. Each function has a fixed `search_path`, returns minimal columns, and has `EXECUTE` revoked from `PUBLIC` and granted to `sf_app`. `sf_app` is never a member of `sf_lookup`. `sf_lookup` has `SELECT` policies `TO sf_lookup` only on the tables it needs, with column-level grants. To transfer function ownership, the admin migration wrapper grants `sf_lookup` to `sf_migrator` `WITH INHERIT FALSE, SET TRUE` before `prisma migrate deploy` and revokes it after the run, also when the migration fails; the migration gives `sf_lookup` `CREATE` on the schema only for that step and revokes it after the transfer. `EXECUTE` is revoked from `PUBLIC` and granted to `sf_app` before ownership transfer. T-104 proves this with tests (see `docs/adr/0010-lookup-role.md`, `docs/adr/0014-organizations-memberships.md`).
7. `users`, `sessions` and `auth_tokens` are global and reachable only from the auth module.

A worker job carries `organizationId` and sets the same context. A CI test lists every table with `organization_id` and fails if RLS is missing.

### Deletion and retention

Soft delete applies to tickets only (`deleted_at`, restorable for 30 days, then purged with files). Members are disabled, not deleted, so history stays readable. Sent messages are never edited; an admin can redact one, which is audited. Expired sessions, tokens, outbox rows and idempotency keys are purged by a scheduled job. Audit rows are kept until the organization is deleted.

### Migrations

- Prisma Migrate 7 with committed SQL. RLS policies, roles, partial indexes and triggers are hand-written in the same migrations.
- Each migration is explained and reviewed before it is applied. Never use `db push` outside throwaway experiments.
- Risky changes follow expand, backfill, contract.
- Applied migrations are never edited. CI applies all of them to an empty database and checks for drift.
- Recovery is a new forward migration, plus a tested `pg_dump` restore.

## E. API and WebSocket design

A versioned REST API under `/api/v1` handles every write; OpenAPI is generated from the Zod contracts.

### Conventions

- **Access codes:** `Public`; `Session` (any signed-in principal); `Agent`, `Admin`, `Owner` (staff role or higher); `Contact` (customer, own records only); `Key:scope` (API key); `Visitor` (widget token). Routes declare their rule with `@Access`; a route without a declaration is denied. Current staff permissions are mapped from roles in `packages/contracts`: `organization:read` and `organization:update` (owner and admin have both, agent has read only). See `docs/adr/0015-permission-map-and-default-deny.md`.
- **Common errors, not repeated below:** 400 invalid input, 401 unauthenticated, 403 missing permission or bad CSRF token, 404 missing or owned by another tenant, 429 rate limited, 500 with a request id.
- **Error body:** RFC 9457 problem details: `type`, `title`, `status`, `code`, `detail`, `errors[]`, `requestId`.
- **Lists:** `?cursor=&limit=` (maximum 100) return `{ data, nextCursor }`.
- **Writes:** cookie requests need `X-CSRF-Token`; updates to tickets send `version` and get 409 if stale.
- `{o}` below means `/api/v1/orgs/{orgId}`. `→` separates the request body from the success response.

### Authentication

| Endpoint | Purpose | Access | Request → response | Errors |
| --- | --- | --- | --- | --- |
| POST /auth/register | Create staff account | Public | {email, password, name} → 202 | 422 weak password; same reply for known email |
| POST /auth/verify-email | Confirm address | Public | {token} → 204 | 410 expired or used |
| POST /auth/login | Start session | Public | {email, password} → {user, csrfToken} + cookie | 401 generic |
| POST /auth/logout | End session | Session | → 204 |  |
| POST /auth/logout-all | End all sessions | Session | → 204 |  |
| GET /auth/me | Current principal | Session | → {principal, memberships, csrfToken} |  |
| POST /auth/password/forgot | Send reset link | Public | {email} → 202 always |  |
| POST /auth/password/reset | Set new password | Public | {token, password} → 204 | 410, 422 |
| POST /portal/{slug}/auth/link | Email customer a magic link | Public | {email, name?} → 202 always |  |
| POST /portal/{slug}/auth/consume | Start customer session | Public | {token} → cookie | 410 |

### Organizations, members, teams and contacts

| Endpoint | Purpose | Access | Request → response | Errors |
| --- | --- | --- | --- | --- |
| POST /api/v1/orgs | Create organization | Session, verified staff | {name, slug} → 201 org | 409 slug taken |
| GET {o} | Read settings | Agent | → org |  |
| PATCH {o} | Update settings | Admin | {name?, aiEnabled?, settings?} → org | 422 |
| DELETE {o} | Schedule deletion | Owner, recent password | {confirmSlug, password} → 202 | 401, 422 |
| GET {o}/members | List members | Agent | → page |  |
| PATCH {o}/members/{id} | Change role or status | Admin; owner changes need Owner | {role?, status?} → member | 409 last owner |
| DELETE {o}/members/{id} | Disable member | Admin | → 204 | 409 last owner |
| POST {o}/invitations | Invite | Admin | {email, role} → 201 | 409 already member or pending |
| GET {o}/invitations | List pending | Admin | → page |  |
| DELETE {o}/invitations/{id} | Revoke | Admin | → 204 | 409 accepted |
| POST /api/v1/invitations/accept | Accept | Session with matching email | {token} → membership | 403 email mismatch, 410 |
| GET {o}/teams | List teams | Agent | → list |  |
| POST {o}/teams | Create | Admin | {name} → 201 | 409 name |
| PATCH, DELETE {o}/teams/{id} | Rename or delete | Admin | {name} → team, or 204 | 409 name |
| PUT {o}/teams/{id}/members | Replace team members | Admin | {membershipIds\[\]} → team | 422 unknown member |
| GET {o}/contacts | Search customers | Agent | ?q= → page |  |
| GET {o}/contacts/{id} | Profile and history | Agent | → contact |  |
| PATCH {o}/contacts/{id} | Edit | Agent | {name?, email?} → contact | 409 email |

### Tickets and messages

| Endpoint | Purpose | Access | Request → response | Errors |
| --- | --- | --- | --- | --- |
| GET {o}/tickets | Inbox and search | Agent | ?view, status, priority, teamId, assigneeId, tag, q → page | 422 bad filter |
| POST {o}/tickets | Create for a customer | Agent | {contactId or email, subject, body, priority?} + Idempotency-Key → 201 | 409 key reused |
| GET {o}/tickets/{id} | Detail | Agent | → ticket, contact, tags, SLA |  |
| PATCH {o}/tickets/{id} | Status, priority, category, subject | Agent | {…, version} → ticket | 409 stale, 422 bad transition |
| PUT {o}/tickets/{id}/assignment | Assign member or team | Agent | {membershipId?, teamId?, version} → ticket | 409 stale |
| DELETE {o}/tickets/{id} | Soft delete | Admin | → 204 |  |
| POST {o}/tickets/{id}/restore | Restore | Admin | → ticket | 410 purged |
| GET {o}/tickets/{id}/messages | History and catch-up | Agent | ?afterSeq= or cursor → page |  |
| POST {o}/tickets/{id}/messages | Reply or internal note | Agent | {body, visibility, clientMessageId, attachmentIds\[\]} → 201 | 409 closed |
| POST {o}/messages/{id}/redact | Remove content | Admin | {reason} → message |  |
| PUT {o}/tickets/{id}/read | Mark read | Agent | {seq} → 204 |  |
| GET {o}/tickets/{id}/events | Audit trail of ticket | Agent | → page |  |
| PUT {o}/tickets/{id}/tags | Set tags | Agent | {tagIds\[\]} → tags | 422 |
| GET {o}/tags, {o}/categories | List | Agent | → list |  |
| POST, PATCH, DELETE {o}/tags and /categories | Manage | Admin | {name, color?} → item | 409 name |

### Customer portal

| Endpoint | Purpose | Access | Request → response | Errors |
| --- | --- | --- | --- | --- |
| GET /portal/{slug}/tickets | Own tickets | Contact | → page |  |
| POST /portal/{slug}/tickets | Open ticket | Contact | {subject, body, attachmentIds\[\]} → 201 |  |
| GET /portal/{slug}/tickets/{id} | Own ticket, public fields | Contact | → ticket |  |
| GET, POST /portal/{slug}/tickets/{id}/messages | Public messages and reply | Contact | {body, clientMessageId} → message | 409 closed |
| PUT /portal/{slug}/tickets/{id}/read | Mark read | Contact | {seq} → 204 |  |

### Files, notifications, SLA, analytics and audit

| Endpoint | Purpose | Access | Request → response | Errors |
| --- | --- | --- | --- | --- |
| POST {o}/tickets/{id}/attachments | Upload | Agent; portal equivalent for Contact | multipart → 202 {id, status} | 413 too large, 415 type |
| GET /api/v1/attachments/{id}/content | Download | Session with ticket access | → file stream | 409 not scanned yet |
| GET {o}/notifications | List own | Agent | ?unread → page |  |
| POST {o}/notifications/read | Mark read | Agent | {ids\[\] or all} → 204 |  |
| GET, PUT {o}/notification-preferences | Own preferences | Agent | {type, channel, enabled}\[\] → list |  |
| GET, PUT {o}/sla-policies | SLA targets | Admin | policies\[\] → policies | 422 |
| GET {o}/analytics/summary | Volume, response, resolution, SLA | Admin | ?from, to, teamId → metrics | 422 range over 366 days |
| GET {o}/analytics/agents | Agent performance | Admin | ?from, to → rows | 422 |
| GET {o}/audit-logs | Review actions | Admin | ?actor, action, from, to → page |  |
| GET {o}/jobs/failed | Failed jobs of this org | Admin | → page |  |
| POST {o}/jobs/failed/{id}/retry | Retry | Admin | → 202 | 409 already running |
| GET /health/live, /health/ready | Probes | Public, internal network | → status | 503 |

### AI

| Endpoint | Purpose | Access | Request → response | Errors |
| --- | --- | --- | --- | --- |
| POST {o}/tickets/{id}/ai/{kind} | Request summary, reply or triage | Agent | → 202 {suggestionId} | 409 already running, 503 AI unavailable, 403 AI disabled |
| GET {o}/ai/suggestions/{id} | Result | Agent | → suggestion |  |
| POST {o}/ai/suggestions/{id}/decision | Record accept, edit or reject | Agent | {decision} → 204 | 409 decided |

### Integration (1.x)

| Endpoint | Purpose | Access | Request → response | Errors |
| --- | --- | --- | --- | --- |
| GET, POST {o}/api-keys | List or create | Admin | {name, scopes\[\], expiresAt?} → key shown once | 422 scope |
| DELETE {o}/api-keys/{id} | Revoke | Admin | → 204 |  |
| GET, POST {o}/webhooks | List or create | Admin | {url, events\[\]} → endpoint and secret once | 422 blocked URL |
| PATCH, DELETE {o}/webhooks/{id} | Change or remove | Admin | {url?, events?, enabled?} | 422 |
| GET {o}/webhooks/{id}/deliveries | Delivery log | Admin | → page |  |
| POST {o}/webhooks/deliveries/{id}/replay | Resend | Admin | → 202 | 409 disabled |
| GET, PUT {o}/widget | Configure widget | Admin | {allowedOrigins\[\], appearance} → settings | 422 |
| POST /widget/v1/sessions | Start visitor session | Public key | {publicKey, identity?} → {visitorToken} | 403 origin or signature |
| GET, POST /widget/v1/conversations | List or start | Visitor | {body} → ticket |  |
| GET, POST /widget/v1/conversations/{id}/messages | Chat | Visitor | {body, clientMessageId} → message | 409 closed |
| GET, POST /public/v1/tickets | List or create | Key:tickets:read or write | ticket fields → ticket | 409 idempotency |
| GET, PATCH /public/v1/tickets/{id} | Read or update | Key:tickets:read or write | {status?, version} | 409 |
| POST /public/v1/tickets/{id}/messages | Add public reply | Key:tickets:write | {body, clientMessageId} → message | 409 |

### WebSocket events

The handshake authenticates with the session cookie (plus an `Origin` check) or a visitor token. The server alone decides room membership.

| Direction | Event | Payload | Who receives or may send |
| --- | --- | --- | --- |
| client to server | ticket.subscribe, ticket.unsubscribe | {ticketId} with acknowledgement | Anyone with access to that ticket |
| client to server | typing.start, typing.stop | {ticketId} | Subscribers; throttled |
| client to server | presence.heartbeat | {} | Staff, every 25 s |
| server to client | message.created | {ticketId, message, seq} | Public: both sides. Internal: staff room only |
| server to client | ticket.created, ticket.updated | {ticketId, changes, version} | Staff of the org; customer gets public fields |
| server to client | read.updated | {ticketId, readerType, seq} | Ticket subscribers |
| server to client | typing.changed | {ticketId, who, isTyping} | Other subscribers; expires after 5 s |
| server to client | presence.changed | {membershipId, status} | Staff of the org |
| server to client | notification.created | {notification} | That member |
| server to client | ai.suggestion.ready, ai.suggestion.failed | {suggestionId, ticketId} | The requester |
| server to client | session.revoked | {reason} then disconnect | Affected principal |

Rooms: `org:{id}:staff`, `ticket:{id}:staff`, `ticket:{id}:public`, `member:{id}`. Socket errors return `{ok:false, code}` in the acknowledgement: `unauthorized`, `not_found`, `rate_limited` or `invalid`.

## F. Security architecture

The three worst failures are cross-tenant access, internal notes reaching a customer, and account or token takeover.

### Controls

| Area | Controls |
| --- | --- |
| Authentication | argon2id (parameters tuned on your machine, at least OWASP minimums); 12-character minimum and a common-password blocklist; generic errors; per-account and per-IP throttling; session rotation at login; hashed single-use tokens |
| Authorization | Deny by default: a route without an explicit access decorator fails a test. Role-to-permission map in one shared file. Object-level checks in services, not only route guards. |
| Tenant isolation | Tenant scoping, composite foreign keys, forced RLS; tenant id in cache keys, rooms, job data and file paths |
| SQL injection | Prisma parameterized queries; raw SQL only through tagged templates; lint ban on `$queryRawUnsafe`; allowlisted sort fields |
| XSS | Messages stored as plain text or a restricted Markdown, sanitized on render; no `dangerouslySetInnerHTML` without sanitizer; Content Security Policy with nonces |
| CSRF | SameSite=Lax cookie, synchronizer token, `Origin` check on unsafe methods and on socket handshake; no state change on GET |
| Rate limiting | Redis-backed limits per IP, account, API key and organization; stricter for login, reset, magic link, widget, uploads and AI |
| File uploads | Size and count limits, type allowlist checked by magic bytes, random storage keys, quarantine until checked, `Content-Disposition: attachment`, `nosniff`, no SVG or HTML inline |
| WebSockets | Authenticate at handshake, authorize every subscribe, validate every payload, cap message size and event rate, disconnect on revocation |
| Secrets | Environment variables validated at startup, `.env` ignored by Git, `.env.example` with dummy values, secret scanning in CI, encryption key for stored webhook and widget secrets |
| API keys | `sf_live_` prefix plus at least 256 random bits, only a hash stored, shown once, scoped, expiring, revocable |
| Webhooks | HMAC signature with timestamp and event id; block private, loopback and link-local addresses after DNS resolution; pin the resolved address; no redirects; short timeout |
| Widget | Allowed-origin list and `frame-ancestors`; validate `postMessage` origin; short-lived visitor token; HMAC identity verification before linking to a known customer |
| AI | Treat ticket text as hostile input; no tools or secrets in prompts; only this ticket’s public messages; schema-validated output; human sends |
| Audit and logs | Structured logs with request id; redact passwords, tokens, cookies and message bodies; audit role changes, invitations, keys, webhooks, deletions, redactions, exports and failed logins |
| Supply chain | Lockfile, pinned image tags, dependency audit and update bot, few dependencies |

The allowed-origin list stops other websites from embedding your widget, but a script can forge `Origin`. Rate limits and token scope are the real defence.

The SSRF rules block local webhook receivers. Development uses an explicit allowlist variable that production mode refuses.

### Critical risks and their tests

| Rank | Risk | How to test it |
| --- | --- | --- |
| 1 | Cross-tenant read or write | Two seeded organizations; call every endpoint and socket event as B with A’s ids and expect 404 with no data change. Query as `sf_app` with no tenant set and expect no rows. |
| 2 | Internal note leaks | Plant a unique marker in a note; assert it never appears in portal, widget, public API, socket, email, webhook or AI prompt output |
| 3 | Broken role checks | Matrix test: each role against each endpoint, generated from route metadata |
| 4 | Session or token theft and reuse | Reuse reset, invite and magic tokens; use a session after logout and role removal; check cookie flags |
| 5 | Stored XSS | Payload corpus in every text field, rendered in Playwright; assert no script runs |
| 6 | SSRF through webhooks | URLs for loopback, metadata and private ranges, IPv6 forms, DNS rebinding with a fake resolver |
| 7 | Malicious upload | Wrong magic bytes, oversize, path traversal names, EICAR test file if ClamAV is on |
| 8 | Prompt injection | Customer text ordering the model to reveal or send data; assert only a reviewable suggestion results |

Write a short threat model before M1 and revisit it at the end of each milestone.

## G. Development roadmap

Build isolation and identity first, then one vertical slice at a time; M0 to M6 make version 1.0.

```mermaid
flowchart LR
  M0[M0 Foundation] --> M1[M1 Identity and tenancy]
  M1 --> M2[M2 Tickets]
  M2 --> M3[M3 Real time]
  M2 --> M4[M4 Jobs and SLA]
  M3 --> M5[M5 Files and portal]
  M4 --> M5
  M5 --> M6[M6 Harden and release 1.0]
  M6 --> M7[M7 AI]
  M6 --> M8[M8 Analytics]
  M6 --> M9[M9 API, webhooks, widget]
  M7 --> M10[M10 Portfolio polish]
  M8 --> M10
  M9 --> M10
```

Priority: **P0** blocks the release, **P1** is expected in it, **P2** can slip. Size is complexity: S, M, L. A task is done when its acceptance criteria and listed tests pass **and** the shared definition of done holds:

- [ ] Lint, type check and tests pass in CI
- [ ] Inputs validated, permissions and tenant isolation tested for new endpoints and events
- [ ] Migration reviewed and applied to an empty and an existing database
- [ ] OpenAPI, documentation and decision records updated
- [ ] No secrets or sensitive data in code or logs
- [ ] Merged through a pull request with meaningful commits

### M0: foundation

| ID | Task | Deps | Pri, size | Acceptance criteria | Tests |
| --- | --- | --- | --- | --- | --- |
| T-001 | pnpm and Turborepo monorepo, strict TypeScript, lint, format, pinned versions | none | P0 S | Fresh clone installs and builds on WSL2; versions recorded | CI build |
| T-002 | Docker Compose: PostgreSQL, Redis, Mailpit, health checks | T-001 | P0 S | One command starts all; data survives restart | Smoke script |
| T-003 | NestJS skeleton: config validation, logging, errors, health, Zod pipe, OpenAPI | T-001 | P0 M | Bad config stops startup; errors follow the standard shape | Unit, API |
| T-004 | Prisma 7, database roles, `withTenant()`, RLS proof of concept | T-002, T-003 | P0 L | Unscoped query returns no rows; 100 parallel requests never cross tenants | Integration with real PostgreSQL |
| T-005 | Test harness and GitHub Actions with Testcontainers and Playwright | T-003 | P0 M | Pipeline runs on every pull request | A sample test per layer |
| T-006 | Next.js shell, Tailwind, shadcn/ui, Caddy same-origin proxy | T-001, T-002 | P0 M | Page calls API with no CORS; socket upgrade passes proxy | E2E smoke |
| T-007 | Threat model and first decision records | T-004 | P1 S | Records for decisions 1 to 8 merged | Review |

### M1: identity and tenancy

| ID | Task | Deps | Pri, size | Acceptance criteria | Tests |
| --- | --- | --- | --- | --- | --- |
| T-101 | Users, register, verify email | T-004, T-005 | P0 M | Verified user exists; duplicate email not disclosed | Unit, API |
| T-102 | Sessions, login, logout, CSRF, throttling | T-101 | P0 L | Cookie flags correct; revoked session fails; lockout works | API, security |
| T-103 | Password reset | T-102 | P0 S | Token single-use; all sessions end | API |
| T-104 | Organizations, memberships, tenant guard | T-102 | P0 L | Non-members get 404; creator is owner | API, isolation |
| T-105 | Permission map and guards | T-104 | P0 M | Undecorated route fails CI | Role matrix |
| T-106 | Invitations and member management | T-105 | P0 M | Expired or mismatched invite fails; last owner protected, also under concurrency | API, concurrency |
| T-107 | Teams | T-106 | P1 S | Only same-org members can be added | API, isolation |
| T-108 | Audit log service | T-105 | P1 S | Listed actions recorded; app role cannot update rows | Integration |
| T-109 | Auth and member screens | T-106, T-006 | P0 M | Invite to login works in a browser | Playwright |

### M2: tickets and inbox

| ID | Task | Deps | Pri, size | Acceptance criteria | Tests |
| --- | --- | --- | --- | --- | --- |
| T-201 | Contacts | T-105 | P0 S | Email unique per org | API, isolation |
| T-202 | Tickets, numbering, status rules | T-201 | P0 L | 50 parallel creates give unique numbers; bad transition rejected | Unit, concurrency |
| T-203 | Messages, internal notes, sequence | T-202 | P0 M | Ordered; retry creates no duplicate | Integration, leak test |
| T-204 | Assignment, priority, optimistic locking | T-202, T-107 | P0 M | Concurrent assign gives one 409 | Concurrency |
| T-205 | Tags, categories, history | T-202 | P1 S | Every change produces an event | Integration |
| T-206 | Inbox views, filters, search, cursor pagination | T-204, T-205 | P0 L | Meets latency target on seed data; plans saved | Integration, performance |
| T-207 | Agent inbox and ticket screens | T-206, T-203 | P0 L | Full agent flow in browser; keyboard usable | Playwright, accessibility |

### M3: real time

| ID | Task | Deps | Pri, size | Acceptance criteria | Tests |
| --- | --- | --- | --- | --- | --- |
| T-301 | Authenticated gateway, rooms, Redis adapter | T-203 | P0 L | Unauthorized subscribe refused; works across two API instances | Socket integration |
| T-302 | Live messages and ticket updates, reconnect catch-up | T-301 | P0 L | Disconnect, send 20, reconnect: all 20, once, in order | Socket, E2E |
| T-303 | Read markers, typing, presence | T-302 | P1 M | Multi-tab presence correct; typing expires | Socket |
| T-304 | Revocation disconnects sockets | T-301 | P0 S | Removed member gets no further events | Socket, security |

### M4: background work, notifications, SLA

| ID | Task | Deps | Pri, size | Acceptance criteria | Tests |
| --- | --- | --- | --- | --- | --- |
| T-401 | Worker process, outbox relay | T-203 | P0 L | Killing the worker loses no event | Failure injection |
| T-402 | Retries, idempotency, failed-job view | T-401 | P0 M | Duplicate delivery has one effect; manual retry works | Integration |
| T-403 | In-app and email notifications, preferences | T-402, T-301 | P1 M | Preferences honored; mail visible in Mailpit | Integration |
| T-404 | SLA policies, clocks, pause, breach alerts | T-401, T-202 | P0 L | Correct with a fake clock; one alert per breach | Unit, integration |

### M5: files and customer portal

| ID | Task | Deps | Pri, size | Acceptance criteria | Tests |
| --- | --- | --- | --- | --- | --- |
| T-501 | Storage interface, secure upload and download | T-402 | P0 L | Malicious cases rejected; foreign tenant gets 404 | Security, isolation |
| T-502 | Magic-link customer auth | T-403, T-201 | P0 M | Single-use; no account disclosure | API |
| T-503 | Portal tickets and chat | T-502, T-302, T-501 | P0 L | Customer sees own public data only | E2E, leak test |

### M6: harden and release 1.0

| ID | Task | Deps | Pri, size | Acceptance criteria | Tests |
| --- | --- | --- | --- | --- | --- |
| T-601 | Security pass: CSP, headers, limits, scans | T-503, T-404 | P0 M | Section F risk tests 1 to 5 and 7 pass | Security suite |
| T-602 | Metrics, correlation ids, graceful shutdown | T-401 | P1 M | One request traceable into its job; restart drops nothing | Failure injection |
| T-603 | Load tests and index tuning | T-601 | P1 M | Results recorded against targets | k6 |
| T-604 | Production Compose, backup and restore, README, demo seed | T-601 | P0 M | Clean machine runs it; restore verified | Clean-room run |

### M7 to M10: version 1.x

| ID | Task | Deps | Pri, size | Acceptance criteria | Tests |
| --- | --- | --- | --- | --- | --- |
| T-701 | AI provider interface, fake, circuit breaker | T-604 | P1 M | App fully works with Ollama stopped | Unit, integration |
| T-702 | Ollama summary and reply, approval UI | T-701 | P1 L | Nothing sends without a click | E2E, injection |
| T-703 | Triage suggestions and evaluation set | T-702 | P2 M | Accuracy and latency of chosen model recorded on labelled tickets | Evaluation script |
| T-801 | Metric queries and definitions | T-404, T-604 | P1 M | Results match a hand-calculated fixture across time zones | Database |
| T-802 | Analytics dashboard | T-801 | P1 M | Date and team filters work | E2E |
| T-901 | API keys and public API | T-604 | P1 M | Scopes and limits enforced | API, security |
| T-902 | Signed webhooks with retries and replay | T-901, T-402 | P1 L | SSRF suite passes; endpoint disabled after repeated failure | Security, integration |
| T-903 | Embeddable widget | T-604, T-503 | P2 L | Works on a different origin; bundle size recorded | E2E |
| T-1001 | Architecture docs, demo video, benchmark report | M7 to M9 | P1 M | A stranger can run and understand it | Peer review |

## H. Testing strategy

Test mostly against real PostgreSQL and Redis, because the riskiest behavior (RLS, locks, constraints, queues) disappears behind mocks.

Vitest runs unit and integration tests (NestJS needs an SWC transform so decorator metadata is emitted), Supertest drives the API, Testcontainers supplies services, Playwright covers browsers and k6 covers load.

| Layer | What it proves | Examples | When |
| --- | --- | --- | --- |
| Unit | Pure domain rules | Status transitions, SLA arithmetic, permission map; fake clock | Every commit |
| Integration | Services with real stores | Numbering under concurrency, outbox writes, rollbacks | Every PR |
| API | HTTP contract | Status codes, validation, cookies, response matches Zod schema, OpenAPI diff | Every PR |
| Database | Schema guarantees | Migrations on empty and seeded database, RLS on every tenant table, composite keys reject cross-tenant links | Every PR |
| Authorization | Role rules | Generated role by endpoint matrix; object-level cases | Every PR |
| Tenant isolation | No leakage | Two-organization fixture across REST, sockets, jobs, files, cache, search, analytics | Every PR, blocking |
| WebSocket | Event behavior | Auth, subscribe refusal, ordering, reconnect, two instances, revocation | Every PR |
| Background jobs | Reliability | Duplicate delivery, retry exhaustion, worker killed mid-job, Redis restart | Every PR; failure drills per milestone |
| End to end | Critical journeys | Invite and login; customer asks and agent replies live; SLA breach alert; AI approval | PR smoke, full run nightly |
| Performance | Targets hold | Inbox list, search, message send, 500 sockets; record hardware and data size | Per release |
| Security | Section F risks | Abuse cases, dependency and secret scans | Every PR and release |

### Rules

- Each test creates its own organizations; no shared mutable fixtures and no fixed sleeps.
- Integration tests connect as `sf_app`. Testing as the superuser would silently bypass RLS.
- AI tests use `FakeProvider`. Real-model evaluation is a separate script, never a CI gate.
- A fixed bug gets a regression test first.
- Coverage is a guide (aim near 80% on domain services), not proof.

## I. Repository structure

Three applications and a few small packages; add a package only when two applications share the code.

```text
supportflow/
├─ apps/
│  ├─ web/                  Next.js UI
│  │  └─ src/{app,features,components,lib}
│  ├─ api/                  NestJS; two entrypoints
│  │  ├─ src/main.ts        HTTP and sockets
│  │  ├─ src/worker.ts      queue processors
│  │  ├─ src/modules/       one folder per domain module
│  │  ├─ src/platform/      tenancy, database, queue, storage, logging
│  │  └─ test/              integration, API, isolation suites
│  └─ widget/               (M9) small Vite app and loader script
├─ packages/
│  ├─ contracts/            Zod schemas, event types, permission names
│  ├─ database/             Prisma schema, migrations, seed, client
│  └─ config/               shared tsconfig and lint settings
├─ e2e/                     Playwright journeys
├─ perf/                    k6 scripts and recorded results
├─ infra/
│  ├─ docker/               Dockerfiles, Caddyfile, DB role setup
│  └─ compose/              dev, test and production Compose files
├─ scripts/                 setup, reset, seed, backup, restore
├─ docs/
│  ├─ architecture/         these planning documents
│  ├─ adr/                  one file per decision
│  ├─ security/             threat model
│  └─ runbooks/             failed jobs, restore, key rotation
├─ .github/workflows/       CI
├─ .env.example
├─ turbo.json
└─ pnpm-workspace.yaml
```

`apps/web` may import `contracts` but never `database`; a lint rule enforces it. There is no shared UI package until a second application needs one. In WSL2, keep the repository in the Linux file system, not under `/mnt/c`, or file watching and installs will be slow.

## J. Portfolio and interview strategy

Interviewers are persuaded by evidence that hard problems were solved and verified, not by a feature list.

### Problems to demonstrate

1. Tenant isolation that survives a developer mistake: show a test where a deliberately unscoped query returns nothing.
2. Ordered, exactly-once-looking chat on at-least-once delivery, across two API instances.
3. No lost jobs when the worker is killed, using the outbox and idempotent processors.
4. Concurrency: ticket numbering, assignment conflicts, last-owner protection.
5. Safe integration points: webhooks against SSRF, uploads, prompt injection.

### Benchmarks to publish

State hardware, data size and method, and publish the misses too.

| Benchmark | What makes it interesting |
| --- | --- |
| Inbox query before and after an index | Query plans side by side |
| RLS overhead | p95 with and without policies, on a throwaway database |
| Message delivery latency at 100 and 500 sockets | Behavior under load |
| Outbox drain after a worker outage | Recovery time |
| Local model latency and triage accuracy | Honest AI evaluation |

### Decisions to record

Modular monolith; shared schema with RLS; sessions over JWT; REST writes with socket push; outbox; ticket as conversation; storage adapter; Prisma 7 pin; AI provider and human approval. Each record states context, options, choice and consequences.

### README structure

1. One sentence, a short GIF and the CI badge
2. What it demonstrates, with links to the code and tests
3. Architecture diagram and key decisions
4. Quick start with demo accounts
5. Testing, security model and benchmarks
6. Known limitations and roadmap
7. License and acknowledgements

### Demo scenarios (about five minutes)

1. A customer opens a ticket; it appears live in the agent inbox.
2. Two agents view it; assignment conflicts resolve cleanly and an internal note stays internal.
3. Kill the worker, create work, restart it, and show nothing was lost.
4. Try to read another organization’s ticket and get 404.
5. Stop Ollama and show the app still works; start it and approve an edited suggestion.

### Questions you should be able to answer

- Why a monolith, and which module would you extract first?
- How does RLS work with a connection pool, and what bypasses it?
- What happens if the process dies after commit but before publish?
- Why is exactly-once delivery not available, and what do you do instead?
- How do reconnecting clients know what they missed?
- How would you scale sockets, and what would break at ten times the load?
- Why cookies over JWT, and how do you stop CSRF?
- How did you choose each index, and what does it cost?
- How do you change a column without downtime?
- What can prompt injection do here, and what stops it?
- What would you do differently?

### Progress and next step

- [ ] Planning reviewed and decisions approved
- [ ] M0 foundation
- [ ] M1 identity and tenancy
- [ ] M2 tickets and inbox
- [ ] M3 real time
- [ ] M4 jobs, notifications and SLA
- [ ] M5 files and portal
- [ ] M6 version 1.0 released
- [ ] M7 to M10 version 1.x

After approval, the first session covers T-001: its dependencies, the exact versions checked on that day, complete files and how to verify them. Nothing here has been implemented or tested yet.
