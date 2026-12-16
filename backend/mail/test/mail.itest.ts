// Mail delivery tests against a real SMTP server (smtp-server) and a real PostgreSQL. Includes the full loop: register -> queued email ->
// worker sends it -> the token in the email verifies the account.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import nodemailer from 'nodemailer';
import { SMTPServer } from 'smtp-server';
import { simpleParser } from 'mailparser';
import pg from 'pg';
import { createApp } from '../../api/src/app.ts';
import { configFromEnv } from '../../api/src/config.ts';
import { defaultMailConfig, processOutbox, render } from '../src/worker.ts';
import type { MailConfig, Transport } from '../src/worker.ts';

const db = new pg.Pool({ max: 5 });
const servers: SMTPServer[] = [];
// Earlier API tests leave unsent emails in the queue. Clear them so each test here sees only its own rows (test database only).
before(async () => {
  if (!/test/.test(process.env.PGDATABASE ?? '')) throw new Error('refusing to clear the email queue outside a test database');
  await db.query(`UPDATE email_outbox SET sent_at = now(), payload = '{}' WHERE sent_at IS NULL AND failed_at IS NULL`);
});
after(async () => { for (const s of servers) await new Promise((r) => s.close(() => r(null))); await db.end(); });

const cfg: MailConfig = { ...defaultMailConfig(), from: 'Global Arena <no-reply@arena.test>', publicUrl: 'https://arena.test', maxAttempts: 3, baseBackoffSec: 60, batch: 50 };
const newToken = () => randomBytes(32).toString('base64url');
const uniq = () => randomUUID().replace(/-/g, '').slice(0, 10);
const queue = async (to: string, token = newToken(), template = 'verify_email') =>
  (await db.query(`INSERT INTO email_outbox(to_email, template, payload) VALUES ($1,$2,$3) RETURNING id`, [to, template, JSON.stringify({ token })])).rows[0].id as number;
const row = async (id: number) => (await db.query('SELECT * FROM email_outbox WHERE id = $1', [id])).rows[0];

async function smtp() {
  const messages: any[] = [];
  const server = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS', 'AUTH'], onData(stream, _s, cb) { simpleParser(stream).then((m) => { messages.push(m); cb(); }).catch(cb); } });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  servers.push(server);
  const port = (server.server.address() as AddressInfo).port;
  const transport = nodemailer.createTransport({ host: '127.0.0.1', port, secure: false, tls: { rejectUnauthorized: false }, ignoreTLS: true }) as Transport;
  return { messages, transport, port };
}
const deadTransport = () => nodemailer.createTransport({ host: '127.0.0.1', port: 1, secure: false, connectionTimeout: 2000 }) as Transport;

test('delivers a verification email with the right recipient, subject and link, then marks it sent and purges the token', async () => {
  const s = await smtp(); const to = `ann${uniq()}@example.com`; const token = newToken(); const id = await queue(to, token);
  const r = await processOutbox(db, s.transport, cfg);
  assert.ok(r.sent >= 1);
  const m = s.messages.find((x) => x.to.value[0].address === to)!;
  assert.ok(m, 'message arrived'); assert.equal(m.subject, 'Verify your email address'); assert.match(m.from.text, /no-reply@arena\.test/);
  assert.ok(m.text.includes(`https://arena.test/verify-email?token=${token}`)); assert.ok(m.html.includes(`https://arena.test/verify-email?token=${token}`));
  const after = await row(id);
  assert.notEqual(after.sent_at, null); assert.equal(after.attempts, 1); assert.deepEqual(after.payload, {}, 'the raw token is gone from the database once sent'); assert.equal(after.last_error, null);
  assert.equal((await processOutbox(db, s.transport, cfg)).sent, 0, 'a sent message is never sent again');
});

test('failures are retried with growing delays, then given up on; nothing is lost or sent twice', async () => {
  const id = await queue(`retry${uniq()}@example.com`);
  const c2 = { ...cfg, maxAttempts: 2 };
  assert.equal((await processOutbox(db, deadTransport(), c2)).retrying >= 1, true);
  let r = await row(id);
  assert.equal(r.attempts, 1); assert.ok(r.next_attempt_at > new Date(), 'next attempt is in the future'); assert.ok(r.last_error); assert.ok(r.payload.token, 'token kept while still retrying'); assert.equal(r.failed_at, null);
  const before = r.next_attempt_at;
  assert.equal((await row(id)).attempts, 1); await processOutbox(db, deadTransport(), c2); assert.equal((await row(id)).attempts, 1, 'backoff respected: not retried early');
  await db.query(`UPDATE email_outbox SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [id]);
  await processOutbox(db, deadTransport(), c2);
  r = await row(id);
  assert.equal(r.attempts, 2); assert.notEqual(r.failed_at, null, 'gave up after max attempts'); assert.deepEqual(r.payload, {}); assert.equal(r.sent_at, null); assert.ok(before);
  await db.query(`UPDATE email_outbox SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [id]);
  await processOutbox(db, deadTransport(), c2); assert.equal((await row(id)).attempts, 2, 'a failed message is not retried');
});

