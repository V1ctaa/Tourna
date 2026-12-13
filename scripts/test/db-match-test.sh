#!/usr/bin/env bash
# Applies migrations 0001-0004 to a throwaway DB and asserts match persistence invariants.
set -euo pipefail
DB=${TEST_DB:-arena_match_test}
P="psql -v ON_ERROR_STOP=1 -q -X -d $DB"
dropdb --if-exists "$DB" 2>/dev/null; createdb "$DB"
node scripts/migration/gen-match-seed.ts >/dev/null
for f in 0001_identity 0002_seed_rbac 0003_matches 0004_seed_match_transitions; do $P -f scripts/migration/$f.sql; done
U1=11111111-1111-1111-1111-111111111111 U2=22222222-2222-2222-2222-222222222222 U3=33333333-3333-3333-3333-333333333333 U4=44444444-4444-4444-4444-444444444444
ORG=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa M=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb
for u in $U1 $U2 $U3 $U4; do $P -c "INSERT INTO users(id,email,password_hash) VALUES ('$u','$u@x.com','h')"; done
$P -c "INSERT INTO organisations(id,name,kind) VALUES ('$ORG','Org','club')"
fail=0
ok()   { if $P -c "$1" >/dev/null 2>&1; then echo "ok: $2"; else echo "FAIL (expected success): $2"; $P -c "$1" 2>&1 | tail -2; fail=1; fi; }
# bad SQL "description" [expected error substring]: fails if the statement succeeds OR fails for a different reason.
bad()  { local out; if out=$($P -c "$1" 2>&1); then echo "FAIL (expected error): $2"; fail=1;
         elif [ -n "${3:-}" ] && ! grep -qiF -- "$3" <<<"$out"; then echo "FAIL (wrong error for: $2): $(grep -m1 ERROR <<<"$out")"; fail=1;
         else echo "ok: $2"; fi; }
as()   { echo "SET arena.actor='$1'; SET arena.reason='${3:-}'; $2"; }
st()   { echo "UPDATE matches SET status='$1'${2:+, $2} WHERE id='$M'"; }

bad "INSERT INTO matches(id,organisation_id,home,away,status) VALUES ('$M','$ORG','A','B','LIVE')" "cannot create a match already LIVE"
bad "INSERT INTO matches(id,organisation_id,home,away) VALUES ('$M','$ORG','A','B')" "creation without arena.actor rejected"
ok  "$(as $U1 "INSERT INTO matches(id,organisation_id,home,away) VALUES ('$M','$ORG','A','B')")" "create match (logged automatically)"
bad "INSERT INTO matches(organisation_id,home,away) VALUES ('$ORG','A','A')" "a participant cannot play itself"
bad "$(as $U1 "$(st COMPLETED "score_home=1,score_away=0")")" "illegal SCHEDULED -> COMPLETED rejected by the database" "illegal transition"
bad "$(st CHECK_IN)" "status change without arena.actor rejected" "arena.actor"
ok  "$(as $U1 "$(st CHECK_IN)")" "SCHEDULED -> CHECK_IN"
ok  "$(as $U1 "$(st READY)")" "CHECK_IN -> READY"
ok  "$(as $U1 "$(st LIVE)")" "READY -> LIVE"
bad "$(as $U1 "$(st COMPLETED)")" "COMPLETED without score rejected" "requires a score"
bad "$(as $U1 "$(st COMPLETED "score_home=-1,score_away=0")")" "negative score rejected"
ok  "$(as $U1 "$(st COMPLETED "score_home=2,score_away=1")")" "LIVE -> COMPLETED with score (submitter = U1)"
bad "$(as $U1 "$(st RESULT_VERIFIED)")" "four-eyes: submitter cannot verify" "cannot verify their own"
bad "$(as $U1 "UPDATE matches SET score_home=9 WHERE id='$M'")" "score locked outside review" "locked outside review"
bad "$(as $U2 "UPDATE matches SET home='Z' WHERE id='$M'")" "participants immutable" "immutable"
bad "$(as $U2 "$(st UNDER_REVIEW)")" "review without reason rejected" "reason is required"
ok  "$(as $U2 "$(st RESULT_VERIFIED)")" "U2 verifies"
bad "$(as $U2 "UPDATE matches SET score_home=0 WHERE id='$M'")" "verified result cannot be silently rewritten" "locked outside review"
bad "INSERT INTO match_revisions(match_id,prev_home,prev_away,next_home,next_away,reason,revised_by) VALUES ('$M',2,1,1,1,'x','$U3')" "revision refused while RESULT_VERIFIED" "UNDER_REVIEW"
ok  "$(as $U3 "$(st UNDER_REVIEW)" 'appeal lodged')" "RESULT_VERIFIED -> UNDER_REVIEW (verification cleared)"
[ "$($P -tAc "SELECT verified_by IS NULL FROM matches WHERE id='$M'")" = "t" ] && echo "ok: verified_by cleared on review" || { echo "FAIL: verified_by not cleared"; fail=1; }
bad "$(as $U3 "UPDATE matches SET score_home=1,score_away=1 WHERE id='$M'")" "score change in review without a revision rejected" "requires a match_revisions row"
bad "INSERT INTO match_revisions(match_id,prev_home,prev_away,next_home,next_away,reason,revised_by) VALUES ('$M',2,1,1,1,'  ','$U3')" "revision without reason rejected"
ok  "$(as $U3 "INSERT INTO match_revisions(match_id,prev_home,prev_away,next_home,next_away,reason,revised_by) VALUES ('$M',2,1,1,1,'screenshot shows 1-1','$U3'); UPDATE matches SET score_home=1,score_away=1 WHERE id='$M'")" "revision + score change in one transaction"
bad "$(as $U3 "$(st RESULT_VERIFIED)" 'ok')" "corrector cannot verify own correction" "corrected the result"
ok  "$(as $U4 "$(st RESULT_VERIFIED)" 'correction confirmed')" "different user verifies the correction"
bad "UPDATE match_revisions SET reason='edited'" "revisions are append-only (update)" "append-only"
bad "DELETE FROM match_revisions" "revisions are append-only (delete)"
bad "UPDATE match_log SET reason='x'" "log is append-only (update)"
bad "DELETE FROM match_log" "log is append-only (delete)"
bad "TRUNCATE match_log" "log is append-only (truncate)"
bad "DELETE FROM matches" "matches are never deleted" "never deleted"
[ "$($P -tAc "SELECT string_agg(to_status, '>' ORDER BY seq) FROM match_log WHERE match_id='$M'")" = "SCHEDULED>CHECK_IN>READY>LIVE>COMPLETED>RESULT_VERIFIED>UNDER_REVIEW>RESULT_VERIFIED" ] && echo "ok: log captured the full history" || { echo "FAIL: log history wrong"; fail=1; }
[ "$($P -tAc "SELECT count(*) FROM match_revisions")" = "1" ] && echo "ok: previous score preserved in revision" || { echo "FAIL: revision count"; fail=1; }

