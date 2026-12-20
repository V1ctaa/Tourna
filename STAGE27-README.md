# Tourna Stage 27 — Tournament Management Foundation

This is an incremental patch for the complete `Tourna-main` source archive supplied for this stage. Apply it on top of that repository, not on top of the small profile-only `Tourna-stage26.zip` patch.

## Apply

1. Extract this archive.
2. Copy the **contents** of the inner `stage27` folder over the root of your Tourna repository, preserving the folder structure and replacing files when prompted.
3. Use Node.js 22.18 or newer and install dependencies: `npm install` and `npm run web:install`.
4. Start PostgreSQL/Redis as described in the existing project documentation.
5. Run `npm run dev:setup`. The migration runner automatically applies `0014_tournament_management.sql`.
6. Run `npm run check`, `npm test`, `npm run build:api`, `npm run web:typecheck`, `npm run web:build`, and the database/web integration scripts.
7. Inspect the new pages in a browser before treating the work as verified.

## Included

- Tournament metadata migration and concurrency-safe registration-capacity trigger.
- Tournament API service/controller: create, list, detail, draft update, status transitions, individual self-registration and withdrawal.
- Organisation-scoped RBAC checks and audit events.
- Public tournament discovery, organiser draft creation and detail/management pages.
- Task record, API notes and roadmap/status updates.

## Scope not yet implemented

No fixture generation, scheduling, team registration, invitation links, payments, prizes, live scoring, evidence upload, game-specific scoring forms or production deployment. Tournament format selection stores configuration; it does not yet generate a bracket or fixtures.

## Verification truth

At packaging time, `npm run check` passed and 34 targeted unit/validator tests passed (using Node's experimental TS stripping because the environment was Node 22.16). Modified TypeScript service/controller syntax checks and shell syntax checks passed. Dependency installation timed out, and the API TypeScript build, database migration/integration tests, Next.js typecheck/build, browser review and GitHub CI were not run. This stage is **implemented incrementally, not independently verified or release-approved**.
