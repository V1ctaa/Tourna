-- Stage 1: identity, profiles, organisations, RBAC, audit trail.
-- Blueprint refs: §13, §15, §31, §32 (rules 3, 6), §35.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email            text NOT NULL,
  password_hash    text NOT NULL,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','deleted')),
  email_verified_at timestamptz,
  mfa_enabled      boolean NOT NULL DEFAULT false,
  date_of_birth    date,                       -- used for age-appropriate controls (§35.1)
  guardian_consent text NOT NULL DEFAULT 'not_required' CHECK (guardian_consent IN ('not_required','pending','granted','denied')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_lower_uq ON users (lower(email));

CREATE TABLE user_profiles (
  user_id       uuid PRIMARY KEY REFERENCES users(id),
  username      text NOT NULL CHECK (username ~ '^[A-Za-z0-9_]{3,30}$'),
  display_name  text NOT NULL,
  country_code  char(2),
  city          text,
  bio           text,
  avatar_url    text,
  -- Sensitive data is private by default (§13.1)
  visibility    text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','members','public'))
);
CREATE UNIQUE INDEX user_profiles_username_lower_uq ON user_profiles (lower(username));

-- Historical usernames are preserved (§24.3: records survive renames).
CREATE TABLE username_history (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id),
  username   text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  token_hash  text NOT NULL UNIQUE,            -- only a hash of the session token is stored
  device      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);

CREATE TABLE organisations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('club','gaming_org','school','university','community','federation','national_association','organiser','academy','corporate')),
  country_code char(2),
  verified   boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE organisation_members (
  organisation_id uuid NOT NULL REFERENCES organisations(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  joined_at       timestamptz NOT NULL DEFAULT now(),
  left_at         timestamptz,                 -- soft leave: history preserved (§32 rule 3)
  PRIMARY KEY (organisation_id, user_id)
);

CREATE TABLE permissions (code text PRIMARY KEY, description text NOT NULL);
CREATE TABLE roles (code text PRIMARY KEY, scope text NOT NULL CHECK (scope IN ('platform','organisation','team')));
CREATE TABLE role_permissions (
  role_code       text NOT NULL REFERENCES roles(code),
  permission_code text NOT NULL REFERENCES permissions(code),
  PRIMARY KEY (role_code, permission_code)
);

-- scope_id is an organisation id or team id (team table arrives in Stage 7, so no FK to teams yet).
CREATE TABLE user_roles (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  role_code  text NOT NULL REFERENCES roles(code),
  scope_id   uuid,
  granted_by uuid REFERENCES users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE UNIQUE INDEX user_roles_active_uq ON user_roles (user_id, role_code, coalesce(scope_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE revoked_at IS NULL;

-- Enforce: platform roles have no scope; organisation/team roles require one (mirrors validateAssignment()).
CREATE FUNCTION check_user_role_scope() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r_scope text;
BEGIN
  SELECT scope INTO r_scope FROM roles WHERE code = NEW.role_code;
  IF r_scope = 'platform' AND NEW.scope_id IS NOT NULL THEN RAISE EXCEPTION 'platform role % must not have scope_id', NEW.role_code; END IF;
  IF r_scope <> 'platform' AND NEW.scope_id IS NULL THEN RAISE EXCEPTION '% role % requires scope_id', r_scope, NEW.role_code; END IF;
  IF r_scope = 'organisation' AND NOT EXISTS (SELECT 1 FROM organisations WHERE id = NEW.scope_id) THEN
    RAISE EXCEPTION 'organisation % does not exist', NEW.scope_id; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER user_roles_scope_chk BEFORE INSERT OR UPDATE ON user_roles FOR EACH ROW EXECUTE FUNCTION check_user_role_scope();

-- Append-only, hash-chained audit trail (§35.2: no silent rewrites).
CREATE TABLE audit_events (
  seq         bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid,
  action      text NOT NULL,
  entity_type text NOT NULL,
  entity_id   text,
  details     jsonb NOT NULL DEFAULT '{}',
  prev_hash   text NOT NULL,
  hash        text NOT NULL
);
CREATE FUNCTION audit_events_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE last_hash text;
BEGIN
  PERFORM pg_advisory_xact_lock(727001);       -- serialise writers so the chain has no forks
  SELECT hash INTO last_hash FROM audit_events ORDER BY seq DESC LIMIT 1;
  NEW.prev_hash := coalesce(last_hash, repeat('0', 64));
  NEW.occurred_at := now();
  NEW.hash := encode(digest(
    NEW.prev_hash || '|' || NEW.occurred_at::text || '|' || coalesce(NEW.actor_id::text,'') || '|' || NEW.action || '|' ||
    NEW.entity_type || '|' || coalesce(NEW.entity_id,'') || '|' || NEW.details::text, 'sha256'), 'hex');
  RETURN NEW;
END $$;
CREATE TRIGGER audit_events_chain_trg BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_events_chain();
CREATE FUNCTION audit_events_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_events is append-only'; END $$;
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events FOR EACH STATEMENT EXECUTE FUNCTION audit_events_immutable();

-- Verifies the whole chain; returns the first broken seq or NULL if intact.
CREATE FUNCTION audit_events_verify() RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE r record; prev text := repeat('0', 64); h text;
BEGIN
  FOR r IN SELECT * FROM audit_events ORDER BY seq LOOP
    h := encode(digest(prev || '|' || r.occurred_at::text || '|' || coalesce(r.actor_id::text,'') || '|' || r.action || '|' ||
      r.entity_type || '|' || coalesce(r.entity_id,'') || '|' || r.details::text, 'sha256'), 'hex');
    IF r.prev_hash <> prev OR r.hash <> h THEN RETURN r.seq; END IF;
    prev := r.hash;
  END LOOP;
  RETURN NULL;
END $$;
COMMIT;
