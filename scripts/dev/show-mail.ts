// No email provider is connected yet, so messages wait in the email_outbox table. This prints them with clickable links,
// so you can follow the "verify your email" flow by hand.   npm run dev:mail
import pg from 'pg';
import { loadDevEnv, WEB_URL } from './env.ts';

loadDevEnv();
const client = new pg.Client(); await client.connect();
try {
  const rows = (await client.query(`SELECT id, to_email, template, payload, created_at FROM email_outbox ORDER BY id DESC LIMIT $1`, [Number(process.argv[2] ?? 10)])).rows;
  if (!rows.length) console.log('No emails yet. Register an account in the web app, then run this again.');
  for (const r of rows) {
    console.log(`#${r.id}  to ${r.to_email}  (${r.created_at.toISOString()})`);
    if (r.template === 'verify_email') console.log(`   Verify your email: ${WEB_URL()}/verify-email?token=${r.payload.token}`);
  }
} finally { await client.end(); }
