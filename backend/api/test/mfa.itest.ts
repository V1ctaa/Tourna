// HTTP integration tests for two-factor authentication (real app, real PostgreSQL). Uses a controllable clock because a TOTP code
// can only be used once per 30-second step (RFC 6238 section 5.2), so consecutive logins must move time forward.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { createApp } from '../src/app.ts';
import { configFromEnv } from '../src/config.ts';
import { base32Decode, hotp } from '../../identity/src/totp.ts';

let base = ''; let baseNoKey = ''; let closeAll: () => Promise<void>; let db: pg.Pool;
let clock = Date.now();
const tick = (steps = 1) => { clock += 30_000 * steps; };
const counter = () => Math.floor(clock / 30_000);
const PW = 'correct-horse-battery';
const uniq = () => randomUUID().replace(/-/g, '').slice(0, 10);
let ipCounter = 1;
const freshIp = () => `10.2.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;
const KEY = Buffer.alloc(32, 42).toString('base64');

async function api(method: string, path: string, opts: { body?: unknown; token?: string; url?: string } = {}) {
  const headers: Record<string, string> = { 'x-forwarded-for': freshIp() };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch((opts.url ?? base) + path, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* empty */ }
  return { status: res.status, json, headers: res.headers, text };
}
async function signUp(verify = true) {
  const u = uniq();
  const body = { email: `u${u}@example.com`, password: PW, username: `user_${u}`, displayName: `User ${u}` };
  const r = await api('POST', '/api/v1/auth/register', { body });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  if (verify) {
    const tok = (await db.query(`SELECT payload->>'token' AS t FROM email_outbox WHERE to_email = $1 ORDER BY id DESC LIMIT 1`, [body.email])).rows[0].t;
    assert.equal((await api('POST', '/api/v1/auth/verify-email', { body: { token: tok } })).status, 204);
  }
  return { email: body.email, id: r.json.user.id as string, token: r.json.token as string };
}
/** A verified user with two-factor enabled; returns the secret so the test can act as the authenticator app. */
async function withMfa() {
  const u = await signUp();
  const s = await api('POST', '/api/v1/auth/mfa/setup', { token: u.token });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  const secret = base32Decode(s.json.secret);
  const c = await api('POST', '/api/v1/auth/mfa/confirm', { token: u.token, body: { code: hotp(secret, counter()) } });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  return { ...u, secret, recoveryCodes: c.json.recoveryCodes as string[] };
}
const codeNow = (secret: Buffer, offset = 0) => hotp(secret, counter() + offset);
const loginStep1 = (email: string) => api('POST', '/api/v1/auth/login', { body: { email, password: PW } });

before(async () => {
  const cfg = { ...configFromEnv(), trustProxy: true, registerMaxPerIp: 1000, loginIpMaxFailures: 1000, loginMaxFailures: 1000, resendMaxPerHour: 100, mfaKey: Buffer.from(KEY, 'base64'), clock: () => clock };
  const a = await createApp(cfg); await a.app.listen(0, '127.0.0.1');
  const b = await createApp({ ...cfg, mfaKey: null }, a.pool); await b.app.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(a.app.getHttpServer().address() as AddressInfo).port}`;
  baseNoKey = `http://127.0.0.1:${(b.app.getHttpServer().address() as AddressInfo).port}`;
  db = a.pool; closeAll = async () => { await b.app.close(); await a.app.close(); await a.pool.end(); };
});
after(async () => { await closeAll(); });

test('setup: needs a session and a verified email; returns a secret and QR URL; the secret is stored only encrypted', async () => {
  assert.equal((await api('POST', '/api/v1/auth/mfa/setup')).status, 401);
  const unverified = await signUp(false);
  assert.equal((await api('POST', '/api/v1/auth/mfa/setup', { token: unverified.token })).json.error.code, 'email_not_verified');
  const u = await signUp();
  const s = await api('POST', '/api/v1/auth/mfa/setup', { token: u.token });
  assert.equal(s.status, 200); assert.match(s.json.secret, /^[A-Z2-7]{32}$/); assert.match(s.json.otpauthUrl, /^otpauth:\/\/totp\/Global%20Arena:/);
  const row = (await db.query('SELECT secret_enc, confirmed_at FROM user_mfa WHERE user_id = $1', [u.id])).rows[0];
  assert.ok(row.secret_enc.startsWith('v1:')); assert.ok(!row.secret_enc.includes(s.json.secret)); assert.equal(row.confirmed_at, null);
  assert.equal((await api('GET', '/api/v1/users/me', { token: u.token })).json.mfaEnabled, false, 'not enabled until confirmed');
  const again = await api('POST', '/api/v1/auth/mfa/setup', { token: u.token });
  assert.notEqual(again.json.secret, s.json.secret, 'restarting setup replaces the unconfirmed secret');
  assert.equal((await api('POST', '/api/v1/auth/mfa/confirm', { token: (await signUp()).token, body: { code: '123456' } })).json.error.code, 'mfa_not_started');
});

