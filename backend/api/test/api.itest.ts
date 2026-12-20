// HTTP integration tests: the real NestJS app against a real PostgreSQL (migrations applied by scripts/test/db-api-test.sh).
// Named *.itest.ts so the plain `npm test` glob never loads them uncompiled.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import pg from 'pg';
import { createApp } from '../src/app.ts';
import { configFromEnv } from '../src/config.ts';

let base = ''; let close: () => Promise<void>; let db: pg.Pool;
const PW = 'correct-horse-battery';
const uniq = () => randomUUID().replace(/-/g, '').slice(0, 10);
let ipCounter = 1;
const freshIp = () => `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

async function api(method: string, path: string, opts: { body?: unknown; token?: string; ip?: string; raw?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { 'x-forwarded-for': opts.ip ?? freshIp(), ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined || opts.raw !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) });
  const text = await res.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, json, headers: res.headers, text };
}
async function signUp(over: Record<string, unknown> = {}) {
  const u = uniq();
  const body = { email: `u${u}@example.com`, password: PW, username: `user_${u}`, displayName: `User ${u}`, ...over };
  const r = await api('POST', '/api/v1/auth/register', { body });
  return { ...r, body, token: r.json?.token as string, id: r.json?.user?.id as string };
}
// Administrators must have two-factor enabled for their powers to work, so the helper gives the test admin a confirmed (dummy) second factor.
async function makeAdmin(userId: string) { await db.query(`INSERT INTO user_roles(user_id, role_code) VALUES ($1,'platform_admin')`, [userId]); await db.query(`INSERT INTO user_mfa(user_id, secret_enc, confirmed_at) VALUES ($1,'v1:test', now())`, [userId]); }
async function makeOrg() { return (await db.query(`INSERT INTO organisations(name, kind) VALUES ($1,'club') RETURNING id`, [`Org ${uniq()}`])).rows[0].id as string; }

before(async () => {
  const { app, pool } = await createApp({ ...configFromEnv(), trustProxy: true, loginMaxFailures: 5, loginIpMaxFailures: 1000, registerMaxPerIp: 1000 });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  db = pool; close = async () => { await app.close(); await pool.end(); };
});
after(async () => { await close(); });

test('register: 201, session token works, default role is player, no secrets in the response', async () => {
  const r = await signUp({ countryCode: 'ug' });
  assert.equal(r.status, 201);
  assert.ok(r.token && r.json.expiresAt);
  assert.equal(r.json.user.profile.countryCode, 'UG');
  assert.deepEqual(r.json.user.roles.map((x: any) => x.role), ['player']);
  assert.equal(r.json.user.profile.visibility, 'private', 'profiles are private by default');
  assert.ok(!/password|hash/i.test(r.text), 'no password material in the response');
  const me = await api('GET', '/api/v1/users/me', { token: r.token });
  assert.equal(me.status, 200); assert.equal(me.json.id, r.id);
});

test('register: validation lists every problem; unknown fields (role, status) are rejected', async () => {
  const r = await api('POST', '/api/v1/auth/register', { body: { email: 'bad', password: 'short', username: 'x', displayName: '', role: 'platform_admin' } });
  assert.equal(r.status, 400); assert.equal(r.json.error.code, 'validation_error');
  for (const f of ['email', 'password', 'username', 'displayName', 'role']) assert.ok(r.json.error.fields[f], f);
});

test('register: duplicate email (any case) and duplicate username give 409 without creating anything', async () => {
  const a = await signUp();
  const dupEmail = await api('POST', '/api/v1/auth/register', { body: { ...a.body, email: String(a.body.email).toUpperCase(), username: `other_${uniq()}` } });
  assert.equal(dupEmail.status, 409); assert.equal(dupEmail.json.error.code, 'email_taken');
  const dupName = await api('POST', '/api/v1/auth/register', { body: { ...a.body, email: `x${uniq()}@example.com`, username: String(a.body.username).toUpperCase() } });
  assert.equal(dupName.status, 409); assert.equal(dupName.json.error.code, 'username_taken');
  const n = await db.query('SELECT count(*)::int n FROM users WHERE lower(email) = $1', [String(a.body.email).toLowerCase()]);
  assert.equal(n.rows[0].n, 1);
});

test('passwords are stored as salted scrypt hashes; session tokens are stored only as SHA-256 hashes', async () => {
  const a = await signUp();
  const u = (await db.query('SELECT password_hash FROM users WHERE id = $1', [a.id])).rows[0];
  assert.match(u.password_hash, /^scrypt\$/); assert.ok(!u.password_hash.includes(PW));
  const rows = (await db.query('SELECT token_hash FROM user_sessions WHERE user_id = $1', [a.id])).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].token_hash, createHash('sha256').update(a.token).digest('hex'));
  assert.notEqual(rows[0].token_hash, a.token);
});

test('minors: registered with guardian consent pending and cannot hold organiser roles', async () => {
  const kid = await signUp({ dateOfBirth: '2012-05-01', guardianEmail: 'parent@example.com' });
  assert.equal(kid.status, 201); assert.equal(kid.json.user.guardianConsent, 'pending');
  const admin = await signUp(); await makeAdmin(admin.id);
  const org = await makeOrg();
  const g = await api('POST', `/api/v1/users/${kid.id}/roles`, { token: admin.token, body: { role: 'organiser', scopeId: org } });
  assert.equal(g.status, 403); assert.equal(g.json.error.code, 'guardian_consent_required');
  const adult = await signUp({ dateOfBirth: '1990-01-01' });
  assert.equal(adult.json.user.guardianConsent, 'not_required');
});

test('login: success; wrong password and unknown email are indistinguishable', async () => {
  const a = await signUp();
  const ok = await api('POST', '/api/v1/auth/login', { body: { email: a.body.email, password: PW } });
  assert.equal(ok.status, 200); assert.notEqual(ok.json.token, a.token);
  const wrong = await api('POST', '/api/v1/auth/login', { body: { email: a.body.email, password: 'definitely-wrong-1' } });
  const unknown = await api('POST', '/api/v1/auth/login', { body: { email: `nobody${uniq()}@example.com`, password: 'definitely-wrong-1' } });
  assert.equal(wrong.status, 401); assert.equal(unknown.status, 401);
  assert.deepEqual(wrong.json, unknown.json);
});

test('login throttling: after 5 failures even the correct password is refused (429 + Retry-After); other accounts and IPs unaffected', async () => {
  const a = await signUp(); const other = await signUp();
  const ip = freshIp();
  for (let i = 0; i < 5; i++) assert.equal((await api('POST', '/api/v1/auth/login', { ip, body: { email: a.body.email, password: `wrong-password-${i}` } })).status, 401);
  const blocked = await api('POST', '/api/v1/auth/login', { ip, body: { email: a.body.email, password: PW } });
  assert.equal(blocked.status, 429); assert.equal(blocked.json.error.code, 'too_many_attempts'); assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  assert.equal((await api('POST', '/api/v1/auth/login', { ip, body: { email: other.body.email, password: PW } })).status, 200, 'different account, same IP');
  assert.equal((await api('POST', '/api/v1/auth/login', { ip: freshIp(), body: { email: a.body.email, password: PW } })).status, 200, 'same account, different IP');
});

test('logout revokes the session; expired sessions and suspended accounts are rejected everywhere', async () => {
  const a = await signUp();
  assert.equal((await api('POST', '/api/v1/auth/logout', { token: a.token })).status, 204);
  assert.equal((await api('GET', '/api/v1/users/me', { token: a.token })).status, 401);
  const b = await signUp();
  await db.query(`UPDATE user_sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [b.id]);
  assert.equal((await api('GET', '/api/v1/users/me', { token: b.token })).status, 401);
  const c = await signUp();
  await db.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [c.id]);
  assert.equal((await api('GET', '/api/v1/users/me', { token: c.token })).status, 401, 'existing token dies with the suspension');
  const l = await api('POST', '/api/v1/auth/login', { body: { email: c.body.email, password: PW } });
  assert.equal(l.status, 403); assert.equal(l.json.error.code, 'account_unavailable');
});

