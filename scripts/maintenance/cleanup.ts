// Deletes data that is no longer needed (retention). Run daily:   npm run maintenance:cleanup      (preview first with -- --dry-run)
//   used/expired verification and guardian tokens after 30 days, sign-in challenges and idempotency keys after 1 day,
//   expired/revoked sessions after 30 days, sent emails after 30 days, failed emails after 90 days.
import pg from 'pg';
import { loadDevEnv } from '../dev/env.ts';

if (process.env.NODE_ENV !== 'production') loadDevEnv();
const dry = process.argv.includes('--dry-run');
const rules: [string, string, string][] = [
  ['email_verification_tokens', 'verification tokens', `(used_at IS NOT NULL OR invalidated_at IS NOT NULL OR expires_at < now()) AND created_at < now() - interval '30 days'`],
  ['guardian_consent_tokens', 'guardian tokens', `(used_at IS NOT NULL OR invalidated_at IS NOT NULL OR expires_at < now()) AND created_at < now() - interval '30 days'`],
  ['mfa_challenges', 'sign-in challenges', `created_at < now() - interval '1 day'`],
  ['idempotency_keys', 'idempotency keys', `created_at < now() - interval '1 day'`],
  ['user_sessions', 'old sessions', `(expires_at < now() - interval '30 days') OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days')`],
  ['email_outbox', 'sent emails', `sent_at IS NOT NULL AND sent_at < now() - interval '30 days'`],
  ['email_outbox', 'failed emails', `failed_at IS NOT NULL AND failed_at < now() - interval '90 days'`],
];
const client = new pg.Client(); await client.connect();
try {
  for (const [table, label, where] of rules) {
    const r = dry ? await client.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`) : await client.query(`WITH d AS (DELETE FROM ${table} WHERE ${where} RETURNING 1) SELECT count(*)::int AS n FROM d`);
    console.log(`${dry ? 'would delete' : 'deleted'} ${r.rows[0].n} ${label}`);
  }
} finally { await client.end(); }
