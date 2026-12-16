// Sends queued emails. Run alongside the API:   npm run mail:worker      (or once: npm run mail:worker -- --once)
// Settings (environment): ARENA_SMTP_HOST, ARENA_SMTP_PORT (587), ARENA_SMTP_USER, ARENA_SMTP_PASS, ARENA_SMTP_SECURE (1 for port 465),
// ARENA_MAIL_FROM, ARENA_PUBLIC_URL (the web address used in links), ARENA_MAIL_POLL_SEC (5), plus the usual PG* database variables.
import pg from 'pg';
import { createTransport, defaultMailConfig, processOutbox } from '../../backend/mail/src/worker.ts';
import { loadDevEnv } from '../dev/env.ts';

if (process.env.NODE_ENV !== 'production') loadDevEnv();
if (!process.env.ARENA_SMTP_HOST) { console.error('ARENA_SMTP_HOST is not set. Set the SMTP settings listed at the top of scripts/mail/worker.ts, or use "npm run dev:mail" to read emails locally.'); process.exit(2); }
const pool = new pg.Pool({ max: 2 }); const transport = createTransport(); const cfg = defaultMailConfig();
const once = process.argv.includes('--once'); const every = Number(process.env.ARENA_MAIL_POLL_SEC ?? 5) * 1000;
let stop = false; process.on('SIGINT', () => { stop = true; }); process.on('SIGTERM', () => { stop = true; });
do {
  try { const r = await processOutbox(pool, transport, cfg); if (r.sent || r.retrying || r.failed) console.log(`mail: sent ${r.sent}, will retry ${r.retrying}, gave up ${r.failed}`); }
  catch (e: any) { console.error('mail worker error:', e.message); }
  if (!once && !stop) await new Promise((res) => setTimeout(res, every));
} while (!once && !stop);
await pool.end();
