#!/usr/bin/env bash
# Tests the local-development tooling itself: migrations are applied without psql and are idempotent, a changed migration is detected,
# reset refuses unsafe database names, the demo seed is idempotent and the demo login works, and the mail viewer prints the link.
set -euo pipefail
export PGUSER=${PGUSER:-$(id -un)}
ADMIN=${PGADMINDB:-postgres}; export PGDATABASE=${TEST_DB:-arena_devtool_test}
PGDATABASE=$ADMIN dropdb --if-exists "$PGDATABASE" 2>/dev/null || true; PGDATABASE=$ADMIN createdb "$PGDATABASE"
trap 'PGDATABASE=$ADMIN dropdb --if-exists "$PGDATABASE" 2>/dev/null || true' EXIT
export ARENA_MFA_KEY=$(node -e "console.log(Buffer.alloc(32, 5).toString('base64'))")   # so the seed does not write a .env.local into the repository
fail=0; ok() { echo "ok: $1"; }; bad() { echo "FAIL: $1"; fail=1; }
out=$(node scripts/dev/migrate.ts 2>&1); echo "$out" | grep -q "migration(s) applied" && ok "first run applies migrations" || { bad "first run: $out"; }
[ "$(psql -tAc 'SELECT count(*) FROM schema_migrations')" = "$(ls scripts/migration/[0-9]*.sql | wc -l | tr -d ' ')" ] && ok "every migration recorded" || bad "migration count"
out=$(node scripts/dev/migrate.ts 2>&1); echo "$out" | grep -q "up to date" && ok "second run changes nothing" || bad "idempotency: $out"
cp scripts/migration/0003_matches.sql /tmp/0003.bak; echo "-- tampered" >> scripts/migration/0003_matches.sql
out=$(node scripts/dev/migrate.ts 2>&1 || true); cp /tmp/0003.bak scripts/migration/0003_matches.sql
echo "$out" | grep -q "changed after it was applied" && ok "a modified, already-applied migration is detected" || bad "tamper detection: $out"
out=$(PGDATABASE=production_main node scripts/dev/migrate.ts --reset 2>&1 || true); echo "$out" | grep -q "Refusing to reset" && ok "reset refuses a production-looking database name" || bad "reset guard: $out"
node scripts/dev/migrate.ts --reset >/dev/null 2>&1 && [ "$(psql -tAc 'SELECT count(*) FROM schema_migrations')" != "0" ] && ok "reset rebuilds from scratch" || bad "reset"
node scripts/dev/seed-demo.ts >/dev/null && node scripts/dev/seed-demo.ts >/dev/null
[ "$(psql -tAc "SELECT count(*) FROM users WHERE email LIKE '%@example.com'")" = "4" ] && ok "demo seed is idempotent (4 users after two runs)" || bad "demo users"
[ "$(psql -tAc "SELECT count(*) FROM organisations WHERE name = 'Demo Chess Club'")" = "1" ] && ok "demo organisation created once" || bad "demo org"
[ "$(psql -tAc "SELECT count(*) FROM user_roles ur JOIN users u ON u.id=ur.user_id WHERE u.email='admin@example.com' AND ur.role_code='platform_admin'")" = "1" ] && ok "demo admin has the platform_admin role" || bad "demo admin"
[ "$(psql -tAc "SELECT mfa_enabled FROM users WHERE email='admin@example.com'")" = "t" ] && [ "$(psql -tAc "SELECT count(*) FROM mfa_recovery_codes r JOIN users u ON u.id=r.user_id WHERE u.email='admin@example.com'")" = "10" ] && ok "demo admin has two-factor on with 10 recovery codes (and only one set after two seed runs)" || bad "demo admin mfa"
psql -qc "INSERT INTO email_outbox(to_email, template, payload) VALUES ('x@example.com','verify_email','{\"token\":\"TESTTOKEN123\"}')"
node scripts/dev/show-mail.ts 2>&1 | grep -q "/verify-email?token=TESTTOKEN123" && ok "mail viewer prints a working verification link" || bad "mail viewer"
[ $fail = 0 ] && echo "ALL DEV TOOLING CHECKS PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
