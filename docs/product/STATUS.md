# Development status report

**The single source of truth for stage position is `docs/product/ROADMAP.json`** (`npm run roadmap` prints it; CI validates it). This file only adds narrative.

## Current stage: 0 (lowest incomplete). Working on: Stage 1, slice 2 (HTTP API)

Out-of-order work already done (Stages 2, 3, 4) is recorded as **waivers awaiting the owner's approval** in ROADMAP.json. Approve them by filling in `approvedBy` and `approvedOn`, or tell me to stop and I will.

## This package: Stage 1 slice 3
- **Email verification** (outbox only: no mail provider yet, so no real email is sent) and **organisations**: create, public page, members add/remove/list (paginated), admin verification, my organisations.
- Rules enforced by the database as well as the API: organisation roles need active membership; leaving revokes them.
- Behaviour change to note: granting an organisation role now needs the user to be a member first (`not_a_member`).
- Tests: 12 pure + 27 HTTP integration tests (real database); author-tested, not independently verified.
- **Stage 1 is still not complete**: MFA, navigation/UI, mail delivery provider, idempotency keys, Redis rate limiting, real consent workflow, independent review.

## Next, in order
1. Finish Stage 1 scope: MFA (TOTP, checked against RFC 6238 test vectors), then the navigation/UI shell; then request independent review.
2. Return to Stage 2 content (football and chess profiles), then Stage 0 research gaps.
3. Only then resume Stage 3/4 gaps (Swiss etc.), as agreed in the roadmap.
