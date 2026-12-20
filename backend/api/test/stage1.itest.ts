// Stage 1 completion: administrators (two-factor required), guardian consent, data export and deletion, key rotation, retention cleanup.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createApp } from '../src/app.ts';
import { configFromEnv } from '../src/config.ts';
import { base32Decode, hotp } from '../../identity/src/totp.ts';
import { parseKeyring } from '../../identity/src/secretbox.ts';

const PW = 'correct-horse-battery';
const K1 = Buffer.alloc(32, 21).toString('base64'), K2 = Buffer.alloc(32, 22).toString('base64');
let base = ''; let close: () => Promise<void>; let db: pg.Pool;
const uniq = () => randomUUID().replace(/-/g, '').slice(0, 10);
let ipN = 1; const ip = () => `10.4.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`;
const counter = () => Math.floor(Date.now() / 30000);

async function call(method: string, path: string, o: { body?: unknown; token?: string; url?: string } = {}) {
  const headers: Record<string, string> = { 'x-forwarded-for': ip() };
  if (o.token) headers.authorization = `Bearer ${o.token}`; if (o.body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch((o.url ?? base) + path, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  const t = await r.text(); let json: any = null; try { json = t ? JSON.parse(t) : null; } catch { /* */ }
  return { status: r.status, json, headers: r.headers, text: t };
}
async function signUp(over: Record<string, unknown> = {}) {
  const u = uniq(); const body = { email: `u${u}@example.com`, password: PW, username: `user_${u}`, displayName: `User ${u}`, ...over };
  const r = await call('POST', '/api/v1/auth/register', { body }); assert.equal(r.status, 201, JSON.stringify(r.json));
  return { body, email: body.email as string, username: body.username as string, id: r.json.user.id as string, token: r.json.token as string };
}
const lastToken = async (email: string, template = 'verify_email') => (await db.query(`SELECT payload->>'token' t FROM email_outbox WHERE to_email = $1 AND template = $2 ORDER BY id DESC LIMIT 1`, [email, template])).rows[0]?.t as string;
async function verified(over: Record<string, unknown> = {}) { const u = await signUp(over); assert.equal((await call('POST', '/api/v1/auth/verify-email', { body: { token: await lastToken(u.email) } })).status, 204); return u; }
/** Turns two-factor on through the real API and returns the authenticator secret. */
async function enableMfa(u: { token: string }, url?: string) {
  const s = await call('POST', '/api/v1/auth/mfa/setup', { token: u.token, url }); assert.equal(s.status, 200, JSON.stringify(s.json));
  const secret = base32Decode(s.json.secret);
  const c = await call('POST', '/api/v1/auth/mfa/confirm', { token: u.token, url, body: { code: hotp(secret, counter()) } }); assert.equal(c.status, 200, JSON.stringify(c.json));
  return { secret, recoveryCodes: c.json.recoveryCodes as string[] };
}
async function admin(withMfa = true) { const u = await verified(); await db.query(`INSERT INTO user_roles(user_id, role_code) VALUES ($1,'platform_admin')`, [u.id]); if (withMfa) await db.query(`INSERT INTO user_mfa(user_id, secret_enc, confirmed_at) VALUES ($1,'v1:test', now())`, [u.id]); return u; }
const org = async (u: { token: string }) => (await call('POST', '/api/v1/organisations', { token: u.token, body: { name: `Org ${uniq()}`, kind: 'club' } })).json.id as string;
const script = (file: string, env: Record<string, string | undefined>, args: string[] = []) => spawnSync('node', [file, ...args], { env: { ...process.env, ...env } as NodeJS.ProcessEnv, encoding: 'utf8' });

before(async () => {
  const a = await createApp({ ...configFromEnv(), trustProxy: true, registerMaxPerIp: 1000, orgCreateMaxPerDay: 1000, resendMaxPerHour: 3, mfaKey: Buffer.from(K1, 'base64') });
  await a.app.listen(0, '127.0.0.1'); base = `http://127.0.0.1:${(a.app.getHttpServer().address() as AddressInfo).port}`;
  db = a.pool; close = async () => { await a.app.close(); await a.pool.end(); };
});
after(async () => { await close(); });

test('administrator tools: anonymous 401, ordinary user 403, admin without two-factor 403 "mfa_required", admin with two-factor allowed', async () => {
  assert.equal((await call('GET', '/api/v1/admin/users')).status, 401);
  const plain = await verified();
  assert.equal((await call('GET', '/api/v1/admin/users', { token: plain.token })).json.error.code, 'forbidden');
  const noMfa = await admin(false);
  const r = await call('GET', '/api/v1/admin/users', { token: noMfa.token }); assert.equal(r.status, 403); assert.equal(r.json.error.code, 'mfa_required');
  assert.equal((await call('GET', '/api/v1/admin/audit', { token: noMfa.token })).json.error.code, 'mfa_required');
  assert.equal((await call('POST', `/api/v1/users/${plain.id}/roles`, { token: noMfa.token, body: { role: 'coach' } })).status, 403, 'the same inert power elsewhere');
  await enableMfa(noMfa);   // the real enrolment path: now the powers switch on without signing in again
  assert.equal((await call('GET', '/api/v1/admin/users', { token: noMfa.token })).status, 200);
});

test('admin user list: search by name/email prefix, status filter, paging, and it shows what an administrator needs', async () => {
  const a = await admin(); const tag = uniq(); const names: string[] = [];
  for (let i = 0; i < 3; i++) { const u = await signUp({ username: `srch${tag}_${i}`, displayName: `Searchable ${tag} ${i}` }); names.push(u.username); }
  const r = await call('GET', `/api/v1/admin/users?q=srch${tag}&limit=2`, { token: a.token });
  assert.equal(r.status, 200); assert.equal(r.json.items.length, 2); assert.ok(r.json.nextCursor);
  const p2 = await call('GET', `/api/v1/admin/users?q=srch${tag}&limit=2&cursor=${r.json.nextCursor}`, { token: a.token });
  const all = [...r.json.items, ...p2.json.items].map((x: any) => x.username); assert.deepEqual([...all].sort(), [...names].sort()); assert.equal(p2.json.nextCursor, null);
  assert.ok(['email', 'status', 'emailVerified', 'mfaEnabled', 'guardianConsent', 'roles'].every((k) => k in r.json.items[0]));
  assert.equal((await call('GET', `/api/v1/admin/users?q=${names[0].toUpperCase()}`, { token: a.token })).json.items.length, 1, 'case-insensitive');
  assert.equal((await call('GET', `/api/v1/admin/users?q=srch${tag}&status=suspended`, { token: a.token })).json.items.length, 0);
  assert.equal((await call('GET', `/api/v1/admin/users?q=%25`, { token: a.token })).json.items.length, 0, 'wildcards are not interpreted');
  for (const q of ['status=weird', 'limit=0', 'cursor=x']) assert.equal((await call('GET', `/api/v1/admin/users?${q}`, { token: a.token })).status, 400, q);
});

test('suspend and reactivate: reason required, sessions die at once, sign-in blocked then restored, cannot suspend yourself, all audited', async () => {
  const a = await admin(); const u = await signUp();
  assert.equal((await call('POST', `/api/v1/admin/users/${u.id}/suspend`, { token: a.token, body: {} })).status, 400);
  assert.equal((await call('POST', `/api/v1/admin/users/${a.id}/suspend`, { token: a.token, body: { reason: 'oops' } })).json.error.code, 'cannot_suspend_self');
  assert.equal((await call('POST', `/api/v1/admin/users/${u.id}/suspend`, { token: a.token, body: { reason: 'spam account' } })).status, 204);
  assert.equal((await call('GET', '/api/v1/users/me', { token: u.token })).status, 401, 'existing session ended');
  assert.equal((await call('POST', '/api/v1/auth/login', { body: { email: u.email, password: PW } })).json.error.code, 'account_unavailable');
  assert.equal((await call('POST', `/api/v1/admin/users/${u.id}/suspend`, { token: a.token, body: { reason: 'again' } })).json.error.code, 'already_suspended');
  const listed = (await call('GET', `/api/v1/admin/users?q=${u.username}`, { token: a.token })).json.items[0]; assert.equal(listed.status, 'suspended'); assert.equal(listed.suspendedReason, 'spam account');
  assert.equal((await call('POST', `/api/v1/admin/users/${u.id}/reactivate`, { token: a.token })).status, 204);
  assert.equal((await call('POST', '/api/v1/auth/login', { body: { email: u.email, password: PW } })).status, 200);
  assert.equal((await call('POST', `/api/v1/admin/users/${u.id}/reactivate`, { token: a.token })).json.error.code, 'not_suspended');
  assert.equal((await call('POST', `/api/v1/admin/users/${randomUUID()}/suspend`, { token: a.token, body: { reason: 'x y z' } })).status, 404);
  const acts = (await db.query(`SELECT action FROM audit_events WHERE entity_id = $1 AND actor_id = $2`, [u.id, a.id])).rows.map((r) => r.action); assert.deepEqual(acts, ['admin.suspend', 'admin.reactivate']);
});

test('audit log and organisation list: admin only, filterable, paged', async () => {
  const a = await admin(); const owner = await verified(); const oname = `AuditOrg ${uniq()}`; const o = (await call('POST', '/api/v1/organisations', { token: owner.token, body: { name: oname, kind: 'club' } })).json.id as string;
  const log = await call('GET', '/api/v1/admin/audit?limit=5', { token: a.token });
  assert.equal(log.status, 200); assert.equal(log.json.items.length, 5); assert.ok(log.json.nextBefore); assert.ok(log.json.items[0].seq > log.json.items[1].seq, 'newest first');
  assert.ok(!('details' in log.json.items[0]), 'details (hashes) are not exposed here');
  const older = await call('GET', `/api/v1/admin/audit?limit=5&before=${log.json.nextBefore}`, { token: a.token }); assert.ok(older.json.items.every((x: any) => x.seq < log.json.nextBefore));
  const only = await call('GET', '/api/v1/admin/audit?action=org.create&limit=200', { token: a.token }); assert.ok(only.json.items.length >= 1 && only.json.items.every((x: any) => x.action === 'org.create'));
  assert.equal((await call('GET', '/api/v1/admin/audit?action=DROP%20TABLE', { token: a.token })).status, 400);
  assert.equal((await call('GET', '/api/v1/admin/audit', { token: owner.token })).json.error.code, 'forbidden');
  const orgs = await call('GET', `/api/v1/admin/organisations?verified=false&q=${encodeURIComponent(oname.toLowerCase())}`, { token: a.token });
  assert.ok(orgs.json.items.some((x: any) => x.id === o && x.verified === false && x.memberCount === 1));
  assert.equal((await call('POST', `/api/v1/organisations/${o}/verify`, { token: a.token })).status, 200);
  assert.ok(!(await call('GET', `/api/v1/admin/organisations?verified=false&q=${encodeURIComponent(oname)}`, { token: a.token })).json.items.some((x: any) => x.id === o));
  assert.equal((await call('GET', '/api/v1/admin/organisations?verified=maybe', { token: a.token })).status, 400);
});

test('guardian consent: minors must give a guardian email; the guardian approves or declines by emailed link; each link works once', async () => {
  const bad = await call('POST', '/api/v1/auth/register', { body: { email: `k${uniq()}@example.com`, password: PW, username: `kid_${uniq()}`, displayName: 'Kid', dateOfBirth: '2012-05-01' } });
  assert.equal(bad.status, 400); assert.ok(bad.json.error.fields.guardianEmail);
  const gmail = `parent${uniq()}@example.com`;
  const kid = await signUp({ displayName: 'Young Ann', dateOfBirth: '2012-05-01', guardianEmail: gmail });
  const me = await call('GET', '/api/v1/users/me', { token: kid.token }); assert.equal(me.json.guardianConsent, 'pending');
  const row = (await db.query(`SELECT payload FROM email_outbox WHERE to_email = $1 AND template = 'guardian_consent'`, [gmail])).rows; assert.equal(row.length, 1); assert.equal(row[0].payload.childName, 'Young Ann');
  const token = row[0].payload.token as string;
  const look = await call('POST', '/api/v1/guardian-consent/lookup', { body: { token } }); assert.deepEqual(look.json, { childDisplayName: 'Young Ann' });
  assert.equal((await call('POST', '/api/v1/guardian-consent/lookup', { body: { token: 'A'.repeat(43) } })).json.error.code, 'invalid_token');
  assert.equal((await call('PATCH', '/api/v1/users/me', { token: kid.token, body: { visibility: 'public' } })).json.error.code, 'guardian_consent_required', 'profile stays private until approval');
  assert.equal((await call('PATCH', '/api/v1/users/me', { token: kid.token, body: { visibility: 'private', city: 'Kampala' } })).status, 200);
  assert.equal((await call('POST', '/api/v1/guardian-consent/decision', { body: { token, decision: 'approve' } })).status, 204);
  assert.equal((await call('GET', '/api/v1/users/me', { token: kid.token })).json.guardianConsent, 'granted');
  assert.equal((await call('PATCH', '/api/v1/users/me', { token: kid.token, body: { visibility: 'public' } })).status, 200, 'allowed after approval');
  assert.equal((await call('POST', '/api/v1/guardian-consent/decision', { body: { token, decision: 'decline' } })).json.error.code, 'invalid_token', 'a link works once');
  assert.equal((await db.query(`SELECT count(*)::int n FROM audit_events WHERE action = 'guardian.consent_granted' AND entity_id = $1`, [kid.id])).rows[0].n, 1);
});

test('guardian declines: the account is suspended, sessions end, sign-in is blocked, and an administrator cannot override it', async () => {
  const gmail = `parent${uniq()}@example.com`; const kid = await signUp({ dateOfBirth: '2011-01-01', guardianEmail: gmail });
  const token = await lastToken(gmail, 'guardian_consent');
  assert.equal((await call('POST', '/api/v1/guardian-consent/decision', { body: { token, decision: 'decline' } })).status, 204);
  assert.equal((await call('GET', '/api/v1/users/me', { token: kid.token })).status, 401);
  assert.equal((await call('POST', '/api/v1/auth/login', { body: { email: kid.email, password: PW } })).json.error.code, 'account_unavailable');
  const a = await admin(); const r = await call('POST', `/api/v1/admin/users/${kid.id}/reactivate`, { token: a.token }); assert.equal(r.json.error.code, 'guardian_declined');
});

test('guardian links expire after 7 days; resending replaces the old link, is limited, and only applies while consent is pending', async () => {
  const gmail = `parent${uniq()}@example.com`; const kid = await signUp({ dateOfBirth: '2012-02-02', guardianEmail: gmail });
  const first = await lastToken(gmail, 'guardian_consent');
  assert.equal((await call('POST', '/api/v1/users/me/guardian-consent/resend', { token: kid.token })).status, 204);
  const second = await lastToken(gmail, 'guardian_consent'); assert.notEqual(first, second);
  assert.equal((await call('POST', '/api/v1/guardian-consent/lookup', { body: { token: first } })).json.error.code, 'invalid_token', 'the old link is dead');
  await db.query(`UPDATE guardian_consent_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1 AND invalidated_at IS NULL`, [kid.id]);
  assert.equal((await call('POST', '/api/v1/guardian-consent/decision', { body: { token: second, decision: 'approve' } })).json.error.code, 'invalid_token', 'expired');
  await call('POST', '/api/v1/users/me/guardian-consent/resend', { token: kid.token }); await call('POST', '/api/v1/users/me/guardian-consent/resend', { token: kid.token });
  const limited = await call('POST', '/api/v1/users/me/guardian-consent/resend', { token: kid.token }); assert.equal(limited.status, 429);
  const adult = await signUp({ dateOfBirth: '1990-01-01', guardianEmail: 'ignored@example.com' });
  assert.equal((await call('POST', '/api/v1/users/me/guardian-consent/resend', { token: adult.token })).json.error.code, 'no_consent_pending');
  assert.equal((await db.query('SELECT guardian_email FROM users WHERE id = $1', [adult.id])).rows[0].guardian_email, null, 'an adult\'s guardian email is never stored');
  assert.equal((await db.query(`SELECT count(*)::int n FROM email_outbox WHERE to_email = 'ignored@example.com'`)).rows[0].n, 0);
});

test('data export: your own data only, no secrets, requires sign-in', async () => {
  assert.equal((await call('GET', '/api/v1/users/me/export')).status, 401);
  const u = await verified(); const other = await verified(); await call('PATCH', '/api/v1/users/me', { token: u.token, body: { city: 'Gulu', bio: 'hello' } }); await org(u);
  const r = await call('GET', '/api/v1/users/me/export', { token: u.token }); assert.equal(r.status, 200);
  assert.equal(r.json.account.email, u.email); assert.equal(r.json.profile.city, 'Gulu'); assert.equal(r.json.organisationMemberships.length, 1); assert.ok(r.json.roles.length >= 2);
  assert.ok(r.json.activityLog.some((x: any) => x.action === 'user.register')); assert.ok(r.json.sessions.length >= 1);
  assert.ok(!/password_hash|token_hash|secret_enc|code_hash|\$scrypt|scrypt\$/.test(r.text), 'no secret material');
  assert.ok(!r.text.includes(other.email) && !r.text.includes(other.id), 'nothing about anyone else');
});

test('account deletion: password (and second factor) required; erases identity, ends access, keeps the audit trail, frees the username and email', async () => {
  const u = await verified({ displayName: 'Leaving Person' }); const mate = await verified();
  const oid = await org(mate); await call('POST', `/api/v1/organisations/${oid}/members`, { token: mate.token, body: { username: u.username } });
  await call('PATCH', '/api/v1/users/me', { token: u.token, body: { bio: 'secret bio', city: 'Mbale', visibility: 'public' } });
  const m = await enableMfa(u);
  assert.equal((await call('DELETE', '/api/v1/users/me', { token: u.token, body: { password: 'wrong-password-1' } })).json.error.code, 'invalid_credentials');
  assert.equal((await call('DELETE', '/api/v1/users/me', { token: u.token, body: { password: PW } })).status, 400, 'second factor needed when two-factor is on');
  assert.equal((await call('DELETE', '/api/v1/users/me', { token: u.token, body: { password: PW, code: '000000' } })).json.error.code, 'invalid_code');
  assert.equal((await call('DELETE', '/api/v1/users/me', { token: u.token, body: { password: PW, recoveryCode: m.recoveryCodes[0] } })).status, 204);
  assert.equal((await call('GET', '/api/v1/users/me', { token: u.token })).status, 401);
  assert.equal((await call('POST', '/api/v1/auth/login', { body: { email: u.email, password: PW } })).status, 401, 'the old email no longer exists');
  const row = (await db.query(`SELECT u.status, u.email, u.deleted_at, u.date_of_birth, p.username, p.display_name, p.bio, p.city, p.visibility FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = $1`, [u.id])).rows[0];
  assert.equal(row.status, 'deleted'); assert.match(row.email, /^deleted\+[0-9a-f]{10}@invalid$/); assert.notEqual(row.deleted_at, null); assert.equal(row.display_name, 'Deleted user'); assert.match(row.username, /^deleted_/); assert.equal(row.bio, null); assert.equal(row.city, null); assert.equal(row.visibility, 'private');
  for (const t of ['user_mfa', 'mfa_recovery_codes', 'username_history']) assert.equal((await db.query(`SELECT count(*)::int n FROM ${t} WHERE user_id = $1`, [u.id])).rows[0].n, 0, t);
  assert.equal((await db.query('SELECT count(*)::int n FROM organisation_members WHERE user_id = $1 AND left_at IS NULL', [u.id])).rows[0].n, 0);
  assert.equal((await db.query('SELECT count(*)::int n FROM user_roles WHERE user_id = $1 AND revoked_at IS NULL', [u.id])).rows[0].n, 0);
  assert.equal((await call('GET', `/api/v1/users/${u.id}`)).status, 404);
  assert.ok((await db.query(`SELECT 1 FROM audit_events WHERE entity_id = $1 AND action = 'user.deleted'`, [u.id])).rowCount === 1 && (await db.query(`SELECT count(*)::int n FROM audit_events WHERE actor_id = $1`, [u.id])).rows[0].n >= 3, 'the audit trail stays');
  assert.equal((await db.query('SELECT audit_events_verify() v')).rows[0].v, null);
  assert.equal((await signUpWith({ email: u.email, username: u.username })).status, 201, 'email and username can be reused by someone else');
  assert.equal((await db.query('SELECT count(*)::int n FROM users WHERE id = $1', [u.id])).rows[0].n, 1, 'the row remains so history stays intact');
});
const signUpWith = (o: { email: string; username: string }) => call('POST', '/api/v1/auth/register', { body: { email: o.email, password: PW, username: o.username, displayName: 'New Owner' } });

test('deletion is refused for the only organiser of an organisation and for the only administrator; unsent mail to the person is purged', async () => {
  const owner = await verified(); await org(owner);
  assert.equal((await call('DELETE', '/api/v1/users/me', { token: owner.token, body: { password: PW } })).json.error.code, 'last_organiser');
  assert.equal((await call('GET', '/api/v1/users/me', { token: owner.token })).status, 200, 'nothing was changed');
  await db.query(`UPDATE user_roles SET revoked_at = now() WHERE role_code = 'platform_admin' AND revoked_at IS NULL`);   // make this the only administrator
  const sole = await admin(false); assert.equal((await call('DELETE', '/api/v1/users/me', { token: sole.token, body: { password: PW } })).json.error.code, 'last_admin');
  const u = await signUp(); assert.ok(await lastToken(u.email));
  assert.equal((await call('DELETE', '/api/v1/users/me', { token: u.token, body: { password: PW } })).status, 204);
  assert.equal((await db.query(`SELECT count(*)::int n FROM email_outbox WHERE lower(to_email) = lower($1) AND sent_at IS NULL AND failed_at IS NULL`, [u.email])).rows[0].n, 0, 'queued mail to the old address is cancelled');
});

test('rotating the encryption key: old secrets are re-encrypted, still work, dry runs change nothing, a missing old key is reported', async () => {
  await db.query(`DELETE FROM user_mfa`);   // other tests wrote secrets with other keys (and dummy ones); the script rightly reports those as unreadable, so start clean
  const u = await verified(); const m = await enableMfa(u);   // encrypted with key v1
  const rows = async () => (await db.query('SELECT secret_enc FROM user_mfa WHERE user_id = $1', [u.id])).rows[0].secret_enc as string;
  assert.ok((await rows()).startsWith('v1:'));
  const both = { ARENA_MFA_KEYS: `v2:${K2},v1:${K1}`, ARENA_MFA_KEY: undefined, NODE_ENV: 'test' };
  const dry = script('scripts/admin/rotate-mfa-key.ts', both, ['--dry-run']); assert.equal(dry.status, 0, dry.stderr); assert.match(dry.stdout, /would re-encrypt [1-9]\d* secret/); assert.ok((await rows()).startsWith('v1:'), 'dry run changed nothing');
  const run = script('scripts/admin/rotate-mfa-key.ts', both); assert.equal(run.status, 0, run.stderr + run.stdout); assert.ok((await rows()).startsWith('v2:'));
  assert.ok(!run.stdout.includes(m.secret.toString('base64')) && !run.stdout.includes('v2:'), 'the script prints no secrets');
  assert.match(script('scripts/admin/rotate-mfa-key.ts', both).stdout, /re-encrypted 0 secret/, 'idempotent');
  // a server that only knows the NEW key can still verify the user's codes after rotation
  const ring = parseKeyring(`v2:${K2}`, undefined)!;
  const B = await createApp({ ...configFromEnv(), trustProxy: true, registerMaxPerIp: 1000, mfaKey: ring.current.key, mfaKeyring: ring }, db);
  await B.app.listen(0, '127.0.0.1'); const bBase = `http://127.0.0.1:${(B.app.getHttpServer().address() as AddressInfo).port}`;
  try {
    const step1 = await call('POST', '/api/v1/auth/login', { url: bBase, body: { email: u.email, password: PW } }); assert.equal(step1.json.mfaRequired, true);
    const ok = await call('POST', '/api/v1/auth/mfa/verify', { url: bBase, body: { mfaToken: step1.json.mfaToken, code: hotp(m.secret, counter() + 1) } }); assert.equal(ok.status, 200, JSON.stringify(ok.json));
  } finally { await B.app.close(); }
  // an old-key row with the old key removed from the list is reported, not silently skipped
  const v = await verified(); await enableMfa(v);
  const lost = script('scripts/admin/rotate-mfa-key.ts', { ARENA_MFA_KEYS: `v3:${Buffer.alloc(32, 23).toString('base64')},v2:${K2}`, ARENA_MFA_KEY: undefined, NODE_ENV: 'test' });
  assert.equal(lost.status, 1); assert.match(lost.stdout, /[1-9]\d* unreadable/);
});

test('retention cleanup removes only old data, and a dry run changes nothing', async () => {
  const u = await signUp(); const tag = uniq();
  await db.query(`INSERT INTO email_verification_tokens(user_id, email, token_hash, expires_at, used_at, created_at) VALUES ($1,'a@b.co',$2, now() - interval '40 days', now() - interval '40 days', now() - interval '40 days'), ($1,'a@b.co',$3, now() + interval '1 day', NULL, now())`, [u.id, `old_${tag}`, `new_${tag}`]);
  await db.query(`INSERT INTO email_outbox(to_email, template, payload, sent_at) VALUES ('old@example.com','verify_email','{}', now() - interval '40 days'), ('new@example.com','verify_email','{}', now())`);
  await db.query(`INSERT INTO mfa_challenges(user_id, token_hash, expires_at, created_at) VALUES ($1,$2, now(), now() - interval '2 days'), ($1,$3, now() + interval '5 minutes', now())`, [u.id, `oc_${tag}`, `nc_${tag}`]);
  const count = async (sql: string) => (await db.query(sql)).rows[0].n as number;
  const before = { tok: await count(`SELECT count(*)::int n FROM email_verification_tokens WHERE token_hash LIKE '%_${tag}'`), mail: await count(`SELECT count(*)::int n FROM email_outbox WHERE to_email IN ('old@example.com','new@example.com')`), ch: await count(`SELECT count(*)::int n FROM mfa_challenges WHERE token_hash LIKE '%c_${tag}'`) };
  assert.deepEqual(before, { tok: 2, mail: 2, ch: 2 });
  const dry = script('scripts/maintenance/cleanup.ts', { NODE_ENV: 'test' }, ['--dry-run']); assert.equal(dry.status, 0, dry.stderr); assert.match(dry.stdout, /would delete [1-9]\d* verification tokens/);
  assert.equal(await count(`SELECT count(*)::int n FROM email_verification_tokens WHERE token_hash LIKE '%_${tag}'`), 2, 'dry run deletes nothing');
  const run = script('scripts/maintenance/cleanup.ts', { NODE_ENV: 'test' }); assert.equal(run.status, 0, run.stderr);
  assert.equal(await count(`SELECT count(*)::int n FROM email_verification_tokens WHERE token_hash = 'old_${tag}'`), 0); assert.equal(await count(`SELECT count(*)::int n FROM email_verification_tokens WHERE token_hash = 'new_${tag}'`), 1);
  assert.equal(await count(`SELECT count(*)::int n FROM email_outbox WHERE to_email = 'old@example.com'`), 0); assert.equal(await count(`SELECT count(*)::int n FROM email_outbox WHERE to_email = 'new@example.com'`), 1);
  assert.equal(await count(`SELECT count(*)::int n FROM mfa_challenges WHERE token_hash = 'oc_${tag}'`), 0); assert.equal(await count(`SELECT count(*)::int n FROM mfa_challenges WHERE token_hash = 'nc_${tag}'`), 1);
});

test('first administrator bootstrap: created with a verified email, tools stay locked until two-factor is enrolled, then work', async () => {
  const u = uniq(); const env = { ARENA_ADMIN_EMAIL: `root${u}@example.com`, ARENA_ADMIN_USERNAME: `root_${u}`, ARENA_ADMIN_PASSWORD: 'a-very-long-admin-passphrase', NODE_ENV: 'test' };
  const made = script('scripts/admin/create-admin.ts', env); assert.equal(made.status, 0, made.stderr); assert.match(made.stdout, /two-factor/i);
  const login = await call('POST', '/api/v1/auth/login', { body: { email: env.ARENA_ADMIN_EMAIL, password: env.ARENA_ADMIN_PASSWORD } }); assert.equal(login.status, 200);
  assert.equal(login.json.user.emailVerified, true);
  const t = login.json.token as string;
  assert.equal((await call('GET', '/api/v1/admin/users', { token: t })).json.error.code, 'mfa_required');
  await enableMfa({ token: t });
  assert.equal((await call('GET', '/api/v1/admin/users?q=root_', { token: t })).status, 200);
});
