# ADR-0001: Local services (Compose and native)

## Status
Accepted.

## Context
SupportFlow needs PostgreSQL, Redis and Mailpit for local development. Docker is the primary path, but the sandbox used for development cannot run Docker. Both environments must use the same variables (`DATABASE_URL`, `REDIS_URL`, SMTP settings) so code does not branch on the host.

## Options considered
1. Docker Compose only. Simple and reproducible, but unusable in this sandbox and on machines without Docker.
2. Native install scripts only. Works everywhere but drifts from the CI image versions.
3. Docker Compose as the source of truth, plus a native script that installs the same pinned versions into a gitignored folder.

## Choice
Option 3. Compose file at `infra/compose/dev.yml` pins `postgres:16.16`, `redis:7.0.15` and `axllent/mailpit:v1.35.1`, with health checks, named volumes and localhost-bound ports. `scripts/dev-services.sh` installs the same versions (PostgreSQL 16.16 and Redis 7.0.15 from Ubuntu packages, Mailpit 1.35.1) into `.local/services`, verifies SHA-256 checksums, and supports `install`, `start`, `stop`, `reset` and `status` without root. `scripts/reset-compose.sh` resets Compose volumes after confirmation.

## Consequences
- Redis runs with `maxmemory-policy noeviction` and AOF persistence, because BullMQ must not lose keys.
- Both environments read the same environment variables from `.env.example`.
- Binaries and data stay under `.local/`, which is gitignored; only scripts and the Compose file are committed.
- The Compose file is proven in GitHub Actions; the native path is proven in this sandbox. WSL2 is not verified here.
