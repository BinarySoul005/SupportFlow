# ADR-0008: Transactional outbox between PostgreSQL and BullMQ

## Status
Accepted.

## Context
Background work includes email, SLA checks, notifications, AI calls, webhooks and file scans. A crash between a database commit and a queue push would lose a job the user was promised. Redis must be able to restart without losing acknowledged jobs (`infra/compose/dev.yml` runs Redis with `appendonly yes` and `maxmemory-policy noeviction`), but Redis is not the system of record.

The schema in `docs/PLAN.md` section D already defines `outbox_events` with `organization_id`, `type`, `payload`, `attempts`, `available_at` and `processed_at`, with a partial index on unprocessed rows.

## Options considered
1. Push to BullMQ inside the request handler after commit. Simple, but a crash or Redis failure between commit and push loses the job.
2. Write domain rows and an outbox row in the same transaction; a relay moves rows to BullMQ. No lost job after a commit; one extra table and relay process.
3. Poll the database from each processor with no queue. No lost job, but no backoff, concurrency control or failed-job view.

## Choice
Option 2. A service writes its domain rows and `outbox_events` rows in one transaction. The worker relay claims rows with `FOR UPDATE SKIP LOCKED` and pushes them to BullMQ. The outbox event id becomes the BullMQ job id, so a redelivered row creates the same job. Processors are idempotent: side effects check a unique key first. Retries use exponential backoff; exhausted jobs go to a failed set with an admin view and manual retry.

## Consequences
- Delivery is at least once, never exactly once. Every processor must be safe to run twice; tests cover duplicate delivery.
- A job carries `organizationId` and runs through `withTenant()` so RLS still applies in the worker.
- SLA deadlines are columns on the ticket scanned every minute instead of one delayed job per ticket, so losing Redis does not lose the schedule.
- T-401 and T-402 build the relay, retries and failed-job view; until then email goes through a `Mailer` interface, per `docs/tasks/M1.md`.
