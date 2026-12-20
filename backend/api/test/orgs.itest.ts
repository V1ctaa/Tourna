// HTTP integration tests for organisations and email verification (real app, real PostgreSQL).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createApp } from '../src/app.ts';
import { configFromEnv } from '../src/config.ts';

let base = ''; let close: () => Promise<void>; let db: pg.Pool;
const PW = 'correct-horse-battery';
const uniq = () => randomUUID().replace(/-/g, '').slice(0, 10);
let ipCounter = 1;
const freshIp = () => `10.1.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

async function api(method: string, path: string, opts: { body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { 'x-forwarded-for': freshIp() };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* empty */ }
  return { status: res.status, json, headers: res.headers, text };
}
async function signUp(over: Record<string, unknown> = {}) {
  const u = uniq();
  const body = { email: `u${u}@example.com`, password: PW, username: `user_${u}`, displayName: `User ${u}`, ...over };
  const r = await api('POST', '/api/v1/auth/register', { body });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return { body, token: r.json.token as string, id: r.json.user.id as string, email: body.email as string };
}
const lastToken = async (email: string) => (await db.query(`SELECT payload->>'token' AS t FROM email_outbox WHERE to_email = $1 ORDER BY id DESC LIMIT 1`, [email])).rows[0]?.t as string;
async function verified(over: Record<string, unknown> = {}) {
  const u = await signUp(over);
  assert.equal((await api('POST', '/api/v1/auth/verify-email', { body: { token: await lastToken(u.email) } })).status, 204);
  return u;
}
const mkOrg = async (u: { token: string }, name = `Org ${uniq()}`) => {
  const r = await api('POST', '/api/v1/organisations', { token: u.token, body: { name, kind: 'club', countryCode: 'ug' } });
  assert.equal(r.status, 201, JSON.stringify(r.json)); return r.json.id as string;
};

before(async () => {
  const { app, pool } = await createApp({ ...configFromEnv(), trustProxy: true, registerMaxPerIp: 1000, loginIpMaxFailures: 1000, resendMaxPerHour: 3, orgCreateMaxPerDay: 5 });
  await app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  db = pool; close = async () => { await app.close(); await pool.end(); };
});
after(async () => { await close(); });

test('email verification: registration queues one email; token verifies once; garbage, reused and expired tokens fail; only hashes stored', async () => {
  const u = await signUp();
  const mail = (await db.query(`SELECT template, payload FROM email_outbox WHERE to_email = $1`, [u.email])).rows;
  assert.equal(mail.length, 1); assert.equal(mail[0].template, 'verify_email');
  const token = mail[0].payload.token as string;
  assert.equal((await api('GET', '/api/v1/users/me', { token: u.token })).json.emailVerified, false);
  const stored = (await db.query('SELECT token_hash FROM email_verification_tokens WHERE user_id = $1', [u.id])).rows[0].token_hash;
  assert.equal(stored, createHash('sha256').update(token).digest('hex')); assert.notEqual(stored, token);
  assert.equal((await api('POST', '/api/v1/auth/verify-email', { body: { token: 'A'.repeat(43) } })).json.error.code, 'invalid_token');
  assert.equal((await api('POST', '/api/v1/auth/verify-email', { body: { token: 'short' } })).status, 400);
  assert.equal((await api('POST', '/api/v1/auth/verify-email', { body: { token } })).status, 204);
  assert.equal((await api('GET', '/api/v1/users/me', { token: u.token })).json.emailVerified, true);
  assert.equal((await api('POST', '/api/v1/auth/verify-email', { body: { token } })).json.error.code, 'invalid_token', 'single use');
  const e = await signUp();
  await db.query(`UPDATE email_verification_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [e.id]);
  assert.equal((await api('POST', '/api/v1/auth/verify-email', { body: { token: await lastToken(e.email) } })).json.error.code, 'invalid_token', 'expired');
});

test('email verification: resending supersedes the old token, is rate limited, needs a session, and refuses if already verified', async () => {
  const u = await signUp();
  const first = await lastToken(u.email);
  assert.equal((await api('POST', '/api/v1/auth/resend-verification')).status, 401);
  assert.equal((await api('POST', '/api/v1/auth/resend-verification', { token: u.token })).status, 204);
  const second = await lastToken(u.email); assert.notEqual(first, second);
  assert.equal((await api('POST', '/api/v1/auth/verify-email', { body: { token: first } })).json.error.code, 'invalid_token', 'old token superseded');
  assert.equal((await api('POST', '/api/v1/auth/resend-verification', { token: u.token })).status, 204);
  assert.equal((await api('POST', '/api/v1/auth/resend-verification', { token: u.token })).status, 204);
  const limited = await api('POST', '/api/v1/auth/resend-verification', { token: u.token });
  assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  assert.equal((await api('POST', '/api/v1/auth/verify-email', { body: { token: await lastToken(u.email) } })).status, 204);
  assert.equal((await api('POST', '/api/v1/auth/resend-verification', { token: u.token })).json.error.code, 'already_verified');
});

