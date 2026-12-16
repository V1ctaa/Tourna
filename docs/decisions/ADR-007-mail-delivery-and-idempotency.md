# ADR-007 Mail delivery and idempotency keys (Stage 1)
Status: ACCEPTED (author decision, awaiting owner review).

**Mail delivery**
- A separate worker (`npm run mail:worker`) sends queued emails over **SMTP**, so any provider that offers SMTP works (Brevo, Mailgun, SendGrid, Amazon SES, Zoho, your own server). The provider is the owner's choice and is still OPEN; nothing in the code depends on one.
- Settings (environment): `ARENA_SMTP_HOST`, `ARENA_SMTP_PORT` (587), `ARENA_SMTP_USER`, `ARENA_SMTP_PASS`, `ARENA_SMTP_SECURE` (1 for port 465), `ARENA_MAIL_FROM`, `ARENA_PUBLIC_URL` (the address used in links), `ARENA_MAIL_POLL_SEC`.
- Delivery is **at-least-once**: if the worker dies after sending but before saving, that email is sent again. Failures are retried with doubling delays (60 s, 120 s, ...) up to 5 attempts, then marked failed. Two workers can run together without double-sending (row locking).
- The raw verification token is erased from the database as soon as the email is sent or given up on.
- Recipient addresses containing whitespace or control characters are refused (blocks header injection).
- **Not built / owner action:** choosing a provider; sender-domain setup (SPF, DKIM, DMARC) so mail is not marked as spam, which matters for deliverability in Uganda and elsewhere; bounce and complaint handling; unsubscribe/preferences (only transactional verification mail exists); other templates (password reset does not exist yet).

**Idempotency keys**
- Optional `Idempotency-Key` header (8-64 letters, digits, dashes, underscores) on: create organisation, add member, grant role. Same key + same request: the first response is replayed (header `Idempotent-Replayed: true`). Same key + different request: 422. A duplicate arriving while the first is still running: 409. Keys are per user and expire after 24 hours. Server errors and rate-limit responses are not stored, so a retry can truly retry.
- Not applied to sign-in or registration (their responses contain session tokens, which must not be stored for replay).
