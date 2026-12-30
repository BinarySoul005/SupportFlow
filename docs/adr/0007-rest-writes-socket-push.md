# ADR-0007: Clients write over REST, Socket.IO only pushes

## Status
Accepted.

## Context
The product needs live messaging, typing and presence. Writing through a socket event is common, but it creates two write paths with separate validation, authentication and idempotency rules. `docs/PLAN.md` section E also requires one validated REST write path for every client, including the future widget and public API.

Socket.IO delivery is not guaranteed for a disconnected client. Messages must be saved before they are emitted and ordered by a per-ticket sequence. The schema uses `messages.seq` with `UNIQUE (ticket_id, seq)` and `client_message_id` with `UNIQUE (ticket_id, client_message_id)`.

## Options considered
1. Socket events write and broadcast. Lower latency, but two code paths for validation, permissions and duplicates, and reconnect logic is harder to prove.
2. REST writes in one transaction; Socket.IO pushes events; reconnect catch-up reads messages after the last seen `seq`.
3. REST writes with long polling for updates. Simple, but no typing or presence and worse latency.

## Choice
Option 2. Every write is a REST call. The handler validates input, checks access, writes messages and the ticket sequence and outbox row in one transaction, then returns `201` with the saved `seq`. The API publishes events over Socket.IO. Clients ignore duplicate `seq` values and, after reconnect, call `GET .../messages?afterSeq=`. Sockets are used for server-to-client events plus `typing.start`, `typing.stop` and `presence.heartbeat` from clients.

## Consequences
- Sending has one more HTTP round trip before the event arrives; the target is a 500 ms p95 from send to receive.
- The ticket row is locked while `last_message_seq` increments, which gives gap-free order per ticket.
- Authorization for subscribe and every client event is checked on the server; rooms are assigned by the server, never by the client.
- If a direct emit fails, the outbox relay publishes the event too, and clients deduplicate by `seq`.
