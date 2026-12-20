import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { CONFIG, DB } from './config.ts';
import type { ApiConfig } from './config.ts';
import type { Pool } from './db.ts';
import { audit, sha256 } from './audit.ts';
import { ApiError } from './validation.ts';
import type { SecondFactor } from './validation.ts';
import type { AsyncLimiter, LimiterFactory } from './limiters.ts';
import { base32Encode, generateRecoveryCodes, generateSecret, normaliseRecoveryCode, otpauthUrl, verifyTotp } from '../../identity/src/totp.ts';
import { decryptWithKeyring, encryptWithKeyring } from '../../identity/src/secretbox.ts';
import type { Keyring } from '../../identity/src/secretbox.ts';
import { verifyPasswordAsync } from '../../identity/src/password.ts';

const CHALLENGE_TTL_MS = 5 * 60 * 1000;
const CHALLENGE_MAX_ATTEMPTS = 5;
const invalid = () => new ApiError(401, 'invalid_code', 'That code is not valid.');

@Injectable()
export class MfaService {
  private failures: AsyncLimiter;   // wrong second factors per user, across all routes
  constructor(@Inject(DB) private pool: Pool, @Inject(CONFIG) private cfg: ApiConfig, limiters: LimiterFactory) { this.failures = limiters.make('mfa_failures', 10, 15 * 60 * 1000); }
  private now(): number { return (this.cfg.clock ?? Date.now)(); }

  /** Decrypts a stored secret. If it cannot be read (wrong key, or a ciphertext copied from another account) the attempt fails cleanly and is audited. */
  private async secretFor(userId: string, enc: string): Promise<Buffer> {
    try { return decryptWithKeyring(enc, this.ring(), userId); }
    catch (e) {
      if (e instanceof ApiError) throw e;
      await this.failures.hit(userId);
      await audit(this.pool, { actorId: userId, action: 'mfa.secret_unreadable', entityType: 'user', entityId: userId });
      throw invalid();
    }
  }

  private ring(): Keyring {
    const r = this.cfg.mfaKeyring ?? (this.cfg.mfaKey ? { current: { id: 'v1', key: this.cfg.mfaKey }, byId: new Map([['v1', this.cfg.mfaKey]]) } : null);
    if (!r) throw new ApiError(503, 'mfa_unavailable', 'Two-factor authentication is not configured on this server.');
    return r;
  }
  private async blocked(userId: string) {
    const r = await this.failures.check(userId);
    if (!r.allowed) { const e = new ApiError(429, 'too_many_attempts', 'Too many incorrect codes. Try again later.'); (e as ApiError & { retryAfterSec?: number }).retryAfterSec = r.retryAfterSec; throw e; }
  }

  async setup(userId: string) {
    const ring = this.ring();
    const u = (await this.pool.query('SELECT email, email_verified_at FROM users WHERE id = $1', [userId])).rows[0];
    if (!u.email_verified_at) throw new ApiError(403, 'email_not_verified', 'Verify your email address before enabling two-factor authentication.');
    const secret = generateSecret();
    const r = await this.pool.query(
      `INSERT INTO user_mfa(user_id, secret_enc) VALUES ($1,$2)
       ON CONFLICT (user_id) DO UPDATE SET secret_enc = EXCLUDED.secret_enc, last_counter = NULL, created_at = now() WHERE user_mfa.confirmed_at IS NULL`,
      [userId, encryptWithKeyring(secret, ring, userId)]);
    if (!r.rowCount) throw new ApiError(409, 'mfa_already_enabled', 'Two-factor authentication is already enabled.');
    await audit(this.pool, { actorId: userId, action: 'mfa.setup_started', entityType: 'user', entityId: userId });
    return { secret: base32Encode(secret), otpauthUrl: otpauthUrl({ issuer: this.cfg.mfaIssuer, account: u.email, secret }) };
  }

  /** Checks one second factor for a user, consuming it. Throws 401 invalid_code on any failure. */
  async checkSecondFactor(userId: string, sf: SecondFactor, requireConfirmed = true): Promise<'totp' | 'recovery'> {
    await this.blocked(userId);
    // Recovery codes are hashes and need no encryption key, so they keep working even if the key is lost; the TOTP path below fails closed (503) without one.
    if (sf.recoveryCode !== undefined) {
      const r = await this.pool.query(
        `UPDATE mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id`,
        [userId, sha256(normaliseRecoveryCode(sf.recoveryCode))]);
      if (!r.rowCount) { await this.failures.hit(userId); throw invalid(); }
      return 'recovery';
    }
    const row = (await this.pool.query(`SELECT secret_enc, last_counter, confirmed_at FROM user_mfa WHERE user_id = $1`, [userId])).rows[0];
    if (!row || (requireConfirmed && !row.confirmed_at)) { await this.failures.hit(userId); throw invalid(); }
    const counter = verifyTotp(await this.secretFor(userId, row.secret_enc), sf.code ?? '', this.now(), { afterCounter: row.last_counter === null ? null : Number(row.last_counter) });
    if (counter === null) { await this.failures.hit(userId); throw invalid(); }
    // Atomic replay guard: only one request can advance last_counter to this value.
    const adv = await this.pool.query(`UPDATE user_mfa SET last_counter = $2 WHERE user_id = $1 AND (last_counter IS NULL OR last_counter < $2) RETURNING user_id`, [userId, counter]);
    if (!adv.rowCount) { await this.failures.hit(userId); throw invalid(); }
    return 'totp';
  }

