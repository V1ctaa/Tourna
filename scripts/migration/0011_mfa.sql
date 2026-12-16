-- Stage 1 slice 4: two-factor authentication (TOTP, RFC 6238) with recovery codes and login challenges. Blueprint refs: 35 (MFA), 33 (API security).
BEGIN;
CREATE TABLE user_mfa (
  user_id      uuid PRIMARY KEY REFERENCES users(id),
  secret_enc   text NOT NULL,                 -- AES-256-GCM ciphertext bound to the user id; never the plaintext secret
  confirmed_at timestamptz,                   -- NULL while the user has not yet proved they can generate a code
  last_counter bigint,                        -- last accepted time step: a code can never be accepted twice
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (secret_enc LIKE 'v%:%')
);
CREATE TABLE mfa_recovery_codes (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id),
  code_hash  text NOT NULL UNIQUE,            -- SHA-256 of the normalised code
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mfa_recovery_codes_user_idx ON mfa_recovery_codes (user_id);
CREATE TABLE mfa_challenges (                 -- issued after a correct password; exchanged for a session by a correct second factor
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  attempts   integer NOT NULL DEFAULT 0,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- users.mfa_enabled always mirrors the existence of a CONFIRMED secret; nothing else can set it.
CREATE FUNCTION user_mfa_sync() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE uid uuid;
BEGIN
  uid := COALESCE(NEW.user_id, OLD.user_id);
  UPDATE users SET mfa_enabled = EXISTS (SELECT 1 FROM user_mfa WHERE user_id = uid AND confirmed_at IS NOT NULL), updated_at = now() WHERE id = uid;
  RETURN NULL;
END $$;
CREATE TRIGGER user_mfa_sync_trg AFTER INSERT OR UPDATE OR DELETE ON user_mfa FOR EACH ROW EXECUTE FUNCTION user_mfa_sync();

CREATE FUNCTION users_mfa_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE confirmed boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM user_mfa WHERE user_id = NEW.id AND confirmed_at IS NOT NULL) INTO confirmed;
  IF NEW.mfa_enabled IS DISTINCT FROM confirmed THEN
    RAISE EXCEPTION 'mfa_enabled must reflect a confirmed second factor (it is set automatically)'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_mfa_guard_trg BEFORE UPDATE OF mfa_enabled ON users FOR EACH ROW WHEN (NEW.mfa_enabled IS DISTINCT FROM OLD.mfa_enabled) EXECUTE FUNCTION users_mfa_guard();
COMMIT;
