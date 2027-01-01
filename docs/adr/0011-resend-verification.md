# ADR-0011: Resend verification endpoint

Status: Accepted

## Context

`docs/PLAN.md` lacks a resend path for email verification. Registration returns 202 for both new and known emails, and mail can fail after account creation. Without a resend path, a user whose verification email is lost cannot verify without re-registering, which is a no-op for a known email.

## Options considered

- Re-register to trigger a new token. Rejected: re-registration of a known email returns 202 with no token (for verified accounts) and does not reset anything, so it cannot reliably resend.
- `POST /api/v1/auth/resend-verification` with `{email}`. Accepted: explicit, always 202, no account disclosure, issues a token only for an unverified account.

## Choice

Add `POST /api/v1/auth/resend-verification` returning 202 for every email. It creates a new single-use expiring token only when an unverified user exists for that email. It sends no email and creates no token for a verified or unknown email.

## Consequences

- Register and resend are not rate limited until T-102; both are open to abuse until then (noted in `docs/security/threat-model.md`).
- Tokens accumulate per user; expired and used tokens are purged by the scheduled job planned in T-604.