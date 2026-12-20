// Delivers queued emails (email_outbox) over SMTP: provider-neutral (any SMTP service works). At-least-once delivery: if the process dies
// after a message is sent but before the database commit, that message is sent again on the next run.
import nodemailer from 'nodemailer';
import type { Pool } from 'pg';

export interface Transport { sendMail(m: { from: string; to: string; subject: string; text: string; html: string }): Promise<unknown> }
export interface MailConfig { from: string; publicUrl: string; maxAttempts: number; baseBackoffSec: number; batch: number }
export const defaultMailConfig = (env = process.env): MailConfig => ({
  from: env.ARENA_MAIL_FROM ?? 'Global Arena <no-reply@localhost>', publicUrl: (env.ARENA_PUBLIC_URL ?? 'http://localhost:3001').replace(/\/+$/, ''),
  maxAttempts: Number(env.ARENA_MAIL_MAX_ATTEMPTS ?? 5), baseBackoffSec: Number(env.ARENA_MAIL_BACKOFF_SEC ?? 60), batch: Number(env.ARENA_MAIL_BATCH ?? 20),
});

export function createTransport(env = process.env): Transport {
  if (!env.ARENA_SMTP_HOST) throw new Error('ARENA_SMTP_HOST is not set');
  return nodemailer.createTransport({
    host: env.ARENA_SMTP_HOST, port: Number(env.ARENA_SMTP_PORT ?? 587), secure: env.ARENA_SMTP_SECURE === '1',
    auth: env.ARENA_SMTP_USER ? { user: env.ARENA_SMTP_USER, pass: env.ARENA_SMTP_PASS ?? '' } : undefined,
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  }) as Transport;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const ADDRESS = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;   // no whitespace or control characters: blocks header injection

export function render(template: string, payload: Record<string, unknown>, cfg: MailConfig) {
  if (template === 'verify_email') {
    const token = String(payload.token ?? '');
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) throw new Error('missing or malformed token');
    const link = `${cfg.publicUrl}/verify-email?token=${token}`;
    return {
      subject: 'Verify your email address',
      text: `Welcome to Global Arena.\n\nConfirm your email address by opening this link and pressing the button:\n${link}\n\nIf you did not create an account, you can ignore this message.\n`,
      html: `<p>Welcome to Global Arena.</p><p>Confirm your email address by opening <a href="${esc(link)}">this link</a> and pressing the button.</p><p>If you did not create an account, you can ignore this message.</p>`,
    };
  }
  if (template === 'guardian_consent') {
    const token = String(payload.token ?? ''); const child = String(payload.childName ?? 'a young person').slice(0, 80);
    if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) throw new Error('missing or malformed token');
    const link = `${cfg.publicUrl}/guardian-consent?token=${token}`;
    return {
      subject: 'Your approval is needed: a young person registered on Global Arena',
      text: `${child} has registered on Global Arena and gave this address as their parent or guardian.\n\nBecause they are under 18, their account stays limited until you approve it. Please review and choose to approve or decline:\n${link}\n\nThe link works for 7 days. If you do not know this person, decline or ignore this message.\n`,
      html: `<p>${esc(child)} has registered on Global Arena and gave this address as their parent or guardian.</p><p>Because they are under 18, their account stays limited until you approve it. <a href="${esc(link)}">Review and choose to approve or decline</a>.</p><p>The link works for 7 days. If you do not know this person, decline or ignore this message.</p>`,
    };
  }
  throw new Error(`unknown template ${template}`);
}

export async function processOutbox(pool: Pool, transport: Transport, cfg: MailConfig = defaultMailConfig()) {
  const out = { sent: 0, retrying: 0, failed: 0 };
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const { rows } = await c.query(
      `SELECT id, to_email, template, payload, attempts FROM email_outbox
       WHERE sent_at IS NULL AND failed_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= now())
       ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`, [cfg.batch]);
    for (const r of rows) {
      if (!ADDRESS.test(r.to_email)) {
        await c.query(`UPDATE email_outbox SET failed_at = now(), last_error = 'invalid recipient address', payload = '{}' WHERE id = $1`, [r.id]); out.failed++; continue;
      }
      try {
        const m = render(r.template, r.payload, cfg);
        await transport.sendMail({ from: cfg.from, to: r.to_email, ...m });
        await c.query(`UPDATE email_outbox SET sent_at = now(), attempts = attempts + 1, last_error = NULL, payload = '{}' WHERE id = $1`, [r.id]);   // the token is purged once sent
        out.sent++;
      } catch (e: any) {
        const attempts = r.attempts + 1;
        const msg = String(e?.message ?? e).replace(/[\r\n]+/g, ' ').slice(0, 300);
        if (attempts >= cfg.maxAttempts) { await c.query(`UPDATE email_outbox SET attempts = $2, failed_at = now(), last_error = $3, payload = '{}' WHERE id = $1`, [r.id, attempts, msg]); out.failed++; }
        else { await c.query(`UPDATE email_outbox SET attempts = $2, last_error = $3, next_attempt_at = now() + ($4 || ' seconds')::interval WHERE id = $1`, [r.id, attempts, msg, String(cfg.baseBackoffSec * 2 ** (attempts - 1))]); out.retrying++; }
      }
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  return out;
}
