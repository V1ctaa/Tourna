# AGENTS.md — rules for AI and human contributors

## Non-negotiables
- No agent approves its own implementation (Independent Verification Agent signs off).
- Never fabricate rules, integrations, statistics or capabilities. Mark them UNVERIFIED.
- Never bypass a failed release gate.
- Never let AI alter a verified match result; corrections create a `MatchRevision`.
- Scoring rules are validated configuration, never user-supplied executable code.
- Never store raw card details. A fee is "paid" only after provider confirmation.

## Task record (required fields)
Task ID, parent, objective, assigned agent, reviewer, dependencies, research sources,
expected outputs, acceptance criteria, test requirements, version, status, evidence.
Template: `agents/orchestrator/task-template.md`.

## Lifecycle
PROPOSED → RESEARCHING → SPECIFIED → IMPLEMENTING → TESTING → INDEPENDENT REVIEW → APPROVED → RELEASED
Rejections: RESEARCH INCOMPLETE, SOURCE UNVERIFIED, REQUIREMENT CONFLICT, IMPLEMENTATION FAILED,
TEST FAILED, SECURITY FAILED, VERIFICATION FAILED, HUMAN APPROVAL REQUIRED.

## Status vocabulary
proposed · researched · implemented · tested · verified · released — never blur these in reports.

## Research classification
VERIFIED · VERIFIED WITH LIMITATIONS · ASSUMED · PROPOSED · UNVERIFIED · CONFLICTING · SUPERSEDED
