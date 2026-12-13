#!/usr/bin/env bash
# Applies migrations to a throwaway PostgreSQL and asserts the Stage 1 invariants. Requires psql + a running server.
set -euo pipefail
DB=${TEST_DB:-arena_migration_test}
PSQL="psql -v ON_ERROR_STOP=1 -q -X"
dropdb --if-exists "$DB"; createdb "$DB"
for f in scripts/migration/0001_identity.sql scripts/migration/0002_seed_rbac.sql; do $PSQL -d "$DB" -f "$f"; done
expect_fail() { if $PSQL -d "$DB" -c "$1" >/dev/null 2>&1; then echo "FAIL: expected error: $2"; exit 1; else echo "ok: $2"; fi; }
expect_ok()   { $PSQL -d "$DB" -c "$1" >/dev/null && echo "ok: $2"; }
$PSQL -d "$DB" -c "INSERT INTO users(id,email,password_hash) VALUES ('11111111-1111-1111-1111-111111111111','A@x.com','h')"
$PSQL -d "$DB" -c "INSERT INTO organisations(id,name,kind) VALUES ('22222222-2222-2222-2222-222222222222','Org','club')"
expect_fail "INSERT INTO users(email,password_hash) VALUES ('a@X.com','h')" "duplicate email (case-insensitive) rejected"
expect_fail "INSERT INTO user_roles(user_id,role_code,scope_id) VALUES ('11111111-1111-1111-1111-111111111111','player','22222222-2222-2222-2222-222222222222')" "platform role with scope rejected"
expect_fail "INSERT INTO user_roles(user_id,role_code) VALUES ('11111111-1111-1111-1111-111111111111','organiser')" "org role without scope rejected"
expect_fail "INSERT INTO user_roles(user_id,role_code,scope_id) VALUES ('11111111-1111-1111-1111-111111111111','organiser','33333333-3333-3333-3333-333333333333')" "org role for nonexistent org rejected"
expect_ok   "INSERT INTO user_roles(user_id,role_code,scope_id) VALUES ('11111111-1111-1111-1111-111111111111','organiser','22222222-2222-2222-2222-222222222222')" "valid org role accepted"
expect_fail "INSERT INTO user_roles(user_id,role_code,scope_id) VALUES ('11111111-1111-1111-1111-111111111111','organiser','22222222-2222-2222-2222-222222222222')" "duplicate active role rejected"
expect_ok   "INSERT INTO audit_events(action,entity_type,entity_id) VALUES ('a','t','1'),('b','t','2'),('c','t','3')" "audit inserts accepted"
[ "$($PSQL -d "$DB" -tAc 'SELECT audit_events_verify()')" = "" ] && echo "ok: audit chain intact"
expect_fail "UPDATE audit_events SET action='x' WHERE seq=1" "audit UPDATE blocked"
expect_fail "DELETE FROM audit_events WHERE seq=1" "audit DELETE blocked"
expect_fail "TRUNCATE audit_events" "audit TRUNCATE blocked"
# Tamper by bypassing triggers (superuser-only), then confirm verification detects it.
$PSQL -d "$DB" -c "SET session_replication_role = replica; UPDATE audit_events SET details='{\"x\":1}' WHERE seq=2;" >/dev/null
[ "$($PSQL -d "$DB" -tAc 'SELECT audit_events_verify()')" = "2" ] && echo "ok: tampering detected at seq 2"
dropdb "$DB"; echo "ALL MIGRATION CHECKS PASSED"