test('auth header handling: missing, malformed and forged tokens are 401', async () => {
  assert.equal((await api('GET', '/api/v1/users/me')).status, 401);
  assert.equal((await api('GET', '/api/v1/users/me', { headers: { authorization: 'Basic abc' } })).status, 401);
  assert.equal((await api('GET', '/api/v1/users/me', { token: 'A'.repeat(43) })).status, 401);
  assert.equal((await api('POST', '/api/v1/auth/logout')).status, 401);
});

test('profile update: allowed fields change, username history is preserved, protected fields are refused', async () => {
  const a = await signUp();
  const newName = `renamed_${uniq()}`;
  const r = await api('PATCH', '/api/v1/users/me', { token: a.token, body: { displayName: 'New Name', city: 'Kampala', visibility: 'public', username: newName } });
  assert.equal(r.status, 200); assert.equal(r.json.profile.username, newName); assert.equal(r.json.profile.city, 'Kampala'); assert.equal(r.json.profile.visibility, 'public');
  const hist = await db.query('SELECT username FROM username_history WHERE user_id = $1', [a.id]);
  assert.deepEqual(hist.rows.map((x) => x.username), [a.body.username]);
  for (const bad of [{ status: 'active' }, { roles: ['platform_admin'] }, { email: 'x@y.zz' }, { guardianConsent: 'granted' }])
    assert.equal((await api('PATCH', '/api/v1/users/me', { token: a.token, body: bad })).status, 400, JSON.stringify(bad));
  const taken = await signUp();
  assert.equal((await api('PATCH', '/api/v1/users/me', { token: a.token, body: { username: taken.body.username } })).json.error.code, 'username_taken');
});

