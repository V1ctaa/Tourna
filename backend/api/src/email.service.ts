import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { CONFIG, DB } from './config.ts';
import type { ApiConfig } from './config.ts';
import type { Client, Pool } from './db.ts';
import { audit, sha256 } from './audit.ts';
import { ApiError } from './validation.ts';
import { RateLimiter } from './ratelimit.ts';

@Injectable()
export class EmailVerificationService {
  private resends: RateLimiter;
  constructor(@Inject(DB) private pool: Pool, @Inject(CONFIG) private cfg: ApiConfig) {
    this.resends = new RateLimiter(cfg.resendMaxPerHour, 60 * 60 * 1000);
  }

  /** Supersedes any earlier tokens for the user and queues one email. Runs inside the caller's transaction. */
  async issue(db: Client | Pool, userId: string, email: string): Promise<void> {
    await db.query(`UPDATE email_verification_tokens SET invalidated_at = now() WHERE user_id = $1 AND used_at IS NULL AND invalidated_at IS NULL`, [userId]);
    const token = randomBytes(32).toString('base64url');
    const expires = new Date(Date.now() + this.cfg.emailTokenTtlHours * 3600_000);
    await db.query(`INSERT INTO email_verification_tokens(user_id, email, token_hash, expires_at) VALUES ($1,$2,$3,$4)`, [userId, email, sha256(token), expires]);
    await db.query(`INSERT INTO email_outbox(to_email, template, payload) VALUES ($1,'verify_email',$2)`, [email, JSON.stringify({ token })]);
  }

  async verify(token: string): Promise<void> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const { rows } = await c.query(
        `SELECT t.id, t.user_id, t.email FROM email_verification_tokens t
         WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.invalidated_at IS NULL AND t.expires_at > now() FOR UPDATE`, [sha256(token)]);
      const t = rows[0];
      if (!t) { await c.query('ROLLBACK'); throw new ApiError(400, 'invalid_token', 'This verification link is invalid or has expired.'); }
      const u = await c.query(`UPDATE users SET email_verified_at = now(), updated_at = now() WHERE id = $1 AND lower(email) = lower($2) AND status = 'active' RETURNING id`, [t.user_id, t.email]);
      if (!u.rowCount) { await c.query('ROLLBACK'); throw new ApiError(400, 'invalid_token', 'This verification link is invalid or has expired.'); }
      await c.query('UPDATE email_verification_tokens SET used_at = now() WHERE id = $1', [t.id]);
      await audit(c, { actorId: t.user_id, action: 'user.email_verified', entityType: 'user', entityId: t.user_id });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }

  async resend(userId: string): Promise<void> {
    const u = (await this.pool.query('SELECT email, email_verified_at FROM users WHERE id = $1', [userId])).rows[0];
    if (u.email_verified_at) throw new ApiError(409, 'already_verified', 'Your email address is already verified.');   // checked first: no point rate-limiting someone who is done
    const rl = this.resends.check(userId);
    if (!rl.allowed) { const e = new ApiError(429, 'too_many_attempts', 'Too many requests. Try again later.'); (e as ApiError & { retryAfterSec?: number }).retryAfterSec = rl.retryAfterSec; throw e; }
    this.resends.hit(userId);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await this.issue(c, userId, u.email);
      await audit(c, { actorId: userId, action: 'user.email_verification_resent', entityType: 'user', entityId: userId });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
}