test('email verification: a token cannot verify an address the account no longer has', async () => {
  const u = await signUp();
  const token = await lastToken(u.email);
  await db.query(`UPDATE users SET email = $2 WHERE id = $1`, [u.id, `changed${uniq()}@example.com`]);
  assert.equal((await api('POST', '/api/v1/auth/verify-email', { body: { token } })).json.error.code, 'invalid_token');
  assert.equal((await db.query('SELECT email_verified_at FROM users WHERE id = $1', [u.id])).rows[0].email_verified_at, null);
});

test('creating an organisation: needs a verified email and guardian consent; creator becomes member and organiser; names are unique; input validated', async () => {
  const unverified = await signUp();
  const r0 = await api('POST', '/api/v1/organisations', { token: unverified.token, body: { name: 'Nope FC', kind: 'club' } });
  assert.equal(r0.status, 403); assert.equal(r0.json.error.code, 'email_not_verified');
  assert.equal((await api('POST', '/api/v1/organisations', { body: { name: 'Nope FC', kind: 'club' } })).status, 401);
  const kid = await verified({ dateOfBirth: '2012-05-01', guardianEmail: 'parent@example.com' });
  assert.equal((await api('POST', '/api/v1/organisations', { token: kid.token, body: { name: 'Kid FC', kind: 'club' } })).json.error.code, 'guardian_consent_required');
  const owner = await verified();
  const name = `Kampala Chess ${uniq()}`;
  const r = await api('POST', '/api/v1/organisations', { token: owner.token, body: { name: `  ${name.replace(' ', '   ')}  `, kind: 'club', countryCode: 'ug' } });
  assert.equal(r.status, 201); assert.equal(r.json.name, name, 'whitespace normalised'); assert.equal(r.json.countryCode, 'UG'); assert.equal(r.json.verified, false);
  const me = await api('GET', '/api/v1/users/me', { token: owner.token });
  assert.ok(me.json.roles.some((x: any) => x.role === 'organiser' && x.scopeId === r.json.id));
  assert.equal((await api('GET', `/api/v1/organisations/${r.json.id}`)).json.memberCount, 1);
  assert.equal((await api('POST', '/api/v1/organisations', { token: (await verified()).token, body: { name: name.toUpperCase(), kind: 'club' } })).json.error.code, 'organisation_name_taken');
  const bad = await api('POST', '/api/v1/organisations', { token: owner.token, body: { name: 'x', kind: 'spaceship', owner: 'me' } });
  assert.equal(bad.status, 400); for (const f of ['name', 'kind', 'owner']) assert.ok(bad.json.error.fields[f], f);
});

test('organisation creation is limited per user per day', async () => {
  const u = await verified();
  for (let i = 0; i < 5; i++) await mkOrg(u);
  const sixth = await api('POST', '/api/v1/organisations', { token: u.token, body: { name: `Sixth ${uniq()}`, kind: 'club' } });
  assert.equal(sixth.status, 429); assert.equal(sixth.json.error.code, 'too_many_attempts');
});

test('public organisation page: anonymous access, member count only, 400/404 handled', async () => {
  const owner = await verified(); const id = await mkOrg(owner);
  const r = await api('GET', `/api/v1/organisations/${id}`);
  assert.equal(r.status, 200); assert.deepEqual(Object.keys(r.json).sort(), ['countryCode', 'createdAt', 'id', 'kind', 'memberCount', 'name', 'verified']);
  assert.equal((await api('GET', '/api/v1/organisations/not-a-uuid')).status, 400);
  assert.equal((await api('GET', `/api/v1/organisations/${randomUUID()}`)).status, 404);
});

