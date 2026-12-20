-- Stage 27: tournament management metadata and registration workflow.
BEGIN;
ALTER TABLE tournaments
  ADD COLUMN category text,
  ADD COLUMN country_code char(2),
  ADD COLUMN venue text,
  ADD COLUMN delivery_mode text NOT NULL DEFAULT 'online' CHECK (delivery_mode IN ('online','in_person','hybrid')),
  ADD COLUMN season text,
  ADD COLUMN registration_opens_at timestamptz,
  ADD COLUMN published_at timestamptz,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE tournaments ADD CONSTRAINT tournaments_country_code_ck CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$');
ALTER TABLE tournaments ADD CONSTRAINT tournaments_registration_window_ck CHECK (registration_opens_at IS NULL OR registration_closes_at IS NULL OR registration_closes_at > registration_opens_at);
CREATE INDEX tournaments_public_listing_idx ON tournaments (starts_on, created_at DESC) WHERE visibility = 'public' AND status IN ('published','registration_open','registration_closed','running','completed');
CREATE INDEX tournaments_org_listing_idx ON tournaments (organisation_id, created_at DESC);
CREATE INDEX tournament_participants_listing_idx ON tournament_participants (tournament_id, registered_at);
-- Serialize participant insertions on the tournament row so concurrent registrations cannot exceed capacity.
CREATE OR REPLACE FUNCTION tp_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t tournaments%ROWTYPE; n integer;
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'participants are never deleted; set status withdrawn'; END IF;
  SELECT * INTO t FROM tournaments WHERE id = NEW.tournament_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'tournament not found'; END IF;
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
COMMIT;
