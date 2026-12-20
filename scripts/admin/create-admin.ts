// Creates the first platform administrator. Credentials come from environment variables (never command-line arguments, which show in process lists):
//   ARENA_ADMIN_EMAIL, ARENA_ADMIN_USERNAME, ARENA_ADMIN_DISPLAY_NAME (optional), ARENA_ADMIN_PASSWORD  (+ the usual PG* connection variables)
// Refuses to run if the email or username already exists. The action is written to the audit trail.
import pg from 'pg';
import { hashPasswordAsync } from '../../backend/identity/src/password.ts';
import { audit } from '../../backend/api/src/audit.ts';

const email = process.env.ARENA_ADMIN_EMAIL?.trim().toLowerCase();
const username = process.env.ARENA_ADMIN_USERNAME?.trim();
const password = process.env.ARENA_ADMIN_PASSWORD;
const displayName = process.env.ARENA_ADMIN_DISPLAY_NAME?.trim() || username;
if (!email || !username || !password) { console.error('Set ARENA_ADMIN_EMAIL, ARENA_ADMIN_USERNAME and ARENA_ADMIN_PASSWORD.'); process.exit(2); }
if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { console.error('ARENA_ADMIN_EMAIL is not a valid email address.'); process.exit(2); }
if (!/^[A-Za-z0-9_]{3,30}$/.test(username)) { console.error('ARENA_ADMIN_USERNAME must be 3-30 letters, digits or underscores.'); process.exit(2); }
if (password.length < 12) { console.error('Use an administrator password of at least 12 characters.'); process.exit(2); }

const hash = await hashPasswordAsync(password);
const c = new pg.Client(); await c.connect();
try {
  await c.query('BEGIN');
  const u = await c.query(`INSERT INTO users(email, password_hash, email_verified_at) VALUES ($1,$2, now()) RETURNING id`   /* the operator running this script vouches for the address; two-factor can then be set up at first sign-in */, [email, hash]);
  const id: string = u.rows[0].id;
  await c.query(`INSERT INTO user_profiles(user_id, username, display_name) VALUES ($1,$2,$3)`, [id, username, displayName]);
  await c.query(`INSERT INTO user_roles(user_id, role_code) VALUES ($1,'player'), ($1,'platform_admin')`, [id]);
  await audit(c, { actorId: id, action: 'admin.bootstrap', entityType: 'user', entityId: id, details: { via: 'scripts/admin/create-admin.ts' } });
  await c.query('COMMIT');
  console.log(`Created platform administrator ${username} (${id}).\nAdministrator tools stay locked until you turn on two-factor authentication (sign in, then Security).`);
} catch (e: any) {
  await c.query('ROLLBACK').catch(() => {});
  if (e?.code === '23505') { console.error('That email or username already exists; nothing was changed.'); process.exit(1); }
  throw e;
} finally { await c.end(); }
