# Development status report

## Stage 0 — Research and foundation: IN PROGRESS
Scaffold, governance, 24-game catalogue, source registry: implemented.
**Research round 1 done (2026-12-13), author-checked only, not independently reviewed:**
| Game | Result |
|---|---|
| Football (IFAB) | Laws of the Game 2026/27 effective 1 Jul 2026 (+ later circulars not in the booklet): VERIFIED WITH LIMITATIONS. No rule text ingested yet. |
| Chess (FIDE) | Swiss Rules (C.04.1/C.04.3) applied from 1 Feb 2026: VERIFIED WITH LIMITATIONS. Current Laws of Chess and Rating Regulations editions NOT established. |
| Dream League Soccer | DLS 27 release status CONFLICTING (third-party sources only); no official API/tournament rules found: stays manual + evidence. |
Machine-checked: `npm run check` rejects any VERIFIED claim without a verified source, any VERIFIED ruleset without an independent non-author reviewer, bad classifications and missing §10.3 fields (8 negative tests prove it).
**Second pass:** read the full FIDE C.04.3 Dutch text; resolved the handbook numbering conflict; recorded which editions the handbook index lists as current (Laws of Chess 1 Jan 2023, Rating Regulations 1 Mar 2024, Play-Off/Tie-Break 1 Mar 2026; contents not read).
**Swiss reference data:** 57 tournaments paired by an independent engine (bbpPairings, pinned commit) in `tests/reference/swiss`, with a TRF parser and coherence checks. The Swiss pairing module is **not built yet**; this is its verification target. One assumption logged: forfeited games do not count as meetings (inferred from the engine).
Still open: 21 other games, 14 platform comparisons, payments, Ugandan data-protection, prize law. Approved technical specification: **not started** (exit gate open).

## Stage 1 — Identity and core application: IN PROGRESS (slice 1 done)
RBAC matrix + `can()`, scrypt password hashing, identity/org/audit migrations (verified on PostgreSQL 16): implemented and tested.
Not built: HTTP API, login/session endpoints, MFA, email verification, rate limiting, UI.

## Stage 3 — Tournament engine: STARTED (out of roadmap order; blueprint says engine matters most)
| Item | State |
|---|---|
| Single elimination (seeding, auto byes, progression map) | implemented, tested N=2..64 |
| Round robin (circle method, odd N), double round robin | implemented, tested N=2..40 |
| League standings, configurable points and ordered tie-breakers (incl. head-to-head among tied teams) | implemented, tested against a hand-derived table |
| Only verified results count; unresolved ties flagged | implemented, tested |
| Double elimination, Swiss, groups, group+knockout, best-of, ladder, battle royale, time trial | **not built** |
| Scheduling (venues, rest, officials), registration, match state machine | **not built** |

Status vocabulary: everything above is *tested* by its author, not *verified* (§36.4 needs an independent reviewer). Swiss pairing in particular must be checked against FIDE-derived examples before it counts.

## Stage 4 — Match management: STARTED (match lifecycle only)
| Item | State |
|---|---|
| 15-state lifecycle with explicit transition table (PROPOSED, pending per-game ruleset review) | implemented, every disallowed state pair tested |
| Permission-gated transitions (uses RBAC `can()`), organisation isolation | implemented, tested |
| Four-eyes rule: submitter cannot verify own result; corrector cannot verify own correction | implemented, tested |
| Mandatory reasons; walkover/forfeit beneficiary; configurable walkover score | implemented, tested |
| Disputes (participant-only), review, result revisions preserving previous value, replay | implemented, tested |
| Bridge to standings: only RESULT_VERIFIED counts | implemented, integration-tested |
| **Persistence (migrations 0003/0004):** matches, match_log, match_revisions, match_evidence, match_disputes, match_transitions | implemented; 50 invariant checks pass on PostgreSQL 16 |
| DB enforces the lifecycle itself: illegal transitions, result locked outside review, revision-in-same-transaction rule, four-eyes, mandatory reasons, auto-logging, append-only log/revisions/evidence, no deletes | implemented; negative tests assert the *intended* error |
| Transition table generated from the TypeScript source into SQL (CI fails if they drift) | implemented |
| Live event stream, offline queue/sync, evidence file upload endpoints, game-specific scoring engines, DLS mutual-submission policy | **not built** |

Bug found by tests during development: CANCELLED transitions were wrongly refused by the permission check; fixed and covered.
Total automated tests in repo (this package set): 45 passing.

## Stage 3 persistence — tournaments (migrations 0005/0006)
| Item | State |
|---|---|
| `games` table seeded from the 24-game catalogue (generated; rules_status UNVERIFIED) | implemented |
| `tournaments` (game id + version + ruleset ref, never hard-coded), lifecycle table, locked format after publish | implemented, DB-tested |
| `tournament_participants` separate from users (rule 2), capacity, unique seeds, registration window, never deleted | implemented, DB-tested |
| Fixture generation persisted atomically (locks tournament, needs closed registration + full seeding + minimum entrants, rolls back on failure) | implemented, DB-tested |
| Bracket progression only after `RESULT_VERIFIED`; knockout draws refused; winner re-routed on corrected result while next match is SCHEDULED, refused once it has progressed; progression audited | implemented, DB-tested |
| Tournament auto-completes when all matches are verified/cancelled | implemented, DB-tested |
| Single elimination, round robin, double round robin persisted | implemented |
| **Double elimination** generator (any N>=3, byes pruned, losers bracket, grand final, optional bracket reset): 186 random simulated brackets + exhaustive N=3..64 structure checks (2N-2 matches; every non-champion loses exactly twice) | implemented, tested |
| Double elimination persistence (migration 0007): loser routing, grand final, dormant/filled/cleared reset, corrections re-route winner AND loser until the next match starts | implemented, DB-tested (7 tests) |
| Best-of-N series evaluation (pure: clinch, odd N only, rejects games after the decision) | implemented, tested; **not yet persisted** or wired to matches |
| **Group stage** (snake seeding, sizes differ by at most 1, per-group round robin, globally numbered rounds), qualification from standings, **cut-line ties reported not broken**, **group-to-knockout cross-seeding** (no same-group first-round match for 2..8 groups x 1-2 qualifiers; impossible cases reported) | implemented, tested (pure logic) |
| Group / group-knockout **persistence** (multi-stage tournaments table, stage transitions) | **not built** |
| Best-third-place qualification, Swiss, ladder, battle royale, time trial | **not built** |
| Participant withdrawal/disqualification effects on fixtures, scheduling (venues, rest, officials), HTTP API | **not built** |

Suite now: 58 unit tests + 8 knowledge-validator tests, 12 + 50 DB invariant checks, 14 tournament DB tests, all passing locally; GitHub CI not yet run.

## Next executable tasks
1. Build the Swiss (Dutch) pairing module from C.04.3 and make it reproduce the 57 reference tournaments round by round; read the Terms and Definitions and C.04.1/C.04.2 first; add a second oracle (JaVaFo) if obtainable.
2. Ingest IFAB Law text for football.
3. Persist multi-stage tournaments (groups -> knockout) and best-of series.
3. Double elimination + best-of series; Swiss (needs FIDE-derived reference examples).
3. Stage 1 slice 2: NestJS API for register/login/logout/me.
