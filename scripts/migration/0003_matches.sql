-- Stage 4: match persistence. The database itself enforces the lifecycle, so a buggy or malicious caller cannot skip it.
-- Blueprint refs: §9, §21, §31 (Match*), §32 rules 3-4, §35.2.
-- Callers set the acting user per transaction:  SET arena.actor = '<user uuid>';  SET arena.reason = '<text>';
BEGIN;

CREATE TABLE match_transitions (from_status text NOT NULL, to_status text NOT NULL, PRIMARY KEY (from_status, to_status));

CREATE TABLE matches (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id       uuid,                                   -- FK added when tournaments table lands (Stage 3 persistence)
  organisation_id     uuid NOT NULL REFERENCES organisations(id),
  home                text NOT NULL,                          -- participant ids (participants table arrives with registration)
  away                text NOT NULL,
  status              text NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED','CHECK_IN','READY','LIVE','COMPLETED','RESULT_VERIFIED','POSTPONED','DELAYED','ABANDONED','SUSPENDED','WALKOVER','FORFEITED','DISPUTED','CANCELLED','UNDER_REVIEW')),
  score_home          integer CHECK (score_home >= 0),
  score_away          integer CHECK (score_away >= 0),
  awarded_to          text CHECK (awarded_to IN ('home','away')),
  result_submitted_by uuid REFERENCES users(id),
  verified_by         uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (home <> away),
  CHECK ((score_home IS NULL) = (score_away IS NULL))
);

CREATE TABLE match_log (
  match_id    uuid NOT NULL REFERENCES matches(id),
  seq         integer NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid NOT NULL REFERENCES users(id),
  from_status text,
  to_status   text NOT NULL,
  reason      text,
  PRIMARY KEY (match_id, seq)
);

CREATE TABLE match_revisions (
  id         bigserial PRIMARY KEY,
  match_id   uuid NOT NULL REFERENCES matches(id),
  prev_home  integer, prev_away integer,
  next_home  integer NOT NULL CHECK (next_home >= 0),
  next_away  integer NOT NULL CHECK (next_away >= 0),
  reason     text NOT NULL CHECK (length(trim(reason)) > 0),
  revised_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE match_evidence (       -- evidence vault: metadata + content hash; files live in object storage
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id     uuid NOT NULL REFERENCES matches(id),
  submitted_by uuid NOT NULL REFERENCES users(id),
  kind         text NOT NULL CHECK (kind IN ('screenshot','video','score_sheet','other')),
  storage_key  text NOT NULL,
  sha256       char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE match_disputes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id    uuid NOT NULL REFERENCES matches(id),
  opened_by   uuid NOT NULL REFERENCES users(id),
  category    text NOT NULL,
  description text NOT NULL CHECK (length(trim(description)) > 0),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  decision    text CHECK (decision IN ('confirm_result','correct_result','replay','award_walkover','apply_penalty','disqualify','escalate')),
  decision_reason text,
  decided_by  uuid REFERENCES users(id),
  decided_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'open' OR (decision IS NOT NULL AND length(trim(coalesce(decision_reason,''))) > 0 AND decided_by IS NOT NULL))
);

-- Append-only tables
CREATE FUNCTION arena_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER match_log_ro BEFORE UPDATE OR DELETE ON match_log FOR EACH ROW EXECUTE FUNCTION arena_append_only();
CREATE TRIGGER match_log_ro_t BEFORE TRUNCATE ON match_log FOR EACH STATEMENT EXECUTE FUNCTION arena_append_only();
CREATE TRIGGER match_revisions_ro BEFORE UPDATE OR DELETE ON match_revisions FOR EACH ROW EXECUTE FUNCTION arena_append_only();
CREATE TRIGGER match_revisions_ro_t BEFORE TRUNCATE ON match_revisions FOR EACH STATEMENT EXECUTE FUNCTION arena_append_only();
CREATE TRIGGER match_evidence_ro BEFORE UPDATE OR DELETE ON match_evidence FOR EACH ROW EXECUTE FUNCTION arena_append_only();
CREATE TRIGGER match_evidence_ro_t BEFORE TRUNCATE ON match_evidence FOR EACH STATEMENT EXECUTE FUNCTION arena_append_only();

