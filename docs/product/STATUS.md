# Development status report

**The single source of truth for stage position is `docs/product/ROADMAP.json`** (`npm run roadmap` prints it; CI validates it). This file only adds narrative.

## Current stage: 0 (lowest incomplete). Working on: Stage 1 (web app built; waiting for your review, then the remaining Stage 1 items)

Out-of-order work already done (Stages 2, 3, 4) is recorded as **waivers awaiting the owner's approval** in ROADMAP.json. Approve them by filling in `approvedBy` and `approvedOn`, or tell me to stop and I will.

## This package: Stage 1 slice 6 (profile, member management, local review tooling)
- **How to review the web app yourself: `docs/REVIEW-WEB.md`** (run it locally in about 10 minutes, with a checklist).
- New commands: `npm run dev:setup` (tables + demo accounts, no psql needed), `npm run dev` (API + web together; Ctrl+C stops both cleanly), `npm run dev:mail` (shows verification links because no email provider is connected), `npm run dev:reset`.
- New pages: profile editing; organisation members (add by username, give and remove roles, remove members, paging). The "Manage members" link shows only to organisers.
- API: members can now be added by username (managers only).
- Tests: 24 web end-to-end tests, 40 API tests, 10 dev-tooling checks, plus all earlier suites. Author-tested, not independently verified.
- **Not verified:** how it looks (no browser in the build environment).

## Next, in order
1. You review the web app in a real browser using docs/REVIEW-WEB.md and send me what you find.
2. Remaining Stage 1 items: mail delivery provider, idempotency keys, Redis rate limiting, consent workflow, MFA policy for admins, administrator screens. Then independent review of Stage 1.
3. Return to Stage 2 content (football and chess profiles), then Stage 0 research gaps.
4. Only then resume Stage 3/4 gaps (Swiss etc.), as agreed in the roadmap.
