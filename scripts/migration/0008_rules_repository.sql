-- Stage 2: games and rules repository (blueprint 10.3, 31, 32 rule 1, 41). Versioned rulesets, official vs organiser rules,
-- classified claims backed by registry sources, and enforcement that nothing is VERIFIED without source + independent review.
BEGIN;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE game_categories (slug text PRIMARY KEY, name text NOT NULL);
INSERT INTO game_categories(slug, name) VALUES
 ('physical-team','Major physical team sports'),('racket-individual','Racket and individual sports'),('board-table','Board, mind and table games'),
 ('pc-console-esports','Major PC and console esports'),('mobile-esports','Mobile gaming and mobile esports'),('football-gaming','Football gaming');
ALTER TABLE games ADD CONSTRAINT games_domain_fk FOREIGN KEY (domain) REFERENCES game_categories(slug);

CREATE TABLE game_versions (          -- e.g. DLS 27: a free-text label, never assumed to exist (blueprint section 46)
  id          bigserial PRIMARY KEY,
  game_id     integer NOT NULL REFERENCES games(id),
  label       text NOT NULL CHECK (length(trim(label)) > 0),
  confirmed   boolean NOT NULL DEFAULT false,         -- confirmed from a first-party source?
  notes       text,
  UNIQUE (game_id, label)
);

CREATE TABLE rule_sources (           -- mirror of knowledge/authoritative-sources/registry.csv
  id             text PRIMARY KEY,
  name           text NOT NULL,
  url            text NOT NULL CHECK (url ~ '^https?://'),
  tier           text NOT NULL CHECK (tier IN ('Tier1','Tier2','Tier3','Tier4')),
  classification text NOT NULL CHECK (classification IN ('VERIFIED','VERIFIED WITH LIMITATIONS','ASSUMED','PROPOSED','UNVERIFIED','CONFLICTING','SUPERSEDED')),
  reviewer       text,
  date_reviewed  date,
  notes          text,
  CHECK (classification NOT IN ('VERIFIED','VERIFIED WITH LIMITATIONS') OR (reviewer IS NOT NULL AND date_reviewed IS NOT NULL))
);

CREATE TABLE game_rulesets (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ruleset_key         text NOT NULL UNIQUE,
  game_id             integer NOT NULL REFERENCES games(id),
  kind                text NOT NULL CHECK (kind IN ('official','organiser')),
  topic               text NOT NULL,                  -- e.g. laws, swiss-pairing, tournament-config
  governing_organisation text NOT NULL,
  edition             text NOT NULL,
  effective_date      date,
  superseded_date     date,
  jurisdiction        text NOT NULL,
  competition_level   text NOT NULL,
  source_url          text,
  verification_status text NOT NULL CHECK (verification_status IN ('VERIFIED','VERIFIED WITH LIMITATIONS','ASSUMED','PROPOSED','UNVERIFIED','CONFLICTING','SUPERSEDED')),
  review_status       text NOT NULL CHECK (review_status IN ('AUTHOR_CHECKED','INDEPENDENTLY_REVIEWED')),
  author              text NOT NULL,
  reviewer            text,
  organisation_id     uuid REFERENCES organisations(id),   -- organiser rulesets belong to one organisation
  extends_ruleset_id  uuid REFERENCES game_rulesets(id),   -- organiser rules sit on top of an official ruleset
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (superseded_date IS NULL OR effective_date IS NULL OR superseded_date >= effective_date),
  CHECK (kind <> 'official' OR source_url IS NOT NULL),
  CHECK (kind <> 'official' OR organisation_id IS NULL),
  CHECK (kind <> 'organiser' OR organisation_id IS NOT NULL),
  CHECK (verification_status <> 'VERIFIED' OR (review_status = 'INDEPENDENTLY_REVIEWED' AND reviewer IS NOT NULL AND reviewer <> author)),
  -- Official rulesets for the same game/topic/jurisdiction/level may not overlap in time.
  EXCLUDE USING gist (game_id WITH =, topic WITH =, jurisdiction WITH =, competition_level WITH =,
                      daterange(effective_date, superseded_date, '[]') WITH &&)
    WHERE (kind = 'official' AND effective_date IS NOT NULL AND verification_status <> 'SUPERSEDED')
);

CREATE TABLE game_ruleset_revisions (
  id         bigserial PRIMARY KEY,
  ruleset_id uuid NOT NULL REFERENCES game_rulesets(id),
  at         timestamptz NOT NULL DEFAULT now(),
  change     text NOT NULL CHECK (length(trim(change)) > 0),
  by_whom    text NOT NULL
);

