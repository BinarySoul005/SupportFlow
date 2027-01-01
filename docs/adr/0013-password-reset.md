# ADR-0013: Password reset

Status: Accepted

## Context

T-103 adds `POST /api/v1/auth/password/forgot` and `POST /api/v1/auth/password/reset` (PLAN section E). A reset must not reveal whether an email exists, must not be usable more than once, must end every existing session, and must not leave a way in for someone who knew the old password. The repository already has `auth_tokens` with purpose `password_reset` in its check constraint, so no schema change is needed.

Open questions were: what happens for unverified and disabled accounts, how old known-device cookies are invalidated, how a login that overlaps a reset is handled, and what a successful reset clears.

## Options considered

- Reset for every account with an email: simpler, but a reset would become an alternate email verification path and could undo an admin disable.
- Separate device table or counter column on `users`: explicit revocation, but adds a migration for something a password change already implies.
- Check the password hash and insert the session in two statements: a reset could commit between them and leave a session created with the old password.
- Claim the token first, then lock the user: two different valid tokens for one user can deadlock when both void the other token.

## Choice

- **Forgot:** one shared path for unknown, unverified, disabled and valid emails. It returns `202` with an empty body. It applies Redis limits first (10 per IP and 3 per email per 15 minutes, counted atomically, fail closed with `503`). It generates and hashes a token for every request, then inserts a token and sends mail only for a verified, active account. Mail is started and not awaited. Wall-clock equality is not asserted in tests; the tests check the same response, no token or mail for the three non-valid cases, and a `202` while mail is still pending.
- **Unverified accounts:** no reset mail or token. They must verify first with resend-verification. Reset is not an email verification path.
- **Disabled accounts:** no reset mail or token, and a token issued before a disable is rejected with `410`. Reset must not undo an admin lock.
- **Token:** 32 random bytes stored only as `sha256(token)` in `auth_tokens` with purpose `password_reset`; TTL from `PASSWORD_RESET_TTL_HOURS` (default 1).
- **Reset rate limit:** 10 per IP per 15 minutes with a single-key Lua script, fail closed with `503`.
- **Password rules:** non-empty string in the contract, 12-character minimum and the common-password blocklist in the service, both on register and reset, giving `422 WEAK_PASSWORD`. Weak passwords are rejected before the token is consumed. Login does not apply the length rule, so existing shorter passwords still log in.
- **Reset transaction:** compute the new password hash first, then in one transaction: look up the user id from the token hash, lock the user row with `SELECT ... FOR UPDATE`, claim the token with one conditional `UPDATE` (`used_at IS NULL` and not expired), update the password, delete all sessions of the user, and mark all other unused reset tokens of the user as used. Any failure rolls back and returns `410 TOKEN_INVALID` for bad, used, expired, disabled or unverified cases. Locking the user row first serialises two different valid tokens for one user and avoids a deadlock or `500`.
- **Device cookies:** the signed `sf_device` payload includes a password version, `HMAC-SHA256(DEVICE_COOKIE_SECRET, "supportflow-device-v1:" + password_hash)`. Login accepts a device cookie only when the user id and password version match the looked-up user, so changing the password invalidates every older device cookie. The reset response also clears `sf_session` and `sf_device`.
- **Login overlapping a reset:** session creation is a transaction that locks the user row with `SELECT ... FOR SHARE` and checks the password hash used for verification, then deletes the presented old session and inserts the new session. If reset updates the password first, login sees the new hash and returns `401`; if login gets the row first, reset waits and then deletes the new session. The login rate-limit reservation is released only after the session exists.
- **Clearing login failures:** after a successful reset and commit, the account ceiling key and all `(email, IP)` pair counters for that email hash are deleted. Per-IP keys are not touched. Device counters become unreachable because all old device cookies fail the password version check and new devices start fresh.
- **Origin and logs:** the global `OriginGuard` covers both `POST` routes. No password, raw token or token hash is logged, including the mail failure path.
- **No migration:** `auth_tokens` already allows `password_reset`, has the needed indexes and grants; `users` and `sessions` have the needed columns and grants.

## Consequences

- Old `sf_device` cookies issued before this change are invalid. Pre-release this only means a user may be treated as a new device.
- During a long Redis outage, throttled auth routes return `503`; reset fails closed like login.
- Clearing pair counters after a reset slightly relaxes the per-email-per-IP limit for the reset account only; the per-IP limit still protects the IP.
- Expired and used reset tokens accumulate until the scheduled purge planned in T-604.
