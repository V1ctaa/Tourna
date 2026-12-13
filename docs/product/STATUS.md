# Development status report

**The single source of truth for stage position is `docs/product/ROADMAP.json`** (`npm run roadmap` prints it; CI validates it). This file only adds narrative.

## Current stage: 0 (lowest incomplete). Working on: Stage 1, slice 2 (HTTP API)

Out-of-order work already done (Stages 2, 3, 4) is recorded as **waivers awaiting the owner's approval** in ROADMAP.json. Approve them by filling in `approvedBy` and `approvedOn`, or tell me to stop and I will.

## This package: Stage 1 slice 2
- NestJS API: register, login, logout, me, profile update, public profile with visibility rules, role grant/revoke.
- Security: strict validation, scrypt async, hashed sessions, login throttling, no enumeration, org isolation, escalation checks, minors limited, audit trail with no raw email/IP.
- First administrator: `ARENA_ADMIN_EMAIL=... ARENA_ADMIN_USERNAME=... ARENA_ADMIN_PASSWORD=... npm run admin:create`
- Run locally: start PostgreSQL, apply migrations 0001-0009, `npm run start:api`.
- Tests: 10 pure + 15 HTTP integration tests (real database); everything is "tested" by its author, not "verified".
- **Stage 1 is not complete**: MFA, email verification, organisation endpoints, navigation/UI, Redis rate limiting still to build, and independent review is required.

## Next, in order
1. Finish Stage 1 scope (organisation endpoints, email verification, MFA), then request independent review.
2. Return to Stage 2 content (football and chess profiles), then Stage 0 research gaps.
3. Only then resume Stage 3/4 gaps (Swiss etc.), as agreed in the roadmap.
