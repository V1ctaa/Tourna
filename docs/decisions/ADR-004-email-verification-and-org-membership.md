# ADR-004 Email verification and organisation membership (Stage 1)
Status: ACCEPTED (author decision, awaiting owner review).

- **Email verification:** single-use 256-bit tokens, stored hashed, 24 h expiry, tied to the exact address (a changed address invalidates them), superseded by a newer resend, resend rate-limited to 3 per hour. Creating an organisation requires a verified email.
- **Outbox, not delivery:** messages are written to `email_outbox`. **No provider is connected, so nothing is actually emailed yet.** Until a worker sends a row and purges its payload, the payload holds the raw token (it has to appear in the email), so database access is a trust boundary. A provider choice (and Ugandan deliverability) is an OPEN decision.
- **Membership-bound roles:** organisation roles can exist only for active members (database trigger); leaving an organisation revokes them (database trigger); an organisation always keeps at least one organiser (service rule). This makes the isolation rule (blueprint 32, rule 6) hold even if an API bug slips through.
- **Privacy:** the member list is visible only to managers and platform administrators; public organisation pages show a member count only.
- **Pagination:** keyset on user id (stable while members join and leave); limit 1-100.
