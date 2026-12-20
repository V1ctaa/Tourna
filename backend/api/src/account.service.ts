import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DB } from './config.ts';
import type { Pool } from './db.ts';
import { audit } from './audit.ts';
import { ApiError } from './validation.ts';
import type { SecondFactor } from './validation.ts';
import { MfaService } from './mfa.service.ts';
import { verifyPasswordAsync } from '../../identity/src/password.ts';

/** Data export and account deletion (blueprint 35.1; Uganda Data Protection and Privacy Act rights of access and erasure: see docs/PRIVACY.md). */
@Injectable()
export class AccountService {
  constructor(@Inject(DB) private pool: Pool, @Inject(MfaService) private mfa: MfaService) {}

  async export(userId: string) {
    const q = async (sql: string) => (await this.pool.query(sql, [userId])).rows;
    const [user] = await q(`SELECT id, email, status, email_verified_at, mfa_enabled, date_of_birth, guardian_consent, guardian_email, created_at FROM users WHERE id = $1`);
    const [profile] = await q(`SELECT username, display_name, country_code, city, bio, avatar_url, visibility FROM user_profiles WHERE user_id = $1`);
    return {
      generatedAt: new Date().toISOString(),
      note: 'A copy of the personal data Global Arena holds about you. Password hashes, session tokens and two-factor secrets are deliberately not included.',
      account: user, profile,
      previousUsernames: await q(`SELECT username, changed_at FROM username_history WHERE user_id = $1 ORDER BY changed_at`),
      roles: await q(`SELECT role_code, scope_id, granted_at, revoked_at FROM user_roles WHERE user_id = $1 ORDER BY granted_at`),
      organisationMemberships: await q(`SELECT m.organisation_id, o.name, m.joined_at, m.left_at FROM organisation_members m JOIN organisations o ON o.id = m.organisation_id WHERE m.user_id = $1`),
      tournamentEntries: await q(`SELECT tournament_id, display_name, seed, status, registered_at FROM tournament_participants WHERE user_id = $1`),
      sessions: await q(`SELECT device, created_at, expires_at, revoked_at FROM user_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`),
      activityLog: await q(`SELECT occurred_at, action, entity_type, entity_id FROM audit_events WHERE actor_id = $1 ORDER BY seq DESC LIMIT 1000`),
    };
  }

  /**
   * Erases what identifies the person and keeps what the platform must keep: the row itself (so match and tournament history stay intact, now
   * pseudonymous) and the tamper-evident audit trail (which holds only the user id, hashed emails and addresses).
   */
  async delete(userId: string, password: string, sf: SecondFactor, sessionId: string) {
    const u = (await this.pool.query('SELECT password_hash, email, mfa_enabled FROM users WHERE id = $1', [userId])).rows[0];
    if (!(await verifyPasswordAsync(password, u.password_hash))) throw new ApiError(401, 'invalid_credentials', 'Password is incorrect.');
    if (u.mfa_enabled) {
      if (sf.code === undefined && sf.recoveryCode === undefined) throw new ApiError(400, 'validation_error', 'Request validation failed', { code: 'a code or a recovery code is required' });
      await this.mfa.checkSecondFactor(userId, sf);
    }
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
      const last = (await c.query(
        `SELECT r.scope_id FROM user_roles r WHERE r.role_code = 'organiser' AND r.revoked_at IS NULL AND r.scope_id IN
           (SELECT scope_id FROM user_roles WHERE user_id = $1 AND role_code = 'organiser' AND revoked_at IS NULL)
         GROUP BY r.scope_id HAVING count(*) = 1`, [userId])).rowCount;
      if (last) throw new ApiError(409, 'last_organiser', 'You are the only organiser of an organisation. Make someone else an organiser (or leave the organisation) first.');
      const admins = (await c.query(`SELECT count(*)::int n FROM user_roles r JOIN users x ON x.id = r.user_id WHERE r.role_code = 'platform_admin' AND r.revoked_at IS NULL AND x.status = 'active' AND r.user_id <> $1`, [userId])).rows[0].n;
      const isAdmin = (await c.query(`SELECT 1 FROM user_roles WHERE user_id = $1 AND role_code = 'platform_admin' AND revoked_at IS NULL`, [userId])).rowCount;
      if (isAdmin && admins === 0) throw new ApiError(409, 'last_admin', 'You are the only platform administrator. Appoint another one first.');
      await c.query('UPDATE organisation_members SET left_at = now() WHERE user_id = $1 AND left_at IS NULL', [userId]);   // a trigger revokes their organisation roles
      await c.query('UPDATE user_roles SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
      await c.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
      for (const t of ['mfa_recovery_codes', 'user_mfa', 'mfa_challenges', 'email_verification_tokens', 'guardian_consent_tokens', 'idempotency_keys', 'username_history']) await c.query(`DELETE FROM ${t} WHERE user_id = $1`, [userId]);
      await c.query(`UPDATE email_outbox SET to_email = 'deleted@invalid', payload = '{}', failed_at = now(), last_error = 'account deleted' WHERE sent_at IS NULL AND failed_at IS NULL AND lower(to_email) IN (lower($1), (SELECT lower(guardian_email) FROM users WHERE id = $2))`, [u.email, userId]);
      const short = userId.replace(/-/g, '').slice(0, 10);
      await c.query(`UPDATE user_profiles SET username = $2, display_name = 'Deleted user', country_code = NULL, city = NULL, bio = NULL, avatar_url = NULL, visibility = 'private' WHERE user_id = $1`, [userId, `deleted_${short}`]);
      await c.query(`UPDATE users SET status = 'deleted', email = $2, password_hash = $3, date_of_birth = NULL, guardian_email = NULL, email_verified_at = NULL, updated_at = now() WHERE id = $1`,
        [userId, `deleted+${short}@invalid`, `deleted$${randomBytes(16).toString('hex')}`]);
      await audit(c, { actorId: userId, action: 'user.deleted', entityType: 'user', entityId: userId, details: { sessionId } });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }
}
