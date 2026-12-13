# Stage 0 research report: Football, Chess, Dream League Soccer

Date: 2026-12-13. Author: Claude (AI). **Review status: not independently reviewed.** Every record below is author-checked only.
Classifications follow blueprint section 41. Source ids refer to `knowledge/authoritative-sources/registry.csv`.

## Football (IFAB) — VERIFIED WITH LIMITATIONS
- The Laws of the Game 2026/27 take effect on **1 July 2026**; competitions that began earlier could adopt them early or wait until their next competition (SRC-022, SRC-023). VERIFIED.
- Extra changes to Laws 3 and 7 were approved at a special IFAB meeting on 28 April 2026 and are **not in the printed booklet** (SRC-024). VERIFIED. The rules library must follow the circulars, not the booklet alone.
- A third circular (27 July 2026) clarifies the 2026/27 Laws and reports trials on goalkeeper injury delays and the VAR protocol (SRC-025). Only its opening was read.
- National FAs may modify some organisational Laws (SRC-026). The list was not retrieved, so organiser-level editing of football rules cannot be built yet.
- **Not done:** no actual rule text (substitutions, time-limited substitutions, countdowns, tie-break procedures) has been ingested. No football rule may be shown as official yet.

## Chess (FIDE) — VERIFIED WITH LIMITATIONS
- The FIDE Swiss Rules (C.04.1 basic rules, C.04.3 Dutch system) were updated and **apply from 1 February 2026**, replacing the 1 July 2025 edition (SRC-027, SRC-030). VERIFIED.
- Basic principles seen: no repeat pairings; no player gets the same colour three times in a row, with system-specific exceptions (SRC-028). Excerpts only.
- A FIDE-rated Swiss event should use a published FIDE Swiss system, and the arbiter states which one was used when reporting. Different arbiters or approved programs must reach **identical pairings** (SRC-029). VERIFIED.
- **Consequence for the build:** Swiss must implement C.04.3 exactly and be checked against independent FIDE-derived reference tournaments. The 2019 Arbiters' Manual examples that surfaced are for an older edition and must not be used as references.
- RESOLVED (2026-12-13, second pass): the numbering difference was just older editions. From 1 Feb 2026 the handbook lists C.04.5 Double-Swiss, C.04.6 Swiss Team and C.04.7 Accelerated Systems (SRC-035).
- The handbook index (stored copy retrieved 2026-12-12) lists the latest Laws of Chess as taking effect 1 January 2023, the Rating Regulations as effective 1 March 2024 and the Play-Off and Tie-Break Regulations as effective 1 March 2026 (SRC-035). Index only: **contents not read**, so rating-report and registration requirements are still UNVERIFIED and older requirements are not recorded as current.
- PROPOSED: FIDE-rated events are registered and reported through the organising national federation, so the platform should offer an arbiter export, not direct submission to FIDE.

## Dream League Soccer — CONFLICTING / UNVERIFIED
- No first-party First Touch Games page could be retrieved.
- Third-party sites disagree: one says DLS 27 was not out as of 10 November 2026; others say it launched in early December 2026, with different build numbers (27.010 vs 27.020) (SRC-032 to SRC-034). All are unofficial.
- The App Store listing snapshot seen is titled "Dream League Soccer 2026" (snapshot date unknown) and says the game needs an internet connection (SRC-031).
- No official tournament ruleset, result API or account-verification integration was found. This is absence of evidence from a limited search, not proof.
- **Consequence for the build:** keep the DLS version a free-text configurable field, keep result reporting manual with evidence, and label disconnection and match-settings rules as organiser-specific.

## Not researched
The other 21 games, the 14 reference tournament platforms, payment providers, Ugandan data-protection requirements and prize-payout law all remain open (see `open-questions.md`).

## Second pass (same day): FIDE Dutch system and an independent reference engine
- I read the **full text of C.04.3** (articles 0 to 5). It gives the ordering, the absolute criteria C1 to C4, the PAB criterion C5, the quality criteria C6 to C21 in priority order, the bracket and candidate procedure, and the colour allocation rules. Summaries are recorded as VERIFIED WITH LIMITATIONS because the separate Terms and Definitions document and the full C.04.1/C.04.2 texts were not read.
- **Independent oracle:** bbpPairings (open source, pinned to commit 8f9e3c5) says it implements the same Dutch rules (2025 text, effective 2026). I built it and used it to generate **57 reference tournaments** (4 to 40 players, odd and even, byes, forfeits) in `tests/reference/swiss`. Every round was paired by that engine, not by my code. Regenerate with `scripts/reference/build-bbp.sh` then `scripts/reference/gen-swiss-corpus.sh`.
- The corpus passes my coherence checks (scores add up, pairings mirrored, opposite colours, no repeated played games, at most one PAB per player). Writing those checks exposed two cases I had wrongly treated as errors: a forfeited game does not count as a meeting, and a double forfeit exists. The first is logged as ASSUMED (inferred from the engine's behaviour) until confirmed in FIDE text.
- **Limits:** FIDE endorsement of this exact engine version was not verified, and a second independent engine would strengthen the claim. The Swiss pairing module itself is **not built yet**; these are the targets it must hit.