test('membership: managers add and remove; others cannot; other organisations are isolated; leaving revokes roles; the database refuses roles for non-members', async () => {
  const ownerA = await verified(); const ownerB = await verified();
  const orgA = await mkOrg(ownerA); const orgB = await mkOrg(ownerB);
  const bob = await signUp(); const eve = await signUp();
  const add = (token: string, org: string, userId: string) => api('POST', `/api/v1/organisations/${org}/members`, { token, body: { userId } });
  assert.equal((await add(bob.token, orgA, bob.id)).status, 403, 'cannot add yourself to someone else\'s organisation');
  assert.equal((await add(ownerB.token, orgA, bob.id)).status, 403, 'another organisation\'s organiser has no power here');
  assert.equal((await add(ownerA.token, orgA, randomUUID())).status, 404);
  assert.equal((await add(ownerA.token, orgA, bob.id)).status, 201);
  assert.equal((await add(ownerA.token, orgA, bob.id)).json.error.code, 'already_member');
  // grant bob an organisation role, then remove him: the role disappears with the membership
  const g = await api('POST', `/api/v1/users/${bob.id}/roles`, { token: ownerA.token, body: { role: 'official', scopeId: orgA } });
  assert.equal(g.status, 201);
  assert.ok((await api('GET', '/api/v1/users/me', { token: bob.token })).json.roles.some((r: any) => r.role === 'official'));
  assert.equal((await api('DELETE', `/api/v1/organisations/${orgA}/members/${bob.id}`, { token: eve.token })).status, 403);
  assert.equal((await api('DELETE', `/api/v1/organisations/${orgA}/members/${bob.id}`, { token: ownerB.token })).status, 403);
  assert.equal((await api('DELETE', `/api/v1/organisations/${orgA}/members/${bob.id}`, { token: ownerA.token })).status, 204);
  assert.ok(!(await api('GET', '/api/v1/users/me', { token: bob.token })).json.roles.some((r: any) => r.role === 'official'), 'roles revoked on removal');
  assert.equal((await api('DELETE', `/api/v1/organisations/${orgA}/members/${bob.id}`, { token: ownerA.token })).status, 404, 'already gone');
  assert.equal((await api('POST', `/api/v1/users/${bob.id}/roles`, { token: ownerA.token, body: { role: 'official', scopeId: orgA } })).json.error.code, 'not_a_member');
  await assert.rejects(db.query(`INSERT INTO user_roles(user_id, role_code, scope_id) VALUES ($1,'official',$2)`, [bob.id, orgA]), /not an active member/, 'the database enforces it too');
  // rejoining keeps history rows intact and works
  assert.equal((await add(ownerA.token, orgA, bob.id)).status, 201);
  assert.equal((await db.query('SELECT count(*)::int n FROM organisation_members WHERE organisation_id = $1 AND user_id = $2', [orgA, bob.id])).rows[0].n, 1);
  // self-leave needs no permission
  assert.equal((await api('DELETE', `/api/v1/organisations/${orgA}/members/${bob.id}`, { token: bob.token })).status, 204);
  assert.equal(orgB.length > 0, true);
});

test('the last organiser cannot leave or be removed until another organiser exists', async () => {
  const owner = await verified(); const org = await mkOrg(owner); const second = await signUp();
  assert.equal((await api('DELETE', `/api/v1/organisations/${org}/members/${owner.id}`, { token: owner.token })).json.error.code, 'last_organiser');
  await api('POST', `/api/v1/organisations/${org}/members`, { token: owner.token, body: { userId: second.id } });
  await api('POST', `/api/v1/users/${second.id}/roles`, { token: owner.token, body: { role: 'organiser', scopeId: org } });
  assert.equal((await api('DELETE', `/api/v1/organisations/${org}/members/${owner.id}`, { token: owner.token })).status, 204);
  assert.equal((await api('DELETE', `/api/v1/organisations/${org}/members/${second.id}`, { token: second.token })).json.error.code, 'last_organiser');
});

test('member list: paginated with a stable cursor, validated, and visible only to managers and platform admins', async () => {
  const owner = await verified(); const org = await mkOrg(owner);
  const others = []; for (let i = 0; i < 6; i++) { const u = await signUp(); others.push(u); await api('POST', `/api/v1/organisations/${org}/members`, { token: owner.token, body: { userId: u.id } }); }
  const seen: string[] = []; let cursor: string | null = null; let pages = 0;
  do {
    const r: { status: number; json: any } = await api('GET', `/api/v1/organisations/${org}/members?limit=3${cursor ? `&cursor=${cursor}` : ''}`, { token: owner.token });
    assert.equal(r.status, 200); assert.ok(r.json.items.length <= 3);
    seen.push(...r.json.items.map((i: any) => i.userId)); cursor = r.json.nextCursor; pages++;
  } while (cursor && pages < 10);
  assert.equal(pages, 3); assert.equal(seen.length, 7); assert.equal(new Set(seen).size, 7, 'no duplicates or gaps');
  assert.deepEqual([...seen].sort(), seen, 'ordered by user id');
  const first = (await api('GET', `/api/v1/organisations/${org}/members?limit=1`, { token: owner.token })).json.items[0];
  assert.ok(Array.isArray(first.roles));
  for (const q of ['limit=0', 'limit=101', 'limit=abc', 'cursor=nope']) assert.equal((await api('GET', `/api/v1/organisations/${org}/members?${q}`, { token: owner.token })).status, 400, q);
  assert.equal((await api('GET', `/api/v1/organisations/${org}/members`, { token: others[0].token })).status, 403, 'a plain member cannot list everyone');
  assert.equal((await api('GET', `/api/v1/organisations/${org}/members`)).status, 401);
  const admin = await signUp(); await db.query(`INSERT INTO user_roles(user_id, role_code) VALUES ($1,'platform_admin')`, [admin.id]); await db.query(`INSERT INTO user_mfa(user_id, secret_enc, confirmed_at) VALUES ($1,'v1:test', now())`, [admin.id]);
  assert.equal((await api('GET', `/api/v1/organisations/${org}/members?limit=100`, { token: admin.token })).json.items.length, 7);
});

