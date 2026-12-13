# ADR-003 API runtime (Stage 1)
Status: ACCEPTED (author decision, awaiting owner review). Supersedes the open items in ADR-002 for the API only.

- **Framework:** NestJS 10 on Express, as the blueprint recommends (section 28), compiled with `tsc` to `dist-api/` (ES modules). Pure modules (validation, rate limiter, RBAC, password hashing) avoid decorators and also run directly under Node's type stripping, so most tests need no build.
- **Sessions:** opaque random 256-bit bearer tokens; only the SHA-256 hash is stored; revocation and expiry are checked in the database on every request (no stateless tokens that cannot be revoked).
- **Passwords:** scrypt (N=2^17), asynchronous so a login flood cannot block the event loop. Unknown emails are verified against a dummy hash to avoid revealing which accounts exist.
- **Rate limiting:** in-memory sliding window. Correct for one process only; **must move to Redis before running more than one instance**.
- **Audit:** every registration, login (success, failure, block, refusal), logout, profile change and role grant/revoke is written to the hash-chained audit table. Email and IP are stored only as hashes.
- **Minors (PROPOSED policy):** a date of birth under 18 sets `guardian_consent = pending`; such accounts may hold only `player` and `spectator`. The real consent workflow and Uganda/other jurisdiction requirements are an OPEN review item.
- **Not yet built:** MFA, email verification, idempotency keys, organisation endpoints, pagination (no list endpoints yet).
