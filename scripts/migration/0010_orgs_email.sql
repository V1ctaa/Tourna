-- Stage 1 slice 3: organisations (ownership, unique names, membership-bound roles) and email verification.
-- Blueprint refs: 15 (organisations), 31, 32 rule 6 (data isolation), 35 (secure authentication).
BEGIN;
ALTER TABLE organisations ADD COLUMN created_by uuid REFERENCES users(id);
CREATE UNIQUE INDEX organisations_name_lower_uq ON organisations (lower(name));

CREATE TABLE email_verification_tokens (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id),
  email          text NOT NULL,                    -- the address this token proves; a later address change invalidates it
  token_hash     text NOT NULL UNIQUE,             -- only the SHA-256 hash is stored
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz,
  invalidated_at timestamptz                       -- superseded by a newer token
);
CREATE INDEX email_verification_tokens_user_idx ON email_verification_tokens (user_id);

-- Outgoing mail queue. No delivery provider is wired yet: a worker/provider adapter must send these rows and then purge the payload.
-- Until sent, the payload holds the raw verification token (it must appear in the email), so database access is a trust boundary.
CREATE TABLE email_outbox (
  id         bigserial PRIMARY KEY,
  to_email   text NOT NULL,
  template   text NOT NULL CHECK (template IN ('verify_email')),
  payload    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  attempts   integer NOT NULL DEFAULT 0
);

-- Organisation-scoped roles require ACTIVE membership of that organisation (data isolation enforced by the database itself).
CREATE OR REPLACE FUNCTION check_user_role_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r_scope text;
BEGIN
  SELECT scope INTO r_scope FROM roles WHERE code = NEW.role_code;
  IF r_scope = 'platform' AND NEW.scope_id IS NOT NULL THEN RAISE EXCEPTION 'platform role % must not have scope_id', NEW.role_code; END IF;
  IF r_scope <> 'platform' AND NEW.scope_id IS NULL THEN RAISE EXCEPTION '% role % requires scope_id', r_scope, NEW.role_code; END IF;
  IF r_scope = 'organisation' THEN
    IF NOT EXISTS (SELECT 1 FROM organisations WHERE id = NEW.scope_id) THEN RAISE EXCEPTION 'organisation % does not exist', NEW.scope_id; END IF;
    IF NEW.revoked_at IS NULL AND NOT EXISTS (SELECT 1 FROM organisation_members WHERE organisation_id = NEW.scope_id AND user_id = NEW.user_id AND left_at IS NULL) THEN
      RAISE EXCEPTION 'user % is not an active member of organisation %', NEW.user_id, NEW.scope_id; END IF;
  END IF;
  RETURN NEW;
END $$;

-- Leaving an organisation revokes every organisation-scoped role held in it, atomically.
CREATE FUNCTION organisation_member_left() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.left_at IS NULL AND NEW.left_at IS NOT NULL THEN
    UPDATE user_roles SET revoked_at = now()
    WHERE user_id = NEW.user_id AND scope_id = NEW.organisation_id AND revoked_at IS NULL
      AND role_code IN (SELECT code FROM roles WHERE scope = 'organisation');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER organisation_members_left AFTER UPDATE ON organisation_members FOR EACH ROW EXECUTE FUNCTION organisation_member_left();
COMMIT;
