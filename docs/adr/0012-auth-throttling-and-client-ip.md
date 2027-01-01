# ADR-0012: Auth throttling, known-device cookies and client IP trust

Status: Accepted

## Context

T-102 adds login, logout, logout-all and `/me` with server-side cookie sessions (ADR-0005). Password guessing must be limited per IP, per `(email, IP)` and per account across IPs, without letting attackers lock a real user out forever or learn whether an email exists. Attempts must be reserved before the password check so parallel requests cannot exceed a limit.

The API also runs behind Caddy. Client IPs come from `X-Forwarded-For`, which any client can send. Only Caddy may set the client IP.

## Options considered

- Per-IP limit only: an attacker with many IPs is not slowed.
- Per-account limit only: an attacker can lock out a victim from a new IP indefinitely.
- Per-account ceiling with a signed known-device cookie: an attacker with many IPs hits the ceiling, while a browser that already logged in successfully keeps access through a per-device limit.
- Synchronizer CSRF token for login: not possible before a session exists. Login relies on an `Origin` check, `SameSite=Lax` cookies and session rotation.

## Choice

- **Per-IP limit:** 20 failures per 15 minutes across all emails. Over the limit, even a correct password gets `429` with `RATE_LIMITED` and `Retry-After`.
- **Per `(email, IP)` limit:** 5 failures per 15 minutes. Over the limit, even a correct password gets `429` with `RATE_LIMITED` and `Retry-After`.
- **Per-account ceiling:** 50 failures per hour across all IPs. Over the ceiling, password checks are rejected except from a known device.
- **Known-device cookie:** `sf_device` is an `HttpOnly`, `SameSite=Lax` cookie (30-day max age) set after a successful login. Its payload holds the user id, a random device id and issue time, signed with HMAC-SHA256 using `DEVICE_COOKIE_SECRET` (validated in env, min 32 characters, no default). The API checks the signature, age and that the user id matches the looked-up account. A device has its own limit of 5 failures per 15 minutes, counted only when the account ceiling is reached.
- **Unknown and known emails behave the same at every limit.** The email key is `sha256(lower(email))` for both. A device cookie only takes effect when it is valid and bound to the looked-up user id.
- **Atomic reservation:** one Redis Lua script checks all four counters and increments the reserved ones before the password check. A second Lua script releases the reservation on success so only failures stay counted. Parallel requests from one IP therefore cause at most 20 password checks across emails, and at most 5 per email.
- **Fail closed:** if Redis errors, throttled endpoints return `503 RATE_LIMIT_UNAVAILABLE`. Session endpoints use PostgreSQL only and keep working. Redis connects during module init; if it is down, the API still starts and throttled endpoints return 503.
- **Register and resend limits:** per IP and per email via a pair Lua script (`register`: 10/IP/hour, 3/email/hour; `resend`: 10/IP/15 min, 3/email/15 min).
- **Client IP trust:** `X-Forwarded-For` is used only when the peer is in `TRUSTED_PROXY_IPS` (default loopback). The header is read right-to-left; trusted proxies are skipped; the first untrusted valid IP wins.
- **Origin guard:** global guard on `POST`, `PUT`, `PATCH`, `DELETE` requires an exact allowed `Origin` from `ALLOWED_ORIGINS`; missing or mismatched gives `403 CSRF_ORIGIN_REJECTED`. `GET`, `HEAD`, `OPTIONS` are exempt.
- **Sessions:** token and CSRF token stored only as SHA-256 hashes; CSRF token derived from the raw session token with HMAC-SHA256 (no extra CSRF secret); 7-day idle and 30-day absolute expiry; new token at login; presented old session is deleted on login; disabled users and revoked sessions get `401`.

## Consequences

- Trade-off: during an attack, someone on a new device (no known-device cookie) can be delayed until the account ceiling window expires, even if they know the correct password. Resetting a forgotten device cookie requires waiting for the window or another recovery path (T-103 password reset).
- The known-device cookie is a bearer token for reduced throttling only; it grants no access and cannot bypass password verification. Rotating `DEVICE_COOKIE_SECRET` invalidates all known-device cookies.
- The per-account and device counters are keyed by email hash, so unknown emails use the same code paths and counters as known emails.
- Register and resend limits apply before hashing and lookup, so responses stay the same for known and unknown emails at the limit.
- Because a known device is an explicit exception, an unknown email with a copied known-device cookie is still blocked at the ceiling (the user id lookup fails).
- Session cleanup is still a scheduled purge (T-604). Redis counters expire on their own via `PEXPIRE`.
