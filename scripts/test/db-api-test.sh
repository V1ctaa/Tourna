#!/usr/bin/env bash
# Applies migrations 0001-0009 to a throwaway DB, compiles the API and runs the HTTP integration tests against it.
# Requires: psql, a running PostgreSQL, `npm install`.
set -euo pipefail
export PGUSER=${PGUSER:-$(id -un)}
export PGDATABASE=${TEST_DB:-arena_api_test}; ADMIN=${PGADMINDB:-postgres}
PGDATABASE=$ADMIN dropdb --if-exists "$PGDATABASE" 2>/dev/null || true; PGDATABASE=$ADMIN createdb "$PGDATABASE"
node scripts/migration/gen-rbac-seed.ts >/dev/null; node scripts/migration/gen-match-seed.ts >/dev/null
node scripts/migration/gen-games-seed.ts >/dev/null; node scripts/migration/gen-rules-seed.ts >/dev/null
for f in 0001_identity 0002_seed_rbac 0003_matches 0004_seed_match_transitions 0005_tournaments 0006_seed_games 0007_double_elimination 0008_rules_repository 0009_seed_rules 0010_orgs_email 0011_mfa 0012_mail_idempotency; do
  psql -v ON_ERROR_STOP=1 -q -X -f scripts/migration/$f.sql
done
rm -rf dist-api && npx tsc -p tsconfig.api.json
node --test --test-concurrency=1 dist-api/backend/api/test/*.itest.js dist-api/backend/mail/test/*.itest.js
PGDATABASE=$ADMIN dropdb "$PGDATABASE"
