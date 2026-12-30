# ADR-0002: A ticket is the conversation

## Status
Accepted.

## Context
SupportFlow needs a ticket lifecycle (status, assignee, priority, SLA) and a message history with replies and internal notes. `docs/PLAN.md` section D lists `tickets` and `messages`. A separate `conversations` table would duplicate the ticket lifecycle: two status fields, two assignees, and a sync step when a conversation becomes a ticket.

The schema also needs per-ticket ordering for real-time catch-up (`seq`), deduplication on retry (`clientMessageId`), and one visibility flag to keep internal notes away from customers.

## Options considered
1. Separate `conversations` and `tickets` tables. A conversation can hold several tickets, but every ticket change must update two rows, and the UI must explain both statuses.
2. One `tickets` table with `messages` that carry `visibility` (`public` or `internal`) and per-ticket `seq`.
3. A single table for both tickets and messages. Rejected immediately: messages have no independent status and tickets have no body order.

## Choice
Option 2. A ticket is the conversation. `tickets` holds status, priority, assignee, team, SLA deadlines and `last_message_seq`. `messages` holds `ticket_id`, `seq`, author fields, `visibility`, `body` and `client_message_id`. Internal notes are messages with `visibility = internal`, so one stream keeps order and one query enforces visibility.

## Consequences
- Grouping several tickets into one chat history needs a later migration. That is out of scope for 1.0.
- The ticket row is the lock point for numbering and message order: incrementing `last_message_seq` inside the message transaction gives gap-free per-ticket order.
- Every read of messages must filter by visibility for the caller. The leak tests in `docs/PLAN.md` section F rank 2 cover portal, widget, public API, sockets, email, webhooks and AI prompts.
- The ticket detail page can render replies and notes from one ordered stream.