CREATE TABLE rule_claims (
  id             bigserial PRIMARY KEY,
  ruleset_id     uuid NOT NULL REFERENCES game_rulesets(id),
  statement      text NOT NULL CHECK (length(trim(statement)) > 10),
  classification text NOT NULL CHECK (classification IN ('VERIFIED','VERIFIED WITH LIMITATIONS','ASSUMED','PROPOSED','UNVERIFIED','CONFLICTING','SUPERSEDED')),
  note           text
);
CREATE TABLE rule_claim_sources (
  claim_id  bigint NOT NULL REFERENCES rule_claims(id),
  source_id text   NOT NULL REFERENCES rule_sources(id),
  PRIMARY KEY (claim_id, source_id)
);

-- A VERIFIED / VERIFIED WITH LIMITATIONS claim must cite at least one source, and every cited source must itself be verified.
-- Deferred so a claim and its sources can be inserted in the same transaction.
CREATE FUNCTION rule_claim_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE cid bigint; cls text;
BEGIN
  IF TG_TABLE_NAME = 'rule_claims' THEN cid := NEW.id; ELSE cid := NEW.claim_id; END IF;   -- IF, not CASE: PL/pgSQL resolves every field in an expression
  SELECT classification INTO cls FROM rule_claims WHERE id = cid;
  IF cls IN ('VERIFIED','VERIFIED WITH LIMITATIONS') THEN
    IF NOT EXISTS (SELECT 1 FROM rule_claim_sources WHERE claim_id = cid) THEN
      RAISE EXCEPTION 'claim % is % but cites no source', cid, cls; END IF;
    IF EXISTS (SELECT 1 FROM rule_claim_sources s JOIN rule_sources r ON r.id = s.source_id
               WHERE s.claim_id = cid AND r.classification NOT IN ('VERIFIED','VERIFIED WITH LIMITATIONS')) THEN
      RAISE EXCEPTION 'claim % cites a source that is not itself verified', cid; END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER rule_claims_chk AFTER INSERT OR UPDATE ON rule_claims DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rule_claim_check();
CREATE CONSTRAINT TRIGGER rule_claim_sources_chk AFTER INSERT OR UPDATE ON rule_claim_sources DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rule_claim_check();

-- Rulesets: identity fields are immutable; a status/review change must be accompanied by a revision row in the same transaction.
CREATE FUNCTION game_rulesets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'rulesets are never deleted; mark them SUPERSEDED'; END IF;
  IF NEW.game_id <> OLD.game_id OR NEW.kind <> OLD.kind OR NEW.ruleset_key <> OLD.ruleset_key OR NEW.edition <> OLD.edition
     OR NEW.effective_date IS DISTINCT FROM OLD.effective_date OR NEW.source_url IS DISTINCT FROM OLD.source_url
     OR NEW.organisation_id IS DISTINCT FROM OLD.organisation_id OR NEW.author <> OLD.author THEN
    RAISE EXCEPTION 'ruleset identity (game, kind, key, edition, effective date, source, organisation, author) is immutable; create a new ruleset'; END IF;
  IF NOT EXISTS (SELECT 1 FROM game_ruleset_revisions r WHERE r.ruleset_id = OLD.id AND r.at = now()) THEN
    RAISE EXCEPTION 'a ruleset change requires a game_ruleset_revisions row in the same transaction'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER game_rulesets_g BEFORE UPDATE OR DELETE ON game_rulesets FOR EACH ROW EXECUTE FUNCTION game_rulesets_guard();
CREATE TRIGGER game_rulesets_gt BEFORE TRUNCATE ON game_rulesets FOR EACH STATEMENT EXECUTE FUNCTION game_rulesets_guard();
CREATE FUNCTION arena_ro() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER game_ruleset_revisions_ro BEFORE UPDATE OR DELETE ON game_ruleset_revisions FOR EACH ROW EXECUTE FUNCTION arena_ro();
CREATE TRIGGER rule_claims_ro_d BEFORE DELETE ON rule_claims FOR EACH ROW EXECUTE FUNCTION arena_ro();

-- Tournaments reference a ruleset; it must be for the same game, and an organiser ruleset must belong to the tournament's organisation.
ALTER TABLE tournaments ADD CONSTRAINT tournaments_ruleset_fk FOREIGN KEY (ruleset_id) REFERENCES game_rulesets(id);
CREATE FUNCTION tournaments_ruleset_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r game_rulesets%ROWTYPE;
BEGIN
  IF NEW.ruleset_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO r FROM game_rulesets WHERE id = NEW.ruleset_id;
  IF r.game_id <> NEW.game_id THEN RAISE EXCEPTION 'ruleset % is for a different game', r.ruleset_key; END IF;
  IF r.kind = 'organiser' AND r.organisation_id <> NEW.organisation_id THEN RAISE EXCEPTION 'organiser ruleset % belongs to another organisation', r.ruleset_key; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tournaments_ruleset_chk BEFORE INSERT OR UPDATE OF ruleset_id, game_id ON tournaments FOR EACH ROW EXECUTE FUNCTION tournaments_ruleset_check();
COMMIT;
