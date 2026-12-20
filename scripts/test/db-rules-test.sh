#!/usr/bin/env bash
# Applies migrations 0001-0009 to a throwaway DB and asserts the rules-repository invariants.
set -euo pipefail
export PGUSER=${PGUSER:-$(id -un)}
DB=${TEST_DB:-arena_rules_test}; ADMIN=${PGADMINDB:-postgres}
P="psql -v ON_ERROR_STOP=1 -q -X -d $DB"
PGDATABASE=$ADMIN dropdb --if-exists "$DB" 2>/dev/null || true; PGDATABASE=$ADMIN createdb "$DB"
node scripts/migration/gen-rbac-seed.ts >/dev/null; node scripts/migration/gen-match-seed.ts >/dev/null
node scripts/migration/gen-games-seed.ts >/dev/null; node scripts/migration/gen-rules-seed.ts >/dev/null
for f in 0001_identity 0002_seed_rbac 0003_matches 0004_seed_match_transitions 0005_tournaments 0006_seed_games 0007_double_elimination 0008_rules_repository 0009_seed_rules; do
  $P -f scripts/migration/$f.sql
done
fail=0
ok()  { if $P -c "$1" >/dev/null 2>&1; then echo "ok: $2"; else echo "FAIL (expected success): $2"; $P -c "$1" 2>&1 | tail -2; fail=1; fi; }
bad() { local out; if out=$($P -c "$1" 2>&1); then echo "FAIL (expected error): $2"; fail=1;
        elif [ -n "${3:-}" ] && ! grep -qiF -- "$3" <<<"$out"; then echo "FAIL (wrong error for: $2): $(grep -m1 ERROR <<<"$out")"; fail=1; else echo "ok: $2"; fi; }
val() { $P -tAc "$1"; }
eq()  { [ "$(val "$1")" = "$2" ] && echo "ok: $3" || { echo "FAIL: $3 (got '$(val "$1")')"; fail=1; }; }

eq "SELECT count(*) FROM game_categories" 6 "six game categories"
eq "SELECT count(*) FROM games g JOIN game_categories c ON c.slug=g.domain" 24 "all 24 games belong to a category"
eq "SELECT count(*) FROM game_rulesets" 3 "three seeded rulesets (football, chess, DLS)"
NSRC=$(( $(grep -c . knowledge/authoritative-sources/registry.csv) - 1 ))
eq "SELECT count(*) FROM rule_sources" "$NSRC" "$NSRC registry sources mirrored"
eq "SELECT count(*) FROM rule_claims WHERE classification IN ('VERIFIED','VERIFIED WITH LIMITATIONS') AND NOT EXISTS (SELECT 1 FROM rule_claim_sources s WHERE s.claim_id=rule_claims.id)" 0 "no verified claim without a source (seeded data)"
eq "SELECT count(*) FROM game_rulesets WHERE verification_status='VERIFIED'" 0 "nothing is VERIFIED yet (no independent review)"
eq "SELECT verification_status FROM game_rulesets WHERE ruleset_key='dls-27-config'" "VERIFIED WITH LIMITATIONS" "DLS ruleset is VERIFIED WITH LIMITATIONS (store listing only, no official tournament rules)"

G=1; U=11111111-1111-1111-1111-111111111111; ORG=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa; ORG2=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb
$P -c "INSERT INTO users(id,email,password_hash) VALUES ('$U','u@x.com','h'); INSERT INTO organisations(id,name,kind) VALUES ('$ORG','Org','club'),('$ORG2','Org2','club')"
INS="INSERT INTO game_rulesets(ruleset_key,game_id,kind,topic,governing_organisation,edition,effective_date,superseded_date,jurisdiction,competition_level,source_url,verification_status,review_status,author,reviewer"

bad "$INS) VALUES ('t1',1,'official','laws','IFAB','X','2020-01-01',NULL,'worldwide','all',NULL,'UNVERIFIED','AUTHOR_CHECKED','Claude',NULL)" "official ruleset without a source URL rejected" "check constraint"
bad "$INS) VALUES ('t2',1,'official','laws','IFAB','X','2020-01-01',NULL,'worldwide','all','https://x.example','VERIFIED','AUTHOR_CHECKED','Claude',NULL)" "VERIFIED without independent review rejected" "check constraint"
bad "$INS) VALUES ('t3',1,'official','laws','IFAB','X','2020-01-01',NULL,'worldwide','all','https://x.example','VERIFIED','INDEPENDENTLY_REVIEWED','Claude','Claude')" "reviewer = author rejected" "check constraint"
ok  "$INS) VALUES ('t4',1,'official','laws','IFAB','Old edition','2020-01-01','2026-06-30','worldwide','all','https://x.example','VERIFIED','INDEPENDENTLY_REVIEWED','Claude','Human Reviewer')" "VERIFIED with an independent, different reviewer accepted (older football edition)"
bad "$INS) VALUES ('t5',1,'official','laws','IFAB','Overlap','2025-01-01',NULL,'worldwide','all','https://x.example','UNVERIFIED','AUTHOR_CHECKED','Claude',NULL)" "overlapping official rulesets (same game/topic/level) rejected" "conflicting key value violates exclusion"
ok  "$INS) VALUES ('t6',1,'official','laws','IFAB','Other level','2025-01-01',NULL,'worldwide','youth','https://x.example','UNVERIFIED','AUTHOR_CHECKED','Claude',NULL)" "same dates but a different competition level accepted"
bad "$INS) VALUES ('t7',1,'official','laws','IFAB','Backwards','2026-01-01','2025-01-01','nowhere','all','https://x.example','UNVERIFIED','AUTHOR_CHECKED','Claude',NULL)" "superseded before effective rejected" "check constraint"
bad "$INS,organisation_id) VALUES ('t8',1,'organiser','laws','Org','Local','2026-01-01',NULL,'local','all',NULL,'PROPOSED','AUTHOR_CHECKED','Org',NULL,NULL)" "organiser ruleset without an organisation rejected" "check constraint"
ok  "$INS,organisation_id) VALUES ('org-rules-1',1,'organiser','laws','Org','Local rules','2026-01-01',NULL,'local','all',NULL,'PROPOSED','AUTHOR_CHECKED','Org',NULL,'$ORG')" "organiser ruleset accepted and kept distinct from official rules"
bad "$INS,organisation_id) VALUES ('t9',1,'official','laws2','X','E','2026-01-01',NULL,'w','all','https://x.example','UNVERIFIED','AUTHOR_CHECKED','C',NULL,'$ORG')" "official ruleset owned by an organisation rejected" "check constraint"

