# Development status report

**The single source of truth for stage position is `docs/product/ROADMAP.json`** (`npm run roadmap` prints it; CI validates it). This file only adds narrative.

## Current stage: 0 (lowest incomplete). Working on: Stage 1 (web app built; waiting for your review, then the remaining Stage 1 items)

Out-of-order work already done (Stages 2, 3, 4) is recorded as **waivers awaiting the owner's approval** in ROADMAP.json. Approve them by filling in `approvedBy` and `approvedOn`, or tell me to stop and I will.

## This package: Stage 1 slice 7 (email delivery and idempotency keys)
- **Email delivery:** `npm run mail:worker` sends the queued emails over any SMTP provider (settings in ADR-007). Retries with growing delays, gives up after 5 attempts, erases the token once sent, safe with several workers. Tested against a real SMTP server, including the full loop register -> email -> token -> verified.
- **Idempotency keys** (`Idempotency-Key` header) on create organisation, add member, grant role: a retried request cannot create duplicates.
- Tests: API suite now 54 (7 idempotency + 7 mail new), plus all earlier suites. Author-tested, not independently verified.
- **You must choose an email provider** (and set up its sender-domain records) before real emails go out. Until then `npm run dev:mail` shows the links.

## Next, in order
1. You review the web app in a real browser using docs/REVIEW-WEB.md and send me what you find.
2. Remaining Stage 1 items: Redis rate limiting, consent workflow (needs your policy decision), MFA policy for admins (your decision), administrator screens, mail provider choice (yours). Then independent review of Stage 1.
3. Return to Stage 2 content (football and chess profiles), then Stage 0 research gaps.
4. Only then resume Stage 3/4 gaps (Swiss etc.), as agreed in the roadmap.
