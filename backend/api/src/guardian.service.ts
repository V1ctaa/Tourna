import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { CONFIG, DB } from './config.ts';
import type { ApiConfig } from './config.ts';
import type { Client, Pool } from './db.ts';
import { audit, sha256 } from './audit.ts';
import { ApiError } from './validation.ts';
import { LIMITERS } from './limiters.ts';
import type { AsyncLimiter, LimiterFactory } from './limiters.ts';

const TTL_DAYS = 7;
const invalid = () => new ApiError(400, 'invalid_token', 'This approval link is invalid or has expired.');

/** Parent/guardian approval for under-18 accounts (blueprint 35.1). The guardian proves control of the address they were given by following the emailed link. */
@Injectable()
export class GuardianService {
  private resends: AsyncLimiter;
  constructor(@Inject(DB) private pool: Pool, @Inject(CONFIG) private cfg: ApiConfig, @Inject(LIMITERS) limiters: LimiterFactory) { this.resends = limiters.make('guardian_resend', cfg.resendMaxPerHour, 60 * 60 * 1000); }

  async issue(db: Client | Pool, userId: string, guardianEmail: string, childName: string): Promise<void> {
    await db.query(`UPDATE guardian_consent_tokens SET invalidated_at = now() WHERE user_id = $1 AND used_at IS NULL AND invalidated_at IS NULL`, [userId]);
    const token = randomBytes(32).toString('base64url');
    await db.query(`INSERT INTO guardian_consent_tokens(user_id, guardian_email, token_hash, expires_at) VALUES ($1,$2,$3,$4)`, [userId, guardianEmail, sha256(token), new Date(Date.now() + TTL_DAYS * 86_400_000)]);
    await db.query(`INSERT INTO email_outbox(to_email, template, payload) VALUES ($1,'guardian_consent',$2)`, [guardianEmail, JSON.stringify({ token, childName })]);
  }

  private async live(db: Pool | Client, token: string, lock = false) {
    const r = await db.query(
      `SELECT t.id, t.user_id, u.guardian_consent, p.display_name FROM guardian_consent_tokens t JOIN users u ON u.id = t.user_id JOIN user_profiles p ON p.user_id = t.user_id
       WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.invalidated_at IS NULL AND t.expires_at > now() AND u.status <> 'deleted' ${lock ? 'FOR UPDATE OF t' : ''}`, [sha256(token)]);
    return r.rows[0] as { id: string; user_id: string; guardian_consent: string; display_name: string } | undefined;
  }

  /** What the guardian sees before deciding: only the young person's display name. */
  async lookup(token: string) { const t = await this.live(this.pool, token); if (!t || t.guardian_consent !== 'pending') throw invalid(); return { childDisplayName: t.display_name }; }

  async decide(token: string, decision: 'approve' | 'decline') {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const t = await this.live(c, token, true);
      if (!t || t.guardian_consent !== 'pending') { await c.query('ROLLBACK'); throw invalid(); }
      await c.query('UPDATE guardian_consent_tokens SET used_at = now() WHERE id = $1', [t.id]);
      if (decision === 'approve') await c.query(`UPDATE users SET guardian_consent = 'granted', updated_at = now() WHERE id = $1`, [t.user_id]);
      else {
        await c.query(`UPDATE users SET guardian_consent = 'denied', status = 'suspended', suspended_reason = 'guardian declined consent', updated_at = now() WHERE id = $1`, [t.user_id]);
        await c.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [t.user_id]);
      }
      await audit(c, { actorId: null, action: decision === 'approve' ? 'guardian.consent_granted' : 'guardian.consent_declined', entityType: 'user', entityId: t.user_id });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }

  async resend(userId: string) {
    const u = (await this.pool.query(`SELECT u.guardian_consent, u.guardian_email, p.display_name FROM users u JOIN user_profiles p ON p.user_id = u.id WHERE u.id = $1`, [userId])).rows[0];
    if (u.guardian_consent !== 'pending' || !u.guardian_email) throw new ApiError(409, 'no_consent_pending', 'No guardian approval is pending for this account.');
    const rl = await this.resends.check(userId);
    if (!rl.allowed) { const e = new ApiError(429, 'too_many_attempts', 'Too many requests. Try again later.'); (e as ApiError & { retryAfterSec?: number }).retryAfterSec = rl.retryAfterSec; throw e; }
    await this.resends.hit(userId);
    const c = await this.pool.connect();
    try { await c.query('BEGIN'); await this.issue(c, userId, u.guardian_email, u.display_name); await audit(c, { actorId: userId, action: 'guardian.consent_resent', entityType: 'user', entityId: userId }); await c.query('COMMIT'); }
    catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
}
