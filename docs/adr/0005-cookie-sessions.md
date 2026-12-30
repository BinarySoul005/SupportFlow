# ADR-0005: Server-side sessions in cookies, not JWTs

## Status
Accepted.

## Context
SupportFlow has staff sessions and customer sessions. A user can be disabled, removed from an organization, lose an owner role or log out everywhere. Tokens must stop working at once, including for connected sockets. The browser and API share one origin through Caddy, so cookies need no cross-site flow.

A JWT cannot be revoked without a server-side deny list or short lifetimes plus refresh rotation, which is a session store with extra steps. The database schema in `docs/PLAN.md` section D already defines `sessions` with `token_hash`, `csrf_hash`, expiry fields and one principal per row.

## Options considered
1. JWT access tokens in local storage or cookies, with a refresh token. Stateless reads, but revocation needs extra infrastructure, tokens leak through JavaScript, and secrets must be managed.
2. Server-side sessions stored in PostgreSQL, referenced by an `HttpOnly` cookie. One lookup per request, instant revocation, no token data in the browser.
3. Encrypted cookie sessions. No server lookup, but no revocation list, and size limits on cookie data.

## Choice
Option 2. A random session token goes in an `HttpOnly`, `Secure` (configurable for local), `SameSite=Lax` cookie. The database stores only a hash of the token and a hash of the CSRF token. Sessions have 7-day idle and 30-day absolute expiry, rotate at login, and are deleted on logout, logout-all, password reset, role removal and disable. Sockets authenticate with the same cookie and disconnect on revocation.

## Consequences
- Each authenticated request does a session and membership lookup; this is planned to be a single indexed query.
- CSRF protection is required: synchronizer token plus an `Origin` check on unsafe methods and the socket handshake. No state change on `GET`.
- Session cleanup is a scheduled purge, planned with the retention jobs in T-604.
- No JWT library is needed, and browser JavaScript never sees a session token.