test('confirm: wrong code refused; right code enables, returns 10 recovery codes once, stored only as hashes; setup and confirm cannot be repeated', async () => {
  const u = await signUp();
  const s = await api('POST', '/api/v1/auth/mfa/setup', { token: u.token }); const secret = base32Decode(s.json.secret);
  assert.equal((await api('POST', '/api/v1/auth/mfa/confirm', { token: u.token, body: { code: '000000' } })).json.error.code, 'invalid_code');
  assert.equal((await api('POST', '/api/v1/auth/mfa/confirm', { token: u.token, body: { code: 'abc' } })).status, 400);
  const c = await api('POST', '/api/v1/auth/mfa/confirm', { token: u.token, body: { code: codeNow(secret) } });
  assert.equal(c.status, 200); assert.equal(c.json.recoveryCodes.length, 10); assert.equal(new Set(c.json.recoveryCodes).size, 10);
  assert.equal((await api('GET', '/api/v1/users/me', { token: u.token })).json.mfaEnabled, true);
  const stored = (await db.query('SELECT code_hash FROM mfa_recovery_codes WHERE user_id = $1', [u.id])).rows.map((r) => r.code_hash);
  assert.equal(stored.length, 10); for (const code of c.json.recoveryCodes) assert.ok(!stored.includes(code) && !stored.includes(code.replace('-', '')));
  assert.equal((await api('POST', '/api/v1/auth/mfa/setup', { token: u.token })).json.error.code, 'mfa_already_enabled');
  assert.equal((await api('POST', '/api/v1/auth/mfa/confirm', { token: u.token, body: { code: codeNow(secret, 1) } })).json.error.code, 'mfa_already_enabled');
});

test('login with two-factor: password alone yields only a challenge; a valid code yields a session; replays, out-of-window codes and reused challenges fail', async () => {
  const u = await withMfa();
  tick();
  const step1 = await loginStep1(u.email);
  assert.equal(step1.status, 200); assert.equal(step1.json.mfaRequired, true); assert.ok(step1.json.mfaToken);
  assert.ok(!('token' in step1.json) && !('user' in step1.json), 'no session and no user data before the second factor');
  assert.equal((await api('GET', '/api/v1/users/me', { token: step1.json.mfaToken })).status, 401, 'a challenge token is not a session');
  const verify = (mfaToken: string, body: object) => api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken, ...body } });
  assert.equal((await verify(step1.json.mfaToken, { code: '000000' })).json.error.code, 'invalid_code');
  assert.equal((await verify(step1.json.mfaToken, { code: codeNow(u.secret, 5) })).status, 401, 'five steps ahead');
  assert.equal((await verify(step1.json.mfaToken, { code: codeNow(u.secret, -5) })).status, 401, 'five steps behind');
  const ok = await verify(step1.json.mfaToken, { code: codeNow(u.secret) });
  assert.equal(ok.status, 200); assert.equal(ok.json.user.id, u.id);
  assert.equal((await api('GET', '/api/v1/users/me', { token: ok.json.token })).status, 200);
  assert.equal((await verify(step1.json.mfaToken, { code: codeNow(u.secret, 1) })).json.error.code, 'invalid_challenge', 'a challenge is single use');
  const again = await loginStep1(u.email);
  assert.equal((await verify(again.json.mfaToken, { code: codeNow(u.secret) })).json.error.code, 'invalid_code', 'the same code cannot be used twice (replay)');
  assert.equal((await verify(again.json.mfaToken, { code: codeNow(u.secret, 1) })).status, 200, 'but the next step works');
  assert.equal((await verify('A'.repeat(43), { code: '123456' })).json.error.code, 'invalid_challenge');
  assert.equal((await verify('short', { code: '123456' })).status, 400);
  assert.equal((await verify(again.json.mfaToken, {})).status, 400);
  assert.equal((await verify(again.json.mfaToken, { code: '123456', recoveryCode: 'ABCDE-FGHIJ' })).status, 400, 'one factor at a time');
});