test('profile visibility: private is hidden (404) from others, members needs a session, public is open; self and admins see more', async () => {
  const owner = await signUp(); const viewer = await signUp(); const admin = await signUp(); await makeAdmin(admin.id);
  assert.equal((await api('GET', `/api/v1/users/${owner.id}`)).status, 404, 'anonymous vs private');
  assert.equal((await api('GET', `/api/v1/users/${owner.id}`, { token: viewer.token })).status, 404, 'other user vs private');
  assert.equal((await api('GET', `/api/v1/users/${owner.id}`, { token: owner.token })).status, 200);
  const adminView = await api('GET', `/api/v1/users/${owner.id}`, { token: admin.token });
  assert.equal(adminView.status, 200); assert.ok(adminView.json.roles);
  await api('PATCH', '/api/v1/users/me', { token: owner.token, body: { visibility: 'members' } });
  assert.equal((await api('GET', `/api/v1/users/${owner.id}`)).status, 404);
  assert.equal((await api('GET', `/api/v1/users/${owner.id}`, { token: viewer.token })).status, 200);
  await api('PATCH', '/api/v1/users/me', { token: owner.token, body: { visibility: 'public' } });
  const pub = await api('GET', `/api/v1/users/${owner.id}`);
  assert.equal(pub.status, 200);
  assert.ok(!('email' in pub.json) && !('status' in pub.json) && !('roles' in pub.json), 'public view leaks no private fields');
  assert.equal((await api('GET', `/api/v1/users/${owner.id}`, { token: 'B'.repeat(43) })).status, 401, 'a bad token is not treated as anonymous');
  assert.equal((await api('GET', '/api/v1/users/not-a-uuid')).status, 400);
  assert.equal((await api('GET', `/api/v1/users/${randomUUID()}`)).status, 404);
});

test('role management: authorisation, organisation isolation, no privilege escalation, revoke', async () => {
  const admin = await signUp(); await makeAdmin(admin.id);
  const orgA = await makeOrg(); const orgB = await makeOrg();
  const alice = await signUp(); const bob = await signUp(); const carol = await signUp();
  const grant = (token: string | undefined, id: string, body: unknown) => api('POST', `/api/v1/users/${id}/roles`, { token, body });
  // Organisation roles need active membership (blueprint rule 6): alice and bob belong to A, nobody has joined B.
  await db.query('INSERT INTO organisation_members(organisation_id, user_id) SELECT $1, unnest($2::uuid[])', [orgA, [alice.id, bob.id]]);
  assert.equal((await grant(admin.token, carol.id, { role: 'organiser', scopeId: orgA })).json.error.code, 'not_a_member', 'a non-member cannot be given an organisation role');

  assert.equal((await grant(undefined, alice.id, { role: 'organiser', scopeId: orgA })).status, 401);
  assert.equal((await grant(bob.token, alice.id, { role: 'organiser', scopeId: orgA })).status, 403, 'a plain player cannot grant');

  const g = await grant(admin.token, alice.id, { role: 'organiser', scopeId: orgA });
  assert.equal(g.status, 201);
  assert.equal((await grant(admin.token, alice.id, { role: 'organiser', scopeId: orgA })).json.error.code, 'role_already_granted');
  assert.equal((await api('GET', '/api/v1/users/me', { token: alice.token })).json.roles.some((r: any) => r.role === 'organiser' && r.scopeId === orgA), true);

  // Alice (organiser of A) manages members of A only
  assert.equal((await grant(alice.token, bob.id, { role: 'official', scopeId: orgA })).status, 201);
  assert.equal((await grant(alice.token, carol.id, { role: 'official', scopeId: orgB })).status, 403, 'cannot act in another organisation');
  assert.equal((await grant(alice.token, carol.id, { role: 'platform_admin' })).status, 403, 'cannot create platform admins');
  assert.equal((await grant(alice.token, alice.id, { role: 'platform_admin' })).status, 403, 'cannot self-escalate');
  assert.equal((await grant(admin.token, carol.id, { role: 'official' })).status, 400, 'organisation role needs a scope');
  assert.equal((await grant(admin.token, carol.id, { role: 'player', scopeId: orgA })).status, 400, 'platform role must not have a scope');
  assert.equal((await grant(admin.token, carol.id, { role: 'organiser', scopeId: randomUUID() })).status, 400, 'unknown organisation');
  assert.equal((await grant(admin.token, randomUUID(), { role: 'player' })).status, 404);

  // revoke: Alice may revoke Bob's official role in A, but not someone's role in B
  const bobRoles = (await api('GET', `/api/v1/users/${bob.id}`, { token: admin.token })).json.roles;
  const officialA = bobRoles.find((r: any) => r.role === 'official');
  assert.equal((await api('DELETE', `/api/v1/users/${bob.id}/roles/${officialA.id}`, { token: carol.token })).status, 403);
  assert.equal((await api('DELETE', `/api/v1/users/${bob.id}/roles/${officialA.id}`, { token: alice.token })).status, 204);
  assert.equal((await api('DELETE', `/api/v1/users/${bob.id}/roles/${officialA.id}`, { token: alice.token })).status, 404, 'already revoked');
  const bobAfter = await api('GET', '/api/v1/users/me', { token: bob.token });
  assert.ok(!bobAfter.json.roles.some((r: any) => r.role === 'official'), 'revocation takes effect immediately');
});

