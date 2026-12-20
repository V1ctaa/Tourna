# Development status report

**The single source of truth for stage position is `docs/product/ROADMAP.json`** (`npm run roadmap` prints it; CI validates it). This file only adds narrative.

## Stage 27 — Tournament management (in progress)
- Added the first tournament management API: create draft, public list/detail, organiser lifecycle transitions and individual self-registration/withdrawal.
- Added migration `0014_tournament_management.sql` for category, country, venue, delivery mode, season, registration window and update metadata.
- Added initial web discovery, creation and detail pages, plus organiser publish/open/close/start/cancel controls. Tournament navigation is now enabled.
- Security: organisation-scoped tournament permissions, active-account and guardian-consent checks for registration, audit events, visibility checks and strict DTO validation.
- Not complete: independent review, DB migration/integration tests, TypeScript compilation, browser/e2e review, fixture generation, team registration, scheduling, payments, game-specific settings and live scoring. `npm run check` passed; 34 targeted unit/validator tests passed; shell syntax checks passed. Dependency installation timed out, so the API TypeScript build, DB suites and Next.js typecheck/build are NOT claimed as passing.
- Task record: `agents/orchestrator/tasks/T-0027-tournament-management.md`.

## Current position
Stage 0 remains the lowest incomplete stage. Stage 1 is built and awaiting owner review; Stage 2 is in progress with 45/576 profile sections researched. Stage 3 and Stage 4 have partial engine work under the owner-approved waivers recorded in `ROADMAP.json`. Stage 27 is an incremental Stage 3 implementation and is not complete or independently verified.

## Stage 26 (on top of stage 25)
- Football and chess profiles now include additional introduction and tournament-regulations content; both are at 19/24 sections. The overall profile count is 45/576. Professional standards, beginner training, advanced strategies and FAQ remain intentionally unfilled pending sourced material.
- Author-checked with limitations; no independent reviewer.

## Stage 25 (on top of stage 24)
- Read Laws 13, 15, 16, 17 in full (SRC-042 to SRC-045). Every restart and sanction Law (10, 12-17) is now author-read in full; the football profile has the free kick, throw-in, goal kick and corner kick rules.
- Still not read for football: Laws 1-9 and 11 in full, the notes-and-modifications protocols (time-limited substitution, off-field treatment, countdown), Circular 34 body.
- 40/576 sections overall at the end of Stage 25; author-read, not independently reviewed.

## Stage 24 (on top of stage 23)
- **Correction of my stage 22 text:** I wrote that when goalkeeper and kicker offend together at a penalty, the kicker is cautioned and the defenders get an indirect free kick. That came from deleted wording in IFAB's changes document (the text extraction hides strike-through). The final Law 14 and Law 10 say the kick is retaken unless a more serious offence occurs, and no automatic caution. Fixed in the profile and ruleset; lesson recorded in the SRC-038 note.
- Read Laws 10 and 14 in full (SRC-040, SRC-041): full shoot-out procedure and penalty-kick procedure and sanctions now in the football profile. Still not read: Laws 13, 15, 16, 17 main text.
- 40/576 sections overall; all author-read, not independently reviewed.