# claims and their sources
bad "BEGIN; INSERT INTO rule_claims(ruleset_id,statement,classification) VALUES ((SELECT id FROM game_rulesets WHERE ruleset_key='t4'),'A claim with no source at all','VERIFIED'); COMMIT;" "VERIFIED claim without a source rejected at commit" "cites no source"
bad "BEGIN; WITH c AS (INSERT INTO rule_claims(ruleset_id,statement,classification) VALUES ((SELECT id FROM game_rulesets WHERE ruleset_key='t4'),'Rests on an unverified source','VERIFIED') RETURNING id) INSERT INTO rule_claim_sources SELECT id,'SRC-032' FROM c; COMMIT;" "VERIFIED claim resting on a conflicting source rejected" "not itself verified"
ok  "BEGIN; WITH c AS (INSERT INTO rule_claims(ruleset_id,statement,classification) VALUES ((SELECT id FROM game_rulesets WHERE ruleset_key='t4'),'Rests on a verified source','VERIFIED') RETURNING id) INSERT INTO rule_claim_sources SELECT id,'SRC-022' FROM c; COMMIT;" "VERIFIED claim with a verified source accepted (claim and source in one transaction)"
ok  "INSERT INTO rule_claims(ruleset_id,statement,classification) VALUES ((SELECT id FROM game_rulesets WHERE ruleset_key='t4'),'An unverified claim needs no source','UNVERIFIED')" "UNVERIFIED claim needs no source"
bad "DELETE FROM rule_claims" "claims are never deleted" "append-only"
bad "INSERT INTO rule_sources(id,name,url,tier,classification) VALUES ('SRC-900','x','https://x.example','Tier1','VERIFIED')" "VERIFIED source without reviewer/date rejected" "check constraint"

# ruleset changes
bad "UPDATE game_rulesets SET edition='Edited' WHERE ruleset_key='t4'" "ruleset identity is immutable" "immutable"
bad "UPDATE game_rulesets SET verification_status='SUPERSEDED' WHERE ruleset_key='t6'" "status change without a revision row rejected" "revisions row"
ok  "BEGIN; INSERT INTO game_ruleset_revisions(ruleset_id,change,by_whom) VALUES ((SELECT id FROM game_rulesets WHERE ruleset_key='t6'),'superseded by a newer edition','Claude'); UPDATE game_rulesets SET verification_status='SUPERSEDED' WHERE ruleset_key='t6'; COMMIT;" "status change with a revision row accepted"
bad "UPDATE game_ruleset_revisions SET change='rewritten'" "revisions are append-only" "append-only"
bad "DELETE FROM game_rulesets" "rulesets are never deleted" "never deleted"

# tournaments reference rulesets
T="INSERT INTO tournaments(organisation_id,name,game_id,competition_type,format,max_participants,ruleset_id) SELECT"
ok  "$T '$ORG','Football cup',1,'teams','round_robin',8,id FROM game_rulesets WHERE ruleset_key='org-rules-1'" "tournament may use its own organisation's ruleset for the same game"
bad "$T '$ORG2','Other org cup',1,'teams','round_robin',8,id FROM game_rulesets WHERE ruleset_key='org-rules-1'" "tournament cannot use another organisation's ruleset" "another organisation"
bad "$T '$ORG','Chess cup',9,'individual','round_robin',8,id FROM game_rulesets WHERE ruleset_key='org-rules-1'" "tournament cannot use a ruleset for a different game" "different game"
ok  "$T '$ORG','Official rules cup',1,'teams','round_robin',8,id FROM game_rulesets WHERE ruleset_key='football-ifab-2026-27'" "tournament may use the official ruleset"
eq "SELECT count(*) FROM game_versions" 0 "no game versions invented (DLS 27 stays a free-text, unconfirmed option)"
ok  "INSERT INTO game_versions(game_id,label,confirmed,notes) VALUES (21,'DLS 27',false,'release status conflicting; not confirmed first-party')" "DLS 27 can be recorded as an unconfirmed version"
PGDATABASE=$ADMIN dropdb "$DB"
[ $fail = 0 ] && echo "ALL RULES DB CHECKS PASSED" || { echo "SOME CHECKS FAILED"; exit 1; }