# Disputes and evidence
ok  "INSERT INTO match_evidence(match_id,submitted_by,kind,storage_key,sha256) VALUES ('$M','$U1','screenshot','k/1.png','$(printf 'a%.0s' {1..64})')" "evidence stored with content hash"
bad "INSERT INTO match_evidence(match_id,submitted_by,kind,storage_key,sha256) VALUES ('$M','$U1','screenshot','k/2.png','nothex')" "malformed evidence hash rejected"
bad "UPDATE match_evidence SET storage_key='other'" "evidence is append-only"
ok  "INSERT INTO match_disputes(id,match_id,opened_by,category,description) VALUES ('cccccccc-cccc-cccc-cccc-cccccccccccc','$M','$U1','wrong_score','Score was 2-1')" "dispute opened"
bad "UPDATE match_disputes SET description='changed' WHERE id='cccccccc-cccc-cccc-cccc-cccccccccccc'" "original dispute text immutable" "immutable"
bad "UPDATE match_disputes SET status='resolved' WHERE id='cccccccc-cccc-cccc-cccc-cccccccccccc'" "resolving without decision/reason rejected"
ok  "UPDATE match_disputes SET status='resolved', decision='correct_result', decision_reason='evidence reviewed', decided_by='$U4', decided_at=now() WHERE id='cccccccc-cccc-cccc-cccc-cccccccccccc'" "dispute resolved with recorded decision"
bad "UPDATE match_disputes SET decision='replay' WHERE id='cccccccc-cccc-cccc-cccc-cccccccccccc'" "resolved dispute cannot be changed" "cannot be changed"
bad "DELETE FROM match_disputes" "disputes are never deleted"

# Walkover path and replay clearing
M2=dddddddd-dddd-dddd-dddd-dddddddddddd
ok  "$(as $U1 "INSERT INTO matches(id,organisation_id,home,away) VALUES ('$M2','$ORG','C','D')")" "second match created"
bad "$(as $U1 "UPDATE matches SET status='WALKOVER' WHERE id='$M2'" 'no show')" "walkover without awarded_to rejected" "requires awarded_to"
ok  "$(as $U1 "UPDATE matches SET status='WALKOVER', awarded_to='home' WHERE id='$M2'" 'D did not arrive')" "walkover with beneficiary and reason"
ok  "$(as $U2 "UPDATE matches SET status='RESULT_VERIFIED' WHERE id='$M2'")" "walkover verified by a different user"
ok  "$(as $U3 "UPDATE matches SET status='UNDER_REVIEW' WHERE id='$M2'" 'protest')" "walkover goes to review"
ok  "$(as $U3 "UPDATE matches SET status='SCHEDULED' WHERE id='$M2'" 'replay ordered')" "replay ordered"
[ "$($P -tAc "SELECT awarded_to IS NULL AND score_home IS NULL AND verified_by IS NULL FROM matches WHERE id='$M2'")" = "t" ] && echo "ok: replay clears result slate" || { echo "FAIL: replay slate"; fail=1; }
[ "$($P -tAc "SELECT count(*) FROM match_log WHERE match_id='$M2'")" = "5" ] && echo "ok: replayed match retains full log" || { echo "FAIL: log count M2"; fail=1; }
dropdb "$DB"
[ $fail = 0 ] && echo "ALL MATCH DB CHECKS PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
