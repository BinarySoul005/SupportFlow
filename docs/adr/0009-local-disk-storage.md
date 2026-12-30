# ADR-0009: Local disk storage first, no MinIO

## Status
Accepted.

## Context
SupportFlow needs file attachments for tickets: upload, quarantine, scan, download through an authorized endpoint. MinIO's community repository was archived in April 2026, so pinning it as a dependency adds risk. The product must run from a clean clone on one machine with one Compose file or native services, with no paid service.

Uploads are untrusted input. Files must be stored under random keys, kept out of the web root, and served only through the API with `Content-Disposition: attachment` and `nosniff`.

## Options considered
1. MinIO (S3) in Compose. S3 API and a console, but an archived community project adds maintenance and security risk.
2. Local disk behind a `StorageProvider` interface, with a later S3-compatible adapter (for example SeaweedFS) as an option. Works in Compose with a shared volume between API and worker; small implementation.
3. Store files in PostgreSQL `bytea`. No extra volume, but database size, backup time and memory use grow with attachments.

## Choice
Option 2. Define a `StorageProvider` interface and implement local disk first. Files live under a data directory with random storage keys; the API and worker share one Docker volume (`docs/PLAN.md` section C). Uploads stream to quarantine, get an `attachments` row with status `pending`, and the worker verifies magic bytes, size and hash (optionally ClamAV) before marking them `ready` or deleting them.

## Consequences
- A storage interface and tests are written even though only one adapter ships. A second adapter can be added without changing services.
- Download never serves a file directly from disk or the proxy; the API authorizes access, checks the scan status and sets safe headers.
- Files are per-tenant data: the operation must run under the tenant context, and purge jobs delete files when tickets are purged.
- T-501 builds upload, download and scanning; T-604 covers backup and restore of the data directory.
