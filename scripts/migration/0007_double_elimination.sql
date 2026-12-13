-- Stage 3 persistence, part 2: double elimination (loser routing, grand final, conditional bracket reset).
-- Blueprint refs: §6.1, §7.2. Progression still happens ONLY after a match reaches RESULT_VERIFIED.
BEGIN;
ALTER TABLE matches
  ADD COLUMN loser_to_match_id uuid REFERENCES matches(id),
  ADD COLUMN loser_to_slot text CHECK (loser_to_slot IN ('home','away')),
  ADD COLUMN bracket text CHECK (bracket IN ('winners','losers','grand')),
  ADD COLUMN is_reset boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT matches_loser_to_pair CHECK ((loser_to_match_id IS NULL) = (loser_to_slot IS NULL));

CREATE OR REPLACE FUNCTION matches_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid; reason text; result_changed boolean; last_rev uuid;
BEGIN
  IF NEW.id <> OLD.id OR NEW.organisation_id <> OLD.organisation_id OR NEW.tournament_id IS DISTINCT FROM OLD.tournament_id
     OR NEW.round IS DISTINCT FROM OLD.round OR NEW.match_no IS DISTINCT FROM OLD.match_no
     OR NEW.winner_to_match_id IS DISTINCT FROM OLD.winner_to_match_id OR NEW.winner_to_slot IS DISTINCT FROM OLD.winner_to_slot
     OR NEW.loser_to_match_id IS DISTINCT FROM OLD.loser_to_match_id OR NEW.loser_to_slot IS DISTINCT FROM OLD.loser_to_slot
     OR NEW.bracket IS DISTINCT FROM OLD.bracket OR NEW.is_reset IS DISTINCT FROM OLD.is_reset THEN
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

-- Shared routing step: places a participant into a later match's slot, re-routing a corrected result only while that match
-- has not started, and auditing every placement.
CREATE FUNCTION arena_route(target uuid, slot text, participant text, from_match uuid, kind text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE nxt matches%ROWTYPE; cur text;
BEGIN
  SELECT * INTO nxt FROM matches WHERE id = target FOR UPDATE;
  cur := CASE slot WHEN 'home' THEN nxt.home ELSE nxt.away END;
  IF cur IS DISTINCT FROM participant THEN
    IF cur IS NOT NULL AND nxt.status <> 'SCHEDULED' THEN
      RAISE EXCEPTION 'cannot change the %: next match % has already progressed (%)', kind, nxt.match_no, nxt.status; END IF;
    PERFORM set_config('arena.progression', 'on', true);
    IF slot = 'home' THEN UPDATE matches SET home = participant WHERE id = nxt.id; ELSE UPDATE matches SET away = participant WHERE id = nxt.id; END IF;
    PERFORM set_config('arena.progression', 'off', true);
    INSERT INTO audit_events(actor_id, action, entity_type, entity_id, details)
    VALUES (nullif(current_setting('arena.actor', true), '')::uuid, 'match.progression', 'match', nxt.id::text,
            jsonb_build_object('from_match', from_match, 'kind', kind, 'slot', slot, 'participant', participant, 'replaced', cur));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION matches_progress() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t tournaments%ROWTYPE; side text; winner_id text; loser_id text; rst matches%ROWTYPE;
BEGIN
  IF NEW.tournament_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO t FROM tournaments WHERE id = NEW.tournament_id;
  side := CASE WHEN NEW.awarded_to IS NOT NULL THEN NEW.awarded_to
               WHEN NEW.score_home > NEW.score_away THEN 'home' WHEN NEW.score_home < NEW.score_away THEN 'away' ELSE 'draw' END;
  IF t.format IN ('single_elimination','double_elimination') AND side = 'draw' THEN
    RAISE EXCEPTION 'a knockout match cannot be verified as a draw: record the deciding result or order a replay'; END IF;
  IF side <> 'draw' THEN
    winner_id := CASE side WHEN 'home' THEN NEW.home ELSE NEW.away END;
    loser_id  := CASE side WHEN 'home' THEN NEW.away ELSE NEW.home END;
    IF NEW.winner_to_match_id IS NOT NULL THEN PERFORM arena_route(NEW.winner_to_match_id, NEW.winner_to_slot, winner_id, NEW.id, 'winner'); END IF;
    IF NEW.loser_to_match_id  IS NOT NULL THEN PERFORM arena_route(NEW.loser_to_match_id,  NEW.loser_to_slot,  loser_id,  NEW.id, 'loser');  END IF;
  END IF;
  -- Grand final: if the losers-bracket finalist (away) wins, both finalists replay in the reset match; otherwise the reset stays dormant.
  IF NEW.bracket = 'grand' AND NOT NEW.is_reset THEN
    SELECT * INTO rst FROM matches WHERE tournament_id = NEW.tournament_id AND is_reset FOR UPDATE;
    IF FOUND THEN
      IF side = 'away' THEN
        PERFORM arena_route(rst.id, 'home', NEW.home, NEW.id, 'reset');
        PERFORM arena_route(rst.id, 'away', NEW.away, NEW.id, 'reset');
      ELSIF rst.home IS NOT NULL THEN
        IF rst.status <> 'SCHEDULED' THEN RAISE EXCEPTION 'cannot change the grand final outcome: the reset match has already progressed (%)', rst.status; END IF;
        PERFORM set_config('arena.progression', 'on', true);
        UPDATE matches SET home = NULL, away = NULL WHERE id = rst.id;
        PERFORM set_config('arena.progression', 'off', true);
      END IF;
    END IF;
  END IF;
  -- Complete when every match is verified or cancelled; a never-filled reset match is dormant and does not count.
  IF t.status = 'running' AND NOT EXISTS (
       SELECT 1 FROM matches m WHERE m.tournament_id = t.id AND m.status NOT IN ('RESULT_VERIFIED','CANCELLED')
         AND NOT (m.is_reset AND m.home IS NULL AND m.away IS NULL)) THEN
    UPDATE tournaments SET status = 'completed' WHERE id = t.id;
  END IF;
  RETURN NULL;
END $$;
COMMIT;