test('my organisations lists active memberships with roles; departed ones disappear', async () => {
  const owner = await verified(); const org = await mkOrg(owner, `Mine ${uniq()}`); const m = await signUp();
  await api('POST', `/api/v1/organisations/${org}/members`, { token: owner.token, body: { userId: m.id } });
  const mine = (await api('GET', '/api/v1/organisations/mine', { token: owner.token })).json.items;
  assert.equal(mine.length, 1); assert.deepEqual(mine[0].roles, ['organiser']);
  assert.deepEqual((await api('GET', '/api/v1/organisations/mine', { token: m.token })).json.items[0].roles, []);
  await api('DELETE', `/api/v1/organisations/${org}/members/${m.id}`, { token: m.token });
  assert.equal((await api('GET', '/api/v1/organisations/mine', { token: m.token })).json.items.length, 0);
  assert.equal((await api('GET', '/api/v1/organisations/mine')).status, 401);
});

test('only platform administrators can verify an organisation', async () => {
  const owner = await verified(); const org = await mkOrg(owner);
  assert.equal((await api('POST', `/api/v1/organisations/${org}/verify`, { token: owner.token })).status, 403, 'not even its own organiser');
  assert.equal((await api('POST', `/api/v1/organisations/${org}/verify`)).status, 401);
  const admin = await signUp(); await db.query(`INSERT INTO user_roles(user_id, role_code) VALUES ($1,'platform_admin')`, [admin.id]); await db.query(`INSERT INTO user_mfa(user_id, secret_enc, confirmed_at) VALUES ($1,'v1:test', now())`, [admin.id]);
  const r = await api('POST', `/api/v1/organisations/${org}/verify`, { token: admin.token });
  assert.equal(r.status, 200); assert.equal(r.json.verified, true);
  assert.equal((await api('POST', `/api/v1/organisations/${randomUUID()}/verify`, { token: admin.token })).status, 404);
});

test('audit trail covers the new actions and the chain is still intact', async () => {
  const owner = await verified(); const org = await mkOrg(owner); const m = await signUp();
  await api('POST', `/api/v1/organisations/${org}/members`, { token: owner.token, body: { userId: m.id } });
  await api('DELETE', `/api/v1/organisations/${org}/members/${m.id}`, { token: owner.token });
  const acts = (await db.query(`SELECT DISTINCT action FROM audit_events WHERE actor_id IN ($1,$2) OR entity_id = $3`, [owner.id, m.id, org])).rows.map((r) => r.action);
  for (const want of ['user.email_verified', 'org.create', 'org.member_add', 'org.member_remove']) assert.ok(acts.includes(want), `missing ${want}: ${acts}`);
  assert.equal((await db.query('SELECT audit_events_verify() AS v')).rows[0].v, null);
});

test('adding a member by username: works for managers (any letter case), refuses unknown names, needs exactly one identifier', async () => {
  const owner = await verified(); const org = await mkOrg(owner); const m = await signUp(); const stranger = await signUp();
  const post = (token: string, body: unknown) => api('POST', `/api/v1/organisations/${org}/members`, { token, body });
  assert.equal((await post(owner.token, { username: String(m.body.username).toUpperCase() })).status, 201, 'case-insensitive');
  assert.equal((await post(owner.token, { username: m.body.username })).json.error.code, 'already_member');
  assert.equal((await post(owner.token, { username: `nobody_${uniq()}` })).json.error.code, 'not_found');
  assert.equal((await post(owner.token, { username: m.body.username, userId: m.id })).status, 400);
  assert.equal((await post(owner.token, {})).status, 400);
  assert.equal((await post(stranger.token, { username: stranger.body.username })).status, 403, 'non-managers cannot look anyone up');
  assert.equal((await db.query('SELECT 1 FROM organisation_members WHERE organisation_id = $1 AND user_id = $2 AND left_at IS NULL', [org, m.id])).rowCount, 1);
});