test('a challenge allows five attempts in total, then is burned even for the correct code', async () => {
  const u = await withMfa(); tick();
  const ch = (await loginStep1(u.email)).json.mfaToken;
  for (let i = 0; i < 5; i++) assert.equal((await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch, code: '111111' } })).json.error.code, 'invalid_code');
  assert.equal((await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch, code: codeNow(u.secret) } })).json.error.code, 'invalid_challenge');
  const fresh = (await loginStep1(u.email)).json.mfaToken;
  assert.equal((await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: fresh, code: codeNow(u.secret) } })).status, 200, 'a new sign-in still works');
});

test('wrong codes are limited per account across challenges (429 + Retry-After), even for the correct code afterwards', async () => {
  const u = await withMfa(); tick();
  for (let round = 0; round < 2; round++) {
    const ch = (await loginStep1(u.email)).json.mfaToken;
    for (let i = 0; i < 5; i++) await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch, code: '222222' } });
  }
  const ch3 = (await loginStep1(u.email)).json.mfaToken;
  const r = await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch3, code: codeNow(u.secret) } });
  assert.equal(r.status, 429); assert.equal(r.json.error.code, 'too_many_attempts'); assert.ok(Number(r.headers.get('retry-after')) >= 1);
});

test('recovery codes: work once each, in any case/format; the rest stay valid', async () => {
  const u = await withMfa();
  const code = u.recoveryCodes[3];
  const ch = (await loginStep1(u.email)).json.mfaToken;
  const ok = await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch, recoveryCode: code.toLowerCase().replace('-', ' ') } });
  assert.equal(ok.status, 200);
  const ch2 = (await loginStep1(u.email)).json.mfaToken;
  assert.equal((await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch2, recoveryCode: code } })).json.error.code, 'invalid_code', 'already used');
  assert.equal((await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch2, recoveryCode: u.recoveryCodes[4] } })).status, 200);
  assert.equal((await db.query('SELECT count(*)::int n FROM mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL', [u.id])).rows[0].n, 8);
});

