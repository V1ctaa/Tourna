-- Stage 3 persistence: games, tournaments, participants; knockout/league structure on matches; progression.
-- Blueprint refs: §6, §7, §31, §32 rules 1-3, §7.2 ("progression must follow a validated match state transition").
BEGIN;

CREATE TABLE games (            -- minimal Stage 2 hook: tournaments must reference a game id (rule 1: never hard-code a game)
  id                integer PRIMARY KEY,
  slug              text NOT NULL UNIQUE,
  name              text NOT NULL,
  domain            text NOT NULL,
  primary_authority text NOT NULL,
  launch_wave       integer NOT NULL,
  rules_status      text NOT NULL DEFAULT 'UNVERIFIED' CHECK (rules_status IN ('VERIFIED','VERIFIED WITH LIMITATIONS','ASSUMED','PROPOSED','UNVERIFIED','CONFLICTING','SUPERSEDED')),
  integration_mode  text NOT NULL DEFAULT 'MANUAL_OR_EVIDENCE_UNTIL_RESEARCHED'
);

CREATE TABLE tournaments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id      uuid NOT NULL REFERENCES organisations(id),
  name                 text NOT NULL CHECK (length(trim(name)) > 0),
  description          text,
  game_id              integer NOT NULL REFERENCES games(id),
  game_version         text,                                   -- e.g. DLS27: configurable, never assumed
  ruleset_id           uuid,                                   -- FK arrives with the rules repository (Stage 2)
  competition_type     text NOT NULL CHECK (competition_type IN ('individual','singles','doubles','teams','mixed_doubles','mixed_teams','multi_team','squad','custom')),
  format               text NOT NULL CHECK (format IN ('single_elimination','double_elimination','round_robin','double_round_robin','swiss','league','group_stage','group_knockout','best_of_series','ladder','battle_royale','time_trial','custom')),
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','registration_open','registration_closed','running','suspended','completed','cancelled')),
  visibility           text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','invite_only','public')),
  min_participants     integer NOT NULL DEFAULT 2 CHECK (min_participants >= 2),
  max_participants     integer NOT NULL,
  registration_closes_at timestamptz,
  starts_on            date,
  ends_on              date,
  created_by           uuid REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (max_participants >= min_participants),
  CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on)
);