test('audit trail: every security-relevant action is recorded, chain intact, no raw email/IP/password stored', async () => {
  const a = await signUp();
  await api('POST', '/api/v1/auth/login', { body: { email: a.body.email, password: 'nope-nope-nope' } });
  await api('POST', '/api/v1/auth/login', { body: { email: a.body.email, password: PW } });
  const admin = await signUp(); await makeAdmin(admin.id);
  await api('POST', `/api/v1/users/${a.id}/roles`, { token: admin.token, body: { role: 'coach' } });
  await api('POST', '/api/v1/auth/logout', { token: a.token });
  const actions = (await db.query(`SELECT action FROM audit_events WHERE actor_id = $1 OR entity_id = $1::text ORDER BY seq`, [a.id])).rows.map((r) => r.action);
  for (const want of ['user.register', 'auth.login_failed', 'auth.login', 'role.grant']) assert.ok(actions.includes(want), `missing ${want}: ${actions}`);
  assert.equal((await db.query('SELECT audit_events_verify() AS v')).rows[0].v, null, 'hash chain intact');
  const dump = JSON.stringify((await db.query('SELECT details FROM audit_events')).rows);
  assert.ok(!dump.includes(String(a.body.email)), 'raw email never stored in audit details');
  assert.ok(!dump.includes(PW) && !/10\.0\.\d+\.\d+/.test(dump), 'no password or raw IP in audit details');
});

test('transport hygiene: oversized and malformed bodies, security headers, uniform error shape, no stack traces', async () => {
  const big = await api('POST', '/api/v1/auth/register', { raw: JSON.stringify({ email: 'a@b.co', pad: 'x'.repeat(20000) }) });
  assert.equal(big.status, 413); assert.equal(big.json.error.code, 'payload_too_large');
  const bad = await api('POST', '/api/v1/auth/login', { raw: '{not json' });
  assert.equal(bad.status, 400); assert.ok(bad.json.error.code);
  const r = await api('GET', '/api/v1/users/me');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); assert.equal(r.headers.get('cache-control'), 'no-store'); assert.equal(r.headers.get('x-powered-by'), null);
  assert.ok(!/at .*\.(js|ts):\d+/.test(bad.text + r.text), 'no stack traces');
  assert.equal((await api('GET', '/api/v1/nope')).status, 404);
});

test('first administrator can be created from the command line and then signs in through the API; duplicates and weak passwords are refused', async () => {
  const u = uniq();
  const env = { ...process.env, ARENA_ADMIN_EMAIL: `root${u}@example.com`, ARENA_ADMIN_USERNAME: `root_${u}`, ARENA_ADMIN_PASSWORD: 'a-very-long-admin-passphrase' };
  const run = (e: Record<string, string | undefined>) => spawnSync('node', ['scripts/admin/create-admin.ts'], { env: e as NodeJS.ProcessEnv, encoding: 'utf8' });
  const ok = run(env); assert.equal(ok.status, 0, ok.stderr + ok.stdout);
  const login = await api('POST', '/api/v1/auth/login', { body: { email: env.ARENA_ADMIN_EMAIL, password: env.ARENA_ADMIN_PASSWORD } });
  assert.equal(login.status, 200);
  assert.ok(login.json.user.roles.some((r: any) => r.role === 'platform_admin'));
  assert.equal(run(env).status, 1, 'second run refuses duplicates');
  assert.equal(run({ ...env, ARENA_ADMIN_PASSWORD: 'short' }).status, 2, 'weak password refused');
  assert.equal(run({ ...env, ARENA_ADMIN_PASSWORD: undefined }).status, 2, 'missing password refused');
  const audited = await db.query(`SELECT 1 FROM audit_events WHERE action = 'admin.bootstrap' AND entity_id = $1`, [login.json.user.id]);
  assert.equal(audited.rowCount, 1);
});
