-- Stage 1 completion: guardian consent, account deletion, suspension reasons. Blueprint refs: 35.1 (minors, consent, deletion, export), 33.
BEGIN;
ALTER TABLE users
  ADD COLUMN guardian_email text,
  ADD COLUMN suspended_reason text,
  ADD COLUMN deleted_at timestamptz;

CREATE TABLE guardian_consent_tokens (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id),
  guardian_email text NOT NULL,
  token_hash     text NOT NULL UNIQUE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz,
  invalidated_at timestamptz
);
CREATE INDEX guardian_consent_tokens_user_idx ON guardian_consent_tokens (user_id);

ALTER TABLE email_outbox DROP CONSTRAINT IF EXISTS email_outbox_template_check;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_template_check CHECK (template IN ('verify_email','guardian_consent'));

-- A deleted account can never come back, and deletion is always recorded with its timestamp.
CREATE FUNCTION users_status_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'deleted' AND NEW.status <> 'deleted' THEN RAISE EXCEPTION 'a deleted account cannot be restored'; END IF;
  IF NEW.status = 'deleted' AND NEW.deleted_at IS NULL THEN NEW.deleted_at := now(); END IF;
  IF NEW.status = 'active' THEN NEW.suspended_reason := NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_status_guard_trg BEFORE UPDATE OF status ON users FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION users_status_guard();
COMMIT;
