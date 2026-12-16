// Creates demo accounts so the web app can be reviewed with real data. Development only; safe to run repeatedly.
import pg from 'pg';
import { hashPasswordAsync } from '../../backend/identity/src/password.ts';
import { loadDevEnv } from './env.ts';

loadDevEnv();
const PASSWORD = 'Demo-Password-123';
const client = new pg.Client(); await client.connect();
try {
  const hash = await hashPasswordAsync(PASSWORD);
  async function user(email: string, username: string, name: string, opts: { verified: boolean; admin?: boolean }) {
    const ex = (await client.query('SELECT id FROM users WHERE lower(email) = $1', [email])).rows[0];
    if (ex) return ex.id as string;
    await client.query('BEGIN');
    const id = (await client.query(`INSERT INTO users(email, password_hash, email_verified_at) VALUES ($1,$2,$3) RETURNING id`, [email, hash, opts.verified ? new Date() : null])).rows[0].id as string;
    await client.query(`INSERT INTO user_profiles(user_id, username, display_name, visibility) VALUES ($1,$2,$3,'public')`, [id, username, name]);
    await client.query(`INSERT INTO user_roles(user_id, role_code) VALUES ($1,'player')`, [id]);
    if (opts.admin) await client.query(`INSERT INTO user_roles(user_id, role_code) VALUES ($1,'platform_admin')`, [id]);
    await client.query('COMMIT');
    return id;
  }
  const demo = await user('demo@example.com', 'demo_organiser', 'Demo Organiser', { verified: true });
  await user('player@example.com', 'demo_player', 'Demo Player', { verified: true });
  await user('newcomer@example.com', 'demo_newcomer', 'Demo Newcomer (email not verified)', { verified: false });
  await user('admin@example.com', 'demo_admin', 'Demo Admin', { verified: true, admin: true });
  const hasOrg = (await client.query(`SELECT 1 FROM organisations WHERE lower(name) = 'demo chess club'`)).rowCount;
  if (!hasOrg) {
    await client.query('BEGIN');
    const org = (await client.query(`INSERT INTO organisations(name, kind, country_code, created_by) VALUES ('Demo Chess Club','club','UG',$1) RETURNING id`, [demo])).rows[0].id as string;
    await client.query('INSERT INTO organisation_members(organisation_id, user_id) VALUES ($1,$2)', [org, demo]);
    await client.query(`INSERT INTO user_roles(user_id, role_code, scope_id, granted_by) VALUES ($1,'organiser',$2,$1)`, [demo, org]);
    await client.query('COMMIT');
  }
  console.log(`Demo accounts ready (all use the password ${PASSWORD}):
  demo@example.com        organiser of "Demo Chess Club", email verified
  player@example.com      ordinary player, email verified
  newcomer@example.com    email NOT verified (see the verification prompts)
  admin@example.com       platform administrator`);
} finally { await client.end(); }
