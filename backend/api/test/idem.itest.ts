// Idempotency-Key behaviour (real app, real PostgreSQL).
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createApp } from '../src/app.ts';
import { configFromEnv } from '../src/config.ts';

let base = ''; let close: () => Promise<void>; let db: pg.Pool;
const uniq = () => randomUUID().replace(/-/g, '').slice(0, 10);
let ipN = 1; const ip = () => `10.3.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`;
async function call(method: string, path: string, o: { body?: unknown; token?: string; key?: string } = {}) {
  const headers: Record<string, string> = { 'x-forwarded-for': ip() };
  if (o.token) headers.authorization = `Bearer ${o.token}`; if (o.key) headers['idempotency-key'] = o.key; if (o.body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(base + path, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
  const t = await r.text(); let json: any = null; try { json = t ? JSON.parse(t) : null; } catch { /* */ }
  return { status: r.status, json, headers: r.headers };
}
async function verifiedUser() {
  const u = uniq(); const email = `u${u}@example.com`;
  const r = await call('POST', '/api/v1/auth/register', { body: { email, password: 'correct-horse-battery', username: `user_${u}`, displayName: `U ${u}` } });
  const tok = (await db.query(`SELECT payload->>'token' t FROM email_outbox WHERE to_email = $1 ORDER BY id DESC LIMIT 1`, [email])).rows[0].t;
  await call('POST', '/api/v1/auth/verify-email', { body: { token: tok } });
  return { token: r.json.token as string, id: r.json.user.id as string };
}
const orgCount = async (name: string) => (await db.query('SELECT count(*)::int n FROM organisations WHERE lower(name) = lower($1)', [name])).rows[0].n;

before(async () => {
  const a = await createApp({ ...configFromEnv(), trustProxy: true, registerMaxPerIp: 1000, orgCreateMaxPerDay: 1000 });
  await a.app.listen(0, '127.0.0.1'); base = `http://127.0.0.1:${(a.app.getHttpServer().address() as AddressInfo).port}`;
  db = a.pool; close = async () => { await a.app.close(); await a.pool.end(); };
});
after(async () => { await close(); });

test('the same key and request run once; the repeat returns the identical response and says it was replayed', async () => {
  const u = await verifiedUser(); const name = `Idem ${uniq()}`; const key = `key_${uniq()}`;
  const a = await call('POST', '/api/v1/organisations', { token: u.token, key, body: { name, kind: 'club' } });
  const b = await call('POST', '/api/v1/organisations', { token: u.token, key, body: { name, kind: 'club' } });
  assert.equal(a.status, 201); assert.equal(b.status, 201); assert.deepEqual(b.json, a.json); assert.equal(b.headers.get('idempotent-replayed'), 'true'); assert.equal(a.headers.get('idempotent-replayed'), null);
  assert.equal(await orgCount(name), 1);
});

test('without a key nothing changes: requests run every time', async () => {
  const u = await verifiedUser(); const name = `NoKey ${uniq()}`;
  assert.equal((await call('POST', '/api/v1/organisations', { token: u.token, body: { name, kind: 'club' } })).status, 201);
  assert.equal((await call('POST', '/api/v1/organisations', { token: u.token, body: { name, kind: 'club' } })).status, 409);
});

test('the same key with a different request is refused (422) and does nothing', async () => {
  const u = await verifiedUser(); const key = `key_${uniq()}`; const n1 = `First ${uniq()}`, n2 = `Second ${uniq()}`;
  await call('POST', '/api/v1/organisations', { token: u.token, key, body: { name: n1, kind: 'club' } });
  const r = await call('POST', '/api/v1/organisations', { token: u.token, key, body: { name: n2, kind: 'club' } });
  assert.equal(r.status, 422); assert.equal(r.json.error.code, 'idempotency_key_reuse'); assert.equal(await orgCount(n2), 0);
});

test('five identical requests racing with one key create exactly one organisation', async () => {
  const u = await verifiedUser(); const name = `Race ${uniq()}`; const key = `key_${uniq()}`;
  const rs = await Promise.all(Array.from({ length: 5 }, () => call('POST', '/api/v1/organisations', { token: u.token, key, body: { name, kind: 'club' } })));
  assert.equal(await orgCount(name), 1);
  assert.ok(rs.every((r) => r.status === 201 || r.status === 409), rs.map((r) => r.status).join(','));
  assert.ok(rs.filter((r) => r.status === 201).length >= 1);
  assert.ok(rs.filter((r) => r.status === 409).every((r) => r.json.error.code === 'request_in_progress'));
  const again = await call('POST', '/api/v1/organisations', { token: u.token, key, body: { name, kind: 'club' } });
  assert.equal(again.status, 201); assert.equal(again.headers.get('idempotent-replayed'), 'true');
});

test('keys belong to one user: another person using the same key is not replayed the first person\'s response', async () => {
  const a = await verifiedUser(); const b = await verifiedUser(); const key = `key_${uniq()}`;
  const ra = await call('POST', '/api/v1/organisations', { token: a.token, key, body: { name: `A ${uniq()}`, kind: 'club' } });
  const rb = await call('POST', '/api/v1/organisations', { token: b.token, key, body: { name: `B ${uniq()}`, kind: 'club' } });
  assert.equal(ra.status, 201); assert.equal(rb.status, 201); assert.notEqual(ra.json.id, rb.json.id);
});

test('client errors are replayed too (the same mistake gives the same answer), invalid keys are rejected, and unauthenticated calls never reach the store', async () => {
  const u = await verifiedUser(); const key = `key_${uniq()}`;
  const a = await call('POST', '/api/v1/organisations', { token: u.token, key, body: { name: 'x', kind: 'spaceship' } });
  const b = await call('POST', '/api/v1/organisations', { token: u.token, key, body: { name: 'x', kind: 'spaceship' } });
  assert.equal(a.status, 400); assert.equal(b.status, 400); assert.equal(b.headers.get('idempotent-replayed'), 'true'); assert.deepEqual(b.json, a.json);
  for (const bad of ['short', 'has spaces in it ok', 'x'.repeat(65)]) assert.equal((await call('POST', '/api/v1/organisations', { token: u.token, key: bad, body: { name: `N ${uniq()}`, kind: 'club' } })).status, 400, bad);
  assert.equal((await call('POST', '/api/v1/organisations', { key: `key_${uniq()}`, body: { name: 'N', kind: 'club' } })).status, 401);
});

test('keys expire after 24 hours; role grants and member adds are covered too', async () => {
  const owner = await verifiedUser(); const name = `Exp ${uniq()}`; const key = `key_${uniq()}`;
  const first = await call('POST', '/api/v1/organisations', { token: owner.token, key, body: { name, kind: 'club' } });
  assert.equal(first.status, 201);
  await db.query(`UPDATE idempotency_keys SET created_at = now() - interval '25 hours' WHERE user_id = $1 AND key = $2`, [owner.id, key]);
  assert.equal((await call('POST', '/api/v1/organisations', { token: owner.token, key, body: { name, kind: 'club' } })).status, 409, 'expired key: the request really ran again (name now taken)');
  const org = first.json.id as string; const m = await verifiedUser();
  const mem = await db.query('SELECT username FROM user_profiles WHERE user_id = $1', [m.id]);
  const k2 = `key_${uniq()}`, k3 = `key_${uniq()}`;
  const add1 = await call('POST', `/api/v1/organisations/${org}/members`, { token: owner.token, key: k2, body: { username: mem.rows[0].username } });
  const add2 = await call('POST', `/api/v1/organisations/${org}/members`, { token: owner.token, key: k2, body: { username: mem.rows[0].username } });
  assert.equal(add1.status, 201); assert.equal(add2.status, 201); assert.equal(add2.headers.get('idempotent-replayed'), 'true');
  const g1 = await call('POST', `/api/v1/users/${m.id}/roles`, { token: owner.token, key: k3, body: { role: 'official', scopeId: org } });
  const g2 = await call('POST', `/api/v1/users/${m.id}/roles`, { token: owner.token, key: k3, body: { role: 'official', scopeId: org } });
  assert.equal(g1.status, 201); assert.deepEqual(g2.json, g1.json); assert.equal((await db.query(`SELECT count(*)::int n FROM user_roles WHERE user_id = $1 AND role_code = 'official' AND revoked_at IS NULL`, [m.id])).rows[0].n, 1);
});