test('a recovered server delivers a message that failed earlier', async () => {
  const s = await smtp(); const to = `late${uniq()}@example.com`; const id = await queue(to);
  await processOutbox(db, deadTransport(), cfg);
  await db.query(`UPDATE email_outbox SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [id]);
  await processOutbox(db, s.transport, cfg);
  assert.ok(s.messages.some((m) => m.to.value[0].address === to)); assert.notEqual((await row(id)).sent_at, null);
});

test('two workers running at once never send the same message twice (row locking)', async () => {
  const s = await smtp(); const tag = uniq(); const ids: number[] = [];
  for (let i = 0; i < 12; i++) ids.push(await queue(`par${i}_${tag}@example.com`));
  const [a, b] = await Promise.all([processOutbox(db, s.transport, { ...cfg, batch: 12 }), processOutbox(db, s.transport, { ...cfg, batch: 12 })]);
  assert.equal(a.sent + b.sent, 12);
  const mine = s.messages.filter((m) => m.to.value[0].address.includes(tag));
  assert.equal(mine.length, 12); assert.equal(new Set(mine.map((m) => m.to.value[0].address)).size, 12, 'each recipient exactly once');
});

test('unsafe recipient addresses (header injection) are never sent; malformed tokens and unknown templates fail', async () => {
  const s = await smtp();
  const bad = await queue('victim@example.com\r\nBcc: attacker@evil.example');
  const bad2 = await queue('a b@example.com');
  const noTok = await db.query(`INSERT INTO email_outbox(to_email, template, payload) VALUES ('ok@example.com','verify_email','{"token":"x"}') RETURNING id`);
  const noTpl = await queue('ok2@example.com', newToken(), 'verify_email'); await db.query(`ALTER TABLE email_outbox DROP CONSTRAINT IF EXISTS email_outbox_template_check`); await db.query(`UPDATE email_outbox SET template = 'nonsense' WHERE id = $1`, [noTpl]);
  await processOutbox(db, s.transport, { ...cfg, maxAttempts: 1 });
  for (const id of [bad, bad2]) { const r = await row(id); assert.notEqual(r.failed_at, null); assert.equal(r.last_error, 'invalid recipient address'); assert.deepEqual(r.payload, {}); }
  assert.notEqual((await row(noTok.rows[0].id)).failed_at, null); assert.notEqual((await row(noTpl)).failed_at, null);
  assert.ok(!s.messages.some((m) => /attacker|victim|nonsense/.test(JSON.stringify(m.to) + (m.headers?.get('bcc') ?? ''))), 'nothing reached the server');
});

test('html output is escaped and the link uses the configured public address', () => {
  const r = render('verify_email', { token: newToken() }, { ...cfg, publicUrl: 'https://x.example/app' });
  assert.match(r.text, /https:\/\/x\.example\/app\/verify-email\?token=/);
  assert.throws(() => render('verify_email', { token: '"><script>alert(1)</script>' }, cfg), /malformed/);
});

test('full loop: register, the worker sends the email, the token inside it verifies the account, and the stored token is purged', async () => {
  const s = await smtp();
  const { app, pool } = await createApp({ ...configFromEnv(), trustProxy: true, registerMaxPerIp: 1000 });
  await app.listen(0, '127.0.0.1'); const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  try {
    const email = `loop${uniq()}@example.com`;
    const reg = await fetch(`${base}/api/v1/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.7.7.7' }, body: JSON.stringify({ email, password: 'correct-horse-battery', username: `loop_${uniq()}`, displayName: 'Loop' }) });
    assert.equal(reg.status, 201); const { token: session, user } = await reg.json() as any;
    await processOutbox(db, s.transport, cfg);
    const m = s.messages.find((x) => x.to.value[0].address === email)!; assert.ok(m, 'the email was delivered');
    const token = /token=([A-Za-z0-9_-]+)/.exec(m.text)![1];
    const v = await fetch(`${base}/api/v1/auth/verify-email`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    assert.equal(v.status, 204);
    const me = await (await fetch(`${base}/api/v1/users/me`, { headers: { authorization: `Bearer ${session}` } })).json() as any;
    assert.equal(me.emailVerified, true); assert.equal(me.id, user.id);
    assert.equal((await db.query(`SELECT payload FROM email_outbox WHERE to_email = $1`, [email])).rows[0].payload.token, undefined, 'no token left in the outbox');
  } finally { await app.close(); await pool.end(); }
});
