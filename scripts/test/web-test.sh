#!/usr/bin/env bash
# End-to-end test of the web app: throwaway PostgreSQL + the real API + the real built Next.js app, driven over HTTP like a browser.
# Requires: psql, a running PostgreSQL, `npm install` at the root and `npm install --prefix apps/web`.
set -euo pipefail
export PGUSER=${PGUSER:-$(id -un)}
export PGDATABASE=${TEST_DB:-arena_web_test}; ADMIN=${PGADMINDB:-postgres}
API_PORT=${API_PORT:-3191}; WEB_PORT=${WEB_PORT:-3192}; DEAD_PORT=${DEAD_PORT:-3193}
PGDATABASE=$ADMIN dropdb --if-exists "$PGDATABASE" 2>/dev/null || true; PGDATABASE=$ADMIN createdb "$PGDATABASE"
node scripts/migration/gen-rbac-seed.ts >/dev/null; node scripts/migration/gen-match-seed.ts >/dev/null
node scripts/migration/gen-games-seed.ts >/dev/null; node scripts/migration/gen-rules-seed.ts >/dev/null
for f in 0001_identity 0002_seed_rbac 0003_matches 0004_seed_match_transitions 0005_tournaments 0006_seed_games 0007_double_elimination 0008_rules_repository 0009_seed_rules 0010_orgs_email 0011_mfa 0012_mail_idempotency 0013_stage1_completion 0014_tournament_management; do
  psql -v ON_ERROR_STOP=1 -q -X -f scripts/migration/$f.sql
done
rm -rf dist-api && npx tsc -p tsconfig.api.json
(cd apps/web && rm -rf .next && npx next build >/tmp/web-build.log 2>&1) || { tail -30 /tmp/web-build.log; exit 1; }
PIDS=""
cleanup() { for p in $PIDS; do kill "$p" 2>/dev/null || true; done; PGDATABASE=$ADMIN dropdb --if-exists "$PGDATABASE" 2>/dev/null || true; }
trap cleanup EXIT
MFA_KEY=$(node -e "console.log(Buffer.alloc(32, 11).toString('base64'))")
PORT=$API_PORT ARENA_TRUST_PROXY=1 ARENA_MFA_KEY=$MFA_KEY ARENA_REGISTER_MAX_PER_IP=1000 ARENA_LOGIN_IP_MAX_FAILURES=1000 ARENA_RESEND_MAX_PER_HOUR=1000 \
  node dist-api/backend/api/src/main.js >/tmp/web-test-api.log 2>&1 & PIDS="$PIDS $!"
(cd apps/web && ARENA_API_URL=http://127.0.0.1:$API_PORT ARENA_COOKIE_SECURE=0 npx next start -p "$WEB_PORT" >/tmp/web-test-web.log 2>&1) & PIDS="$PIDS $!"
# A second copy of the web app whose API address refuses connections, to prove it fails safely when the API is down.
(cd apps/web && ARENA_API_URL=http://127.0.0.1:1 ARENA_COOKIE_SECURE=0 npx next start -p "$DEAD_PORT" >/tmp/web-test-dead.log 2>&1) & PIDS="$PIDS $!"
for i in $(seq 1 60); do
  curl -s -o /dev/null "http://127.0.0.1:$API_PORT/api/v1/organisations/00000000-0000-0000-0000-000000000000" && curl -s -o /dev/null "http://127.0.0.1:$WEB_PORT/login" && curl -s -o /dev/null "http://127.0.0.1:$DEAD_PORT/login" && break
  sleep 1
  [ "$i" = 60 ] && { echo "servers did not start"; tail -20 /tmp/web-test-api.log /tmp/web-test-web.log; exit 1; }
done
WEB_URL=http://127.0.0.1:$WEB_PORT DEAD_WEB_URL=http://127.0.0.1:$DEAD_PORT API_URL=http://127.0.0.1:$API_PORT node --test apps/web/test/*.test.ts