CREATE TABLE tournament_participants (   -- separate from users (rule 2): individuals, teams, or externally recorded entrants
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tournament_id uuid NOT NULL REFERENCES tournaments(id),
  user_id       uuid REFERENCES users(id),
  team_ref      uuid,                                          -- FK arrives with teams (Stage 7)
  display_name  text NOT NULL CHECK (length(trim(display_name)) > 0),
  seed          integer CHECK (seed >= 1),
  status        text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered','checked_in','withdrawn','disqualified')),
  registered_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX tp_seed_uq ON tournament_participants (tournament_id, seed) WHERE seed IS NOT NULL AND status NOT IN ('withdrawn','disqualified');
CREATE UNIQUE INDEX tp_user_uq ON tournament_participants (tournament_id, user_id) WHERE user_id IS NOT NULL AND status NOT IN ('withdrawn','disqualified');

-- Tournament lifecycle
CREATE TABLE tournament_transitions (from_status text, to_status text, PRIMARY KEY (from_status, to_status));
INSERT INTO tournament_transitions VALUES
 ('draft','published'),('draft','cancelled'),('published','registration_open'),('published','cancelled'),
 ('registration_open','registration_closed'),('registration_open','cancelled'),
 ('registration_closed','registration_open'),('registration_closed','running'),('registration_closed','cancelled'),
 ('running','suspended'),('running','completed'),('running','cancelled'),('suspended','running'),('suspended','cancelled');

CREATE FUNCTION tournaments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'tournaments are never deleted; cancel them'; END IF;
  IF NEW.organisation_id <> OLD.organisation_id THEN RAISE EXCEPTION 'organisation is immutable'; END IF;
  IF OLD.status <> 'draft' AND (NEW.game_id <> OLD.game_id OR NEW.game_version IS DISTINCT FROM OLD.game_version
       OR NEW.format <> OLD.format OR NEW.competition_type <> OLD.competition_type) THEN
    RAISE EXCEPTION 'game, version, format and competition type are locked once the tournament is published'; END IF;
  IF NEW.status <> OLD.status THEN
    IF NOT EXISTS (SELECT 1 FROM tournament_transitions WHERE from_status = OLD.status AND to_status = NEW.status) THEN
      RAISE EXCEPTION 'illegal tournament transition % -> %', OLD.status, NEW.status; END IF;
    IF NEW.status = 'running' AND OLD.status = 'registration_closed' THEN
      SELECT count(*) INTO n FROM tournament_participants WHERE tournament_id = OLD.id AND status IN ('registered','checked_in');
      IF n < OLD.min_participants THEN RAISE EXCEPTION 'cannot start: % participants, minimum is %', n, OLD.min_participants; END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tournaments_g BEFORE UPDATE OR DELETE ON tournaments FOR EACH ROW EXECUTE FUNCTION tournaments_guard();
CREATE TRIGGER tournaments_gt BEFORE TRUNCATE ON tournaments FOR EACH STATEMENT EXECUTE FUNCTION tournaments_guard();

CREATE FUNCTION tp_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t tournaments%ROWTYPE; n integer;
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'participants are never deleted; set status withdrawn'; END IF;
  SELECT * INTO t FROM tournaments WHERE id = NEW.tournament_id FOR SHARE;
  IF TG_OP = 'INSERT' THEN
    IF t.status <> 'registration_open' THEN RAISE EXCEPTION 'registration is not open (tournament is %)', t.status; END IF;
    SELECT count(*) INTO n FROM tournament_participants WHERE tournament_id = t.id AND status IN ('registered','checked_in');
    IF n >= t.max_participants THEN RAISE EXCEPTION 'tournament is full (max %)', t.max_participants; END IF;
  ELSE
    IF NEW.tournament_id <> OLD.tournament_id THEN RAISE EXCEPTION 'participants cannot move between tournaments'; END IF;
    IF t.status IN ('running','suspended','completed','cancelled') AND (NEW.seed IS DISTINCT FROM OLD.seed OR NEW.user_id IS DISTINCT FROM OLD.user_id) THEN
      RAISE EXCEPTION 'seeds and identity are locked once the tournament has started'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tp_g BEFORE INSERT OR UPDATE OR DELETE ON tournament_participants FOR EACH ROW EXECUTE FUNCTION tp_guard();
CREATE TRIGGER tp_gt BEFORE TRUNCATE ON tournament_participants FOR EACH STATEMENT EXECUTE FUNCTION tp_guard();

-- Matches: structure columns, TBD participants, tournament FK.
ALTER TABLE matches
  ADD COLUMN round integer,
  ADD COLUMN match_no integer,
  ADD COLUMN winner_to_match_id uuid REFERENCES matches(id),
  ADD COLUMN winner_to_slot text CHECK (winner_to_slot IN ('home','away')),
  ALTER COLUMN home DROP NOT NULL,
  ALTER COLUMN away DROP NOT NULL,
  ADD CONSTRAINT matches_tournament_fk FOREIGN KEY (tournament_id) REFERENCES tournaments(id),
  ADD CONSTRAINT matches_winner_to_pair CHECK ((winner_to_match_id IS NULL) = (winner_to_slot IS NULL));
CREATE UNIQUE INDEX matches_tournament_no_uq ON matches (tournament_id, match_no) WHERE tournament_id IS NOT NULL;

-- Replace the Stage 4 guard: adds structure immutability, TBD participants and progression-only slot filling.
CREATE OR REPLACE FUNCTION matches_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid; reason text; result_changed boolean; last_rev uuid;
BEGIN
  IF NEW.id <> OLD.id OR NEW.organisation_id <> OLD.organisation_id OR NEW.tournament_id IS DISTINCT FROM OLD.tournament_id
     OR NEW.round IS DISTINCT FROM OLD.round OR NEW.match_no IS DISTINCT FROM OLD.match_no
     OR NEW.winner_to_match_id IS DISTINCT FROM OLD.winner_to_match_id OR NEW.winner_to_slot IS DISTINCT FROM OLD.winner_to_slot THEN
    RAISE EXCEPTION 'match identity, organisation, tournament and bracket structure are immutable'; END IF;
  IF NEW.home IS DISTINCT FROM OLD.home OR NEW.away IS DISTINCT FROM OLD.away THEN
    IF NOT (coalesce(current_setting('arena.progression', true), '') = 'on' AND OLD.status = 'SCHEDULED' AND NEW.status = 'SCHEDULED') THEN
      RAISE EXCEPTION 'participants are immutable (they change only through bracket progression)'; END IF;
  END IF;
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
  IF (NEW.home IS NULL OR NEW.away IS NULL) AND NEW.status NOT IN ('POSTPONED','CANCELLED') THEN
    RAISE EXCEPTION 'both participants must be known before a match can move to %', NEW.status; END IF;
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

-- Progression: runs only after a match reaches RESULT_VERIFIED, i.e. after a validated state transition.
CREATE FUNCTION matches_progress() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t tournaments%ROWTYPE; winner_side text; winner_id text; nxt matches%ROWTYPE; cur text;
BEGIN
  IF NEW.tournament_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO t FROM tournaments WHERE id = NEW.tournament_id;
  winner_side := CASE WHEN NEW.awarded_to IS NOT NULL THEN NEW.awarded_to
                      WHEN NEW.score_home > NEW.score_away THEN 'home' WHEN NEW.score_home < NEW.score_away THEN 'away' ELSE 'draw' END;
  IF t.format IN ('single_elimination','double_elimination') AND winner_side = 'draw' THEN
    RAISE EXCEPTION 'a knockout match cannot be verified as a draw: record the deciding result or order a replay'; END IF;
  IF NEW.winner_to_match_id IS NOT NULL THEN
    winner_id := CASE winner_side WHEN 'home' THEN NEW.home ELSE NEW.away END;
    SELECT * INTO nxt FROM matches WHERE id = NEW.winner_to_match_id FOR UPDATE;
    cur := CASE NEW.winner_to_slot WHEN 'home' THEN nxt.home ELSE nxt.away END;
    IF cur IS DISTINCT FROM winner_id THEN
      IF cur IS NOT NULL AND nxt.status <> 'SCHEDULED' THEN
        RAISE EXCEPTION 'cannot change the winner: next match % has already progressed (%)', nxt.match_no, nxt.status; END IF;
      PERFORM set_config('arena.progression', 'on', true);
      IF NEW.winner_to_slot = 'home' THEN UPDATE matches SET home = winner_id WHERE id = nxt.id;
      ELSE UPDATE matches SET away = winner_id WHERE id = nxt.id; END IF;
      PERFORM set_config('arena.progression', 'off', true);
      INSERT INTO audit_events(actor_id, action, entity_type, entity_id, details)
      VALUES (nullif(current_setting('arena.actor', true), '')::uuid, 'match.progression', 'match', nxt.id::text,
              jsonb_build_object('from_match', NEW.id, 'slot', NEW.winner_to_slot, 'participant', winner_id, 'replaced', cur));
    END IF;
  END IF;
  -- Tournament completes when every match is verified or cancelled.
  IF t.status = 'running' AND NOT EXISTS (SELECT 1 FROM matches WHERE tournament_id = t.id AND status NOT IN ('RESULT_VERIFIED','CANCELLED'))
     AND NOT EXISTS (SELECT 1 FROM matches WHERE tournament_id = t.id AND (home IS NULL OR away IS NULL) AND status <> 'CANCELLED') THEN
    UPDATE tournaments SET status = 'completed' WHERE id = t.id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER matches_prog AFTER UPDATE ON matches FOR EACH ROW WHEN (NEW.status = 'RESULT_VERIFIED' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION matches_progress();
COMMIT;