test('challenges expire; a suspended account cannot complete sign-in', async () => {
  const u = await withMfa(); tick();
  const ch = (await loginStep1(u.email)).json.mfaToken;
  await db.query(`UPDATE mfa_challenges SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [u.id]);
  assert.equal((await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch, code: codeNow(u.secret) } })).json.error.code, 'invalid_challenge');
  const ch2 = (await loginStep1(u.email)).json.mfaToken;
  await db.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [u.id]);
  const r = await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch2, code: codeNow(u.secret) } });
  assert.equal(r.status, 403); assert.equal(r.json.error.code, 'account_unavailable');
});

test('regenerating recovery codes needs a current code and kills the old ones', async () => {
  const u = await withMfa(); tick();
  assert.equal((await api('POST', '/api/v1/auth/mfa/recovery-codes', { token: u.token, body: { code: '000000' } })).status, 401);
  assert.equal((await api('POST', '/api/v1/auth/mfa/recovery-codes', { token: u.token })).status, 400);
  const r = await api('POST', '/api/v1/auth/mfa/recovery-codes', { token: u.token, body: { code: codeNow(u.secret) } });
  assert.equal(r.status, 200); assert.equal(r.json.recoveryCodes.length, 10);
  assert.ok(!r.json.recoveryCodes.some((c: string) => u.recoveryCodes.includes(c)));
  const ch = (await loginStep1(u.email)).json.mfaToken;
  assert.equal((await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch, recoveryCode: u.recoveryCodes[0] } })).json.error.code, 'invalid_code', 'old code dead');
  assert.equal((await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch, recoveryCode: r.json.recoveryCodes[0] } })).status, 200);
});

test('disabling needs the password AND a second factor; removes the secret and recovery codes; signs out other sessions; login is then password-only', async () => {
  const u = await withMfa(); tick();
  const other = await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: (await loginStep1(u.email)).json.mfaToken, code: codeNow(u.secret) } });
  assert.equal(other.status, 200); tick();
  const disable = (body: object) => api('POST', '/api/v1/auth/mfa/disable', { token: u.token, body });
  assert.equal((await disable({ password: 'wrong-password-1', code: codeNow(u.secret) })).json.error.code, 'invalid_credentials');
  assert.equal((await disable({ password: PW, code: '000000' })).json.error.code, 'invalid_code');
  assert.equal((await disable({ password: PW })).status, 400);
  assert.equal((await api('POST', '/api/v1/auth/mfa/disable', { body: { password: PW, code: codeNow(u.secret) } })).status, 401, 'needs a session too');
  assert.equal((await disable({ password: PW, code: codeNow(u.secret) })).status, 204);
  assert.equal((await db.query('SELECT count(*)::int n FROM user_mfa WHERE user_id = $1', [u.id])).rows[0].n, 0, 'secret gone');
  assert.equal((await db.query('SELECT count(*)::int n FROM mfa_recovery_codes WHERE user_id = $1', [u.id])).rows[0].n, 0);
  assert.equal((await api('GET', '/api/v1/users/me', { token: u.token })).json.mfaEnabled, false);
  assert.equal((await api('GET', '/api/v1/users/me', { token: u.token })).status, 200, 'the current session survives');
  assert.equal((await api('GET', '/api/v1/users/me', { token: other.json.token })).status, 401, 'the other session is signed out');
  const l = await loginStep1(u.email); assert.equal(l.status, 200); assert.ok(l.json.token && !l.json.mfaRequired);
});

test('the database keeps mfa_enabled honest and secrets bound to their owner', async () => {
  const plain = await signUp();
  await assert.rejects(db.query('UPDATE users SET mfa_enabled = true WHERE id = $1', [plain.id]), /must reflect a confirmed second factor/);
  const u = await withMfa();
  await assert.rejects(db.query('UPDATE users SET mfa_enabled = false WHERE id = $1', [u.id]), /must reflect a confirmed second factor/);
  // A ciphertext copied from another account cannot be read: sign-in fails cleanly (401, not 500) and is audited.
  const victim = await withMfa(); const thief = await withMfa();
  await db.query('UPDATE user_mfa SET secret_enc = (SELECT secret_enc FROM user_mfa WHERE user_id = $1) WHERE user_id = $2', [victim.id, thief.id]);
  tick();
  const ch = (await loginStep1(thief.email)).json.mfaToken;
  const r = await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch, code: codeNow(victim.secret) } });
  assert.equal(r.status, 401);
  assert.equal((await db.query(`SELECT count(*)::int n FROM audit_events WHERE action = 'mfa.secret_unreadable' AND actor_id = $1`, [thief.id])).rows[0].n, 1);
});

test('without an encryption key, two-factor setup is refused (503) rather than storing secrets unprotected; other sign-in is unaffected', async () => {
  const u = await signUp();
  const r = await api('POST', '/api/v1/auth/mfa/setup', { token: u.token, url: baseNoKey });
  assert.equal(r.status, 503); assert.equal(r.json.error.code, 'mfa_unavailable');
  assert.equal((await db.query('SELECT count(*)::int n FROM user_mfa WHERE user_id = $1', [u.id])).rows[0].n, 0);
  assert.equal((await api('POST', '/api/v1/auth/login', { url: baseNoKey, body: { email: u.email, password: PW } })).status, 200);
  const m = await withMfa();   // enabled via the keyed server; the keyless server must fail closed for it
  const step1 = await api('POST', '/api/v1/auth/login', { url: baseNoKey, body: { email: m.email, password: PW } });
  assert.equal(step1.json.mfaRequired, true);
  assert.equal((await api('POST', '/api/v1/auth/mfa/verify', { url: baseNoKey, body: { mfaToken: step1.json.mfaToken, code: codeNow(m.secret, 1) } })).status, 503);
  assert.equal((await api('POST', '/api/v1/auth/mfa/verify', { url: baseNoKey, body: { mfaToken: step1.json.mfaToken, recoveryCode: m.recoveryCodes[0] } })).status, 200, 'a recovery code still works if the key is lost');
});

test('audit trail records the whole lifecycle without any secret, code or recovery code; chain intact', async () => {
  const u = await withMfa(); tick();
  const ch = (await loginStep1(u.email)).json.mfaToken;
  await api('POST', '/api/v1/auth/mfa/verify', { body: { mfaToken: ch, recoveryCode: u.recoveryCodes[0] } });
  tick();
  const acts = (await db.query(`SELECT action, details FROM audit_events WHERE actor_id = $1 ORDER BY seq`, [u.id])).rows;
  const names = acts.map((a) => a.action);
  for (const want of ['mfa.setup_started', 'mfa.enabled', 'auth.mfa_challenge', 'auth.login']) assert.ok(names.includes(want), `missing ${want}: ${names}`);
  assert.equal(acts.find((a) => a.action === 'auth.login' && a.details.mfa)?.details.mfa, 'recovery');
  const dump = JSON.stringify((await db.query('SELECT details FROM audit_events')).rows);
  const secretB32 = Buffer.from(u.secret).toString('hex');
  assert.ok(!dump.includes(secretB32) && !u.recoveryCodes.some((c) => dump.includes(c) || dump.includes(c.replace('-', ''))), 'no secrets or recovery codes in the audit trail');
  assert.equal((await db.query('SELECT audit_events_verify() AS v')).rows[0].v, null);
});