  private async newRecoveryCodes(c: { query: Pool['query'] }, userId: string): Promise<string[]> {
    const codes = generateRecoveryCodes();
    await c.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [userId]);
    for (const code of codes) await c.query('INSERT INTO mfa_recovery_codes(user_id, code_hash) VALUES ($1,$2)', [userId, sha256(normaliseRecoveryCode(code))]);
    return codes;
  }

  async confirm(userId: string, code: string) {
    await this.blocked(userId);
    const row = (await this.pool.query(`SELECT secret_enc, confirmed_at FROM user_mfa WHERE user_id = $1`, [userId])).rows[0];
    if (!row) throw new ApiError(409, 'mfa_not_started', 'Start two-factor setup first.');
    if (row.confirmed_at) throw new ApiError(409, 'mfa_already_enabled', 'Two-factor authentication is already enabled.');
    const counter = verifyTotp(await this.secretFor(userId, row.secret_enc), code, this.now());
    if (counter === null) { await this.failures.hit(userId); throw new ApiError(400, 'invalid_code', 'That code is not valid. Check the time on your device and try again.'); }
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE user_mfa SET confirmed_at = now(), last_counter = $2 WHERE user_id = $1', [userId, counter]);   // trigger flips users.mfa_enabled
      const codes = await this.newRecoveryCodes(c, userId);
      await audit(c, { actorId: userId, action: 'mfa.enabled', entityType: 'user', entityId: userId });
      await c.query('COMMIT');
      return { recoveryCodes: codes };
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }

  async regenerateRecoveryCodes(userId: string, code: string) {
    await this.checkSecondFactor(userId, { code });
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const codes = await this.newRecoveryCodes(c, userId);
      await audit(c, { actorId: userId, action: 'mfa.recovery_codes_regenerated', entityType: 'user', entityId: userId });
      await c.query('COMMIT');
      return { recoveryCodes: codes };
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }

  async disable(userId: string, password: string, sf: SecondFactor, keepSessionId: string) {
    await this.blocked(userId);
    const u = (await this.pool.query('SELECT password_hash FROM users WHERE id = $1', [userId])).rows[0];
    if (!(await verifyPasswordAsync(password, u.password_hash))) { await this.failures.hit(userId); throw new ApiError(401, 'invalid_credentials', 'Password is incorrect.'); }
    const used = await this.checkSecondFactor(userId, sf);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('DELETE FROM mfa_recovery_codes WHERE user_id = $1', [userId]);
      await c.query('DELETE FROM user_mfa WHERE user_id = $1', [userId]);   // trigger clears users.mfa_enabled
      await c.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL', [userId, keepSessionId]);
      await audit(c, { actorId: userId, action: 'mfa.disabled', entityType: 'user', entityId: userId, details: { via: used } });
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }

  async createChallenge(userId: string) {
    const token = randomBytes(32).toString('base64url');
    const expires = new Date(this.now() + CHALLENGE_TTL_MS);
    await this.pool.query('INSERT INTO mfa_challenges(user_id, token_hash, expires_at) VALUES ($1,$2,$3)', [userId, sha256(token), expires]);
    await audit(this.pool, { actorId: userId, action: 'auth.mfa_challenge', entityType: 'user', entityId: userId });
    return { mfaToken: token, expiresAt: expires.toISOString() };
  }

  /** Exchanges a challenge + second factor for the user id. Every attempt (right or wrong) is counted first, atomically. */
  async completeChallenge(mfaToken: string, sf: SecondFactor): Promise<{ userId: string; via: 'totp' | 'recovery' }> {
    const c = (await this.pool.query(
      `UPDATE mfa_challenges SET attempts = attempts + 1
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() AND attempts < $2 RETURNING id, user_id`, [sha256(mfaToken), CHALLENGE_MAX_ATTEMPTS])).rows[0];
    if (!c) throw new ApiError(401, 'invalid_challenge', 'This sign-in attempt has expired or was used up. Sign in again.');
    const via = await this.checkSecondFactor(c.user_id, sf);
    const used = await this.pool.query('UPDATE mfa_challenges SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id', [c.id]);
    if (!used.rowCount) throw new ApiError(401, 'invalid_challenge', 'This sign-in attempt has expired or was used up. Sign in again.');
    return { userId: c.user_id, via };
  }
}