## Stage 23 (on top of stage 22)
- **Football Law 12** read in full (SRC-039, The FA's copy of the IFAB text). The fouls-and-penalties and disqualification sections now list the real direct/indirect free kick offences, handball, the eight-second goalkeeper rule, cautions, sending-off offences, DOGSO and team-official sanctions, plus the 28 Apr 2026 optional offences.
- Still not read: main text of Laws 13-17, Circular 34 body. Football 17/24 sections; overall 40/576. Everything is author-read, not independently reviewed.
- Next, in order: independent review of Stage 2 content (needs a person other than me); I can keep filling sections meanwhile.

## Stage 22 (on top of stage 21)
- **Football:** read IFAB's 'Law changes 2026/27' (updated July 2026, SRC-038) in full. Football profile sections now include the 10-second substitution rule, eight substitutes in senior friendlies, the 5-second throw-in/goal-kick countdown, the penalty double-touch rule, the fewer-than-seven-players forfeit and the two optional sending-off offences added 28 Apr 2026. Football ruleset claims updated.
- **Correction:** the registry described Circular 33 as 'Laws 3 and 7 (covering mouths)'. Wrong: mouth-covering is Law 12; the Laws 3 and 7 change is the fewer-than-seven forfeit. Fixed.
- Still not read: the main text of Laws 13-17 (free kicks, penalty kick, throw-in, goal kick, corner kick), the sending-off list in Law 12.5, Circular 34's body. Profiles stay 40/576.
- Next, in order: independent review of Stage 2 content (needs a person other than the author), then fill the remaining football/chess sections.

## Stage 21 (on top of stage 20)
- **DLS:** App Store listing (SRC-031, retrieved 2026-12-18) shows Dream League Soccer 2027, version 27.000 released 2026-12-01 (latest 27.030). This resolves the earlier conflict over whether DLS 27 shipped (iOS only; Android not checked). DLS profile now 7/24 sections; ruleset dls-27-config is VERIFIED WITH LIMITATIONS. Still no official tournament rules or result API found, so DLS stays manual-with-evidence.
- Overall profiles: 40/576 sections (6.9%).
- Next, in order: football Laws 13-17 and IFAB circular 33, then the independent review of Stage 2 content.

## Stage 20 (on top of stage 19)
- **Stage 2 content:** football 17/24 and chess 16/24 profile sections now researched (author-read from the IFAB 2026/27 booklet Laws 1-12 and the FIDE Laws of Chess applied 2023-01-01; new source SRC-037). All of them are VERIFIED WITH LIMITATIONS: no independent reviewer yet. Football: Laws 13-17 and IFAB circular 33's changes to Laws 3 and 7 are not applied. Overall 33/576 sections (5.7%).
- Rules DB test now counts registry rows instead of a hard-coded 36.
- Next, in order: DLS profile, then Laws 13-17 and circular 33 for football, then independent review.

## Previous package (stage 19 = stage 17 + 18 combined, on top of the pushed stage 16):
- Adds the missing Redis rate-limit module (`limiters.ts`) that stage 18 imported but was never delivered, with tests. Full suite re-run: 123 unit (110 pass, 13 DB-skipped), 67 API/mail, 14 tournament, 31 web, dev-tooling checks, all green.

## Previous package: Stage 1 finished (awaiting your review)
Decisions made (see ADR-009): administrators need two-factor; under-18s need a guardian's emailed approval (decline closes the account); deletion anonymises and keeps the audit trail; MFA keys can be rotated.
- **New:** guardian consent (API + pages), privacy page (download your data, delete your account), administrator screens (users: search/suspend/reactivate; organisations: verify; audit log), admin powers locked until two-factor, MFA key rotation (`npm run admin:rotate-mfa-key`), retention cleanup (`npm run maintenance:cleanup`), `docs/PRIVACY.md`.
- Demo admin (`admin@example.com`) now has two-factor; `npm run dev:setup` prints its key and recovery codes once.
- Tests: 108+ unit, 76 API/mail/Redis/limits, 31 web end-to-end, 11 tooling checks. Author-tested, not independently verified.
- **Stage 1 status: awaiting review.** Follow `docs/REVIEW-WEB.md` (new checklist items for guardian, privacy and admin) and `docs/TESTING.md`. Tell me it is good (or what is wrong) and I mark it complete.

## Next work
1. Complete the Stage 27 database/API/web verification and obtain an independent review; do not mark it verified based on author tests.
2. Owner reviews Stage 1 using `docs/REVIEW-WEB.md` and `docs/TESTING.md`, including its open legal and email-provider decisions.
3. Continue Stage 2 sourced game-profile research and independent review.
4. Continue Stage 0 research gaps and remaining Stage 3/4 engine work under the recorded waivers.
