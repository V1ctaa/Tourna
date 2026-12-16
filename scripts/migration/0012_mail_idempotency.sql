-- Stage 1 slice 7: mail delivery bookkeeping and idempotency keys. Blueprint refs: 33 (idempotency where appropriate), 35.
BEGIN;
ALTER TABLE email_outbox
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN last_error text,
  ADD COLUMN failed_at timestamptz,                 -- permanently undeliverable (attempts exhausted or invalid address)
  ADD CONSTRAINT email_outbox_final_state CHECK (sent_at IS NULL OR failed_at IS NULL);
CREATE INDEX email_outbox_pending_idx ON email_outbox (next_attempt_at, id) WHERE sent_at IS NULL AND failed_at IS NULL;

CREATE TABLE idempotency_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id),
  key          text NOT NULL CHECK (key ~ '^[A-Za-z0-9_-]{8,64}$'),
  request_hash text NOT NULL,                       -- SHA-256 of method + path + body
  status       integer,                             -- NULL while the first request is still running
  response     jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, key)
);
COMMIT;