-- Disputes: never deleted; only the decision fields may change.
CREATE FUNCTION match_disputes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'match_disputes rows are never deleted'; END IF;
  IF OLD.status = 'resolved' THEN RAISE EXCEPTION 'a resolved dispute cannot be changed'; END IF;
  IF NEW.match_id <> OLD.match_id OR NEW.opened_by <> OLD.opened_by OR NEW.category <> OLD.category
     OR NEW.description <> OLD.description OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'original dispute content is immutable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER match_disputes_g BEFORE UPDATE OR DELETE ON match_disputes FOR EACH ROW EXECUTE FUNCTION match_disputes_guard();
CREATE TRIGGER match_disputes_gt BEFORE TRUNCATE ON match_disputes FOR EACH STATEMENT EXECUTE FUNCTION match_disputes_guard();

-- Revisions are only possible while a match is UNDER_REVIEW.
CREATE FUNCTION match_revisions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM matches WHERE id = NEW.match_id;
  IF st IS DISTINCT FROM 'UNDER_REVIEW' THEN RAISE EXCEPTION 'results can only be revised while UNDER_REVIEW (match is %)', st; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER match_revisions_g BEFORE INSERT ON match_revisions FOR EACH ROW EXECUTE FUNCTION match_revisions_guard();

CREATE FUNCTION matches_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'SCHEDULED' OR NEW.score_home IS NOT NULL OR NEW.awarded_to IS NOT NULL
     OR NEW.result_submitted_by IS NOT NULL OR NEW.verified_by IS NOT NULL THEN
    RAISE EXCEPTION 'matches must be created SCHEDULED with no result'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER matches_ins_g BEFORE INSERT ON matches FOR EACH ROW EXECUTE FUNCTION matches_insert_guard();

