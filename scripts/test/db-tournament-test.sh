#!/usr/bin/env bash
# Applies the tournament schema and Stage 27 migration to a throwaway DB and runs the DB-backed tournament tests. Requires psql + a running server + `npm install`.
set -euo pipefail
export PGUSER=${PGUSER:-$(id -un)}
export PGDATABASE=${TEST_DB:-arena_tournament_test}
ADMIN_DB=${PGADMINDB:-postgres}
PGDATABASE=$ADMIN_DB dropdb --if-exists "$PGDATABASE" 2>/dev/null || true
PGDATABASE=$ADMIN_DB createdb "$PGDATABASE"
node scripts/migration/gen-rbac-seed.ts >/dev/null; node scripts/migration/gen-match-seed.ts >/dev/null; node scripts/migration/gen-games-seed.ts >/dev/null
for f in 0001_identity 0002_seed_rbac 0003_matches 0004_seed_match_transitions 0005_tournaments 0006_seed_games 0007_double_elimination 0014_tournament_management; do
  psql -v ON_ERROR_STOP=1 -q -X -f scripts/migration/$f.sql
done
ARENA_DB_TEST=1 node --test backend/tournaments/test/*.test.ts
PGDATABASE=$ADMIN_DB dropdb "$PGDATABASE"