CREATE FUNCTION matches_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid; reason text; result_changed boolean; last_rev uuid;
BEGIN
  IF NEW.id <> OLD.id OR NEW.organisation_id <> OLD.organisation_id OR NEW.home <> OLD.home OR NEW.away <> OLD.away THEN
    RAISE EXCEPTION 'match identity, organisation and participants are immutable'; END IF;
  result_changed := NEW.score_home IS DISTINCT FROM OLD.score_home OR NEW.score_away IS DISTINCT FROM OLD.score_away
                    OR NEW.awarded_to IS DISTINCT FROM OLD.awarded_to;

  IF NEW.status = OLD.status THEN
    IF result_changed THEN
      IF OLD.status <> 'UNDER_REVIEW' THEN RAISE EXCEPTION 'result is locked outside review (status %)', OLD.status; END IF;
      IF NOT EXISTS (SELECT 1 FROM match_revisions r WHERE r.match_id = OLD.id AND r.created_at = now()
                     AND r.next_home = NEW.score_home AND r.next_away = NEW.score_away) THEN
        RAISE EXCEPTION 'a result change requires a match_revisions row in the same transaction'; END IF;
    END IF;
    IF NEW.verified_by IS DISTINCT FROM OLD.verified_by OR NEW.result_submitted_by IS DISTINCT FROM OLD.result_submitted_by THEN
      RAISE EXCEPTION 'verification fields change only through a status transition'; END IF;
    RETURN NEW;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM match_transitions WHERE from_status = OLD.status AND to_status = NEW.status) THEN
    RAISE EXCEPTION 'illegal transition % -> %', OLD.status, NEW.status; END IF;
  actor := nullif(current_setting('arena.actor', true), '')::uuid;
  reason := nullif(trim(coalesce(current_setting('arena.reason', true), '')), '');
  IF actor IS NULL THEN RAISE EXCEPTION 'arena.actor must be set for status changes'; END IF;
  IF (NEW.status IN ('POSTPONED','CANCELLED','WALKOVER','FORFEITED','ABANDONED','SUSPENDED','DISPUTED','UNDER_REVIEW','DELAYED')
      OR OLD.status = 'UNDER_REVIEW') AND reason IS NULL THEN
    RAISE EXCEPTION 'a reason is required for % -> %', OLD.status, NEW.status; END IF;
  IF result_changed AND NOT (NEW.status IN ('COMPLETED','WALKOVER','FORFEITED') OR (NEW.status = 'SCHEDULED' AND OLD.status IN ('UNDER_REVIEW','ABANDONED'))) THEN
    RAISE EXCEPTION 'result may not change in transition % -> %', OLD.status, NEW.status; END IF;

  IF NEW.status = 'COMPLETED' THEN
    IF NEW.score_home IS NULL THEN RAISE EXCEPTION 'COMPLETED requires a score'; END IF;
    NEW.result_submitted_by := actor;
  ELSIF NEW.status IN ('WALKOVER','FORFEITED') THEN
    IF NEW.awarded_to IS NULL THEN RAISE EXCEPTION '% requires awarded_to', NEW.status; END IF;
    NEW.result_submitted_by := actor;
  ELSIF NEW.status = 'RESULT_VERIFIED' THEN
    IF NEW.score_home IS NULL AND NEW.awarded_to IS NULL THEN RAISE EXCEPTION 'nothing to verify'; END IF;
    IF OLD.status <> 'UNDER_REVIEW' AND actor = OLD.result_submitted_by THEN
      RAISE EXCEPTION 'the result submitter cannot verify their own result'; END IF;
    SELECT revised_by INTO last_rev FROM match_revisions WHERE match_id = OLD.id ORDER BY id DESC LIMIT 1;
    IF OLD.status = 'UNDER_REVIEW' AND last_rev = actor THEN
      RAISE EXCEPTION 'the person who corrected the result cannot also verify the correction'; END IF;
    NEW.verified_by := actor;
  ELSIF NEW.status = 'UNDER_REVIEW' AND OLD.status = 'RESULT_VERIFIED' THEN
    NEW.verified_by := NULL;
  ELSIF NEW.status = 'SCHEDULED' AND OLD.status IN ('UNDER_REVIEW','ABANDONED') THEN
    NEW.score_home := NULL; NEW.score_away := NULL; NEW.awarded_to := NULL; NEW.result_submitted_by := NULL; NEW.verified_by := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER matches_g BEFORE UPDATE ON matches FOR EACH ROW EXECUTE FUNCTION matches_guard();
CREATE FUNCTION matches_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'matches are never deleted; cancel them'; END $$;
CREATE TRIGGER matches_nd BEFORE DELETE ON matches FOR EACH ROW EXECUTE FUNCTION matches_no_delete();
CREATE TRIGGER matches_nt BEFORE TRUNCATE ON matches FOR EACH STATEMENT EXECUTE FUNCTION matches_no_delete();

-- Every creation and status change is logged automatically; it cannot be skipped by the caller.
CREATE FUNCTION matches_log_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid;
BEGIN
  actor := nullif(current_setting('arena.actor', true), '')::uuid;
  IF actor IS NULL THEN RAISE EXCEPTION 'arena.actor must be set'; END IF;
  INSERT INTO match_log(match_id, seq, actor_id, from_status, to_status, reason)
  VALUES (NEW.id, coalesce((SELECT max(seq) FROM match_log WHERE match_id = NEW.id), 0) + 1, actor,
          CASE WHEN TG_OP = 'UPDATE' THEN OLD.status END, NEW.status, nullif(trim(coalesce(current_setting('arena.reason', true), '')), ''));
  RETURN NULL;
END $$;
CREATE TRIGGER matches_log_ins AFTER INSERT ON matches FOR EACH ROW EXECUTE FUNCTION matches_log_change();
CREATE TRIGGER matches_log_upd AFTER UPDATE ON matches FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION matches_log_change();
COMMIT;
