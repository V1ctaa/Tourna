import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { hashPasswordAsync, verifyPasswordAsync } from '../../identity/src/password.ts';
import type { Actor, RoleCode } from '../../../packages/shared-types/src/index.ts';
import { CONFIG, DB } from './config.ts';
import type { ApiConfig } from './config.ts';
import type { Pool } from './db.ts';
import { audit, sha256 } from './audit.ts';
import { ApiError, isMinor } from './validation.ts';
import type { LoginDto, RegisterDto } from './validation.ts';
import { RateLimiter } from './ratelimit.ts';
import { EmailVerificationService } from './email.service.ts';
import { MfaService } from './mfa.service.ts';

export interface AuthContext { actor: Actor; sessionId: string }
export interface SessionResult { token: string; expiresAt: string }

@Injectable()
export class AuthService {
  private loginFailures: RateLimiter;
  private loginIpFailures: RateLimiter;
  private registrations: RateLimiter;
  private dummyHash: Promise<string>;

  constructor(@Inject(DB) private pool: Pool, @Inject(CONFIG) private cfg: ApiConfig, @Inject(EmailVerificationService) private email: EmailVerificationService, @Inject(MfaService) private mfa: MfaService) {
    this.loginFailures = new RateLimiter(cfg.loginMaxFailures, cfg.loginWindowMs);
    this.loginIpFailures = new RateLimiter(cfg.loginIpMaxFailures, cfg.loginWindowMs);
    this.registrations = new RateLimiter(cfg.registerMaxPerIp, 60 * 60 * 1000);
    // Unknown emails are verified against this hash so response time does not reveal whether an account exists.
    this.dummyHash = hashPasswordAsync('dummy-password-for-timing');
    setInterval(() => { this.loginFailures.sweep(); this.loginIpFailures.sweep(); this.registrations.sweep(); }, 60_000).unref();
  }

  private tooMany(retryAfterSec: number): never {
    const e = new ApiError(429, 'too_many_attempts', 'Too many attempts. Try again later.');
    (e as ApiError & { retryAfterSec?: number }).retryAfterSec = retryAfterSec;
    throw e;
  }

  async register(dto: RegisterDto, ip: string, device?: string) {
    const rl = this.registrations.check(ip);
    if (!rl.allowed) this.tooMany(rl.retryAfterSec);
    this.registrations.hit(ip);
    const minor = isMinor(dto.dateOfBirth);
    const hash = await hashPasswordAsync(dto.password);
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      // Minors need guardian consent before they can hold anything beyond player/spectator (blueprint 35.1; policy PROPOSED, jurisdiction review OPEN).
      const u = await c.query(`INSERT INTO users(email, password_hash, date_of_birth, guardian_consent) VALUES ($1,$2,$3,$4) RETURNING id`,
        [dto.email, hash, dto.dateOfBirth ?? null, minor ? 'pending' : 'not_required']);
      const userId: string = u.rows[0].id;
      await c.query(`INSERT INTO user_profiles(user_id, username, display_name, country_code) VALUES ($1,$2,$3,$4)`, [userId, dto.username, dto.displayName, dto.countryCode ?? null]);
      await c.query(`INSERT INTO user_roles(user_id, role_code) VALUES ($1,'player')`, [userId]);
      const session = await this.createSession(c, userId, device);
      await this.email.issue(c, userId, dto.email);
      await audit(c, { actorId: userId, action: 'user.register', entityType: 'user', entityId: userId, details: { minor, ipHash: sha256(ip) } });
      await c.query('COMMIT');
      return { userId, session };
    } catch (e: any) {
      await c.query('ROLLBACK').catch(() => {});
      if (e?.code === '23505') {
        if (String(e.constraint).includes('email')) throw new ApiError(409, 'email_taken', 'That email is already registered.');
        if (String(e.constraint).includes('username')) throw new ApiError(409, 'username_taken', 'That username is already taken.');
      }
      throw e;
    } finally { c.release(); }
  }

  async login(dto: LoginDto, ip: string) {
    const emailKey = `${ip}|${sha256(dto.email)}`;
    for (const [rl, key] of [[this.loginFailures, emailKey], [this.loginIpFailures, ip]] as const) {
      const r = rl.check(key);
      if (!r.allowed) { await audit(this.pool, { actorId: null, action: 'auth.login_blocked', entityType: 'user', details: { emailHash: sha256(dto.email), ipHash: sha256(ip) } }); this.tooMany(r.retryAfterSec); }
    }
    const { rows } = await this.pool.query(`SELECT id, password_hash, status, mfa_enabled FROM users WHERE lower(email) = $1`, [dto.email]);
    const user = rows[0];
    const ok = await verifyPasswordAsync(dto.password, user ? user.password_hash : await this.dummyHash);
    if (!user || !ok) {
      this.loginFailures.hit(emailKey); this.loginIpFailures.hit(ip);
      await audit(this.pool, { actorId: null, action: 'auth.login_failed', entityType: 'user', entityId: user?.id ?? null, details: { emailHash: sha256(dto.email), ipHash: sha256(ip) } });
      throw new ApiError(401, 'invalid_credentials', 'Email or password is incorrect.');
    }
    if (user.status !== 'active') {
      await audit(this.pool, { actorId: user.id, action: 'auth.login_refused', entityType: 'user', entityId: user.id, details: { status: user.status } });
      throw new ApiError(403, 'account_unavailable', 'This account cannot sign in.');
    }
    this.loginFailures.reset(emailKey);
    // Correct password but two-factor is on: no session yet, only a short-lived single-purpose challenge.
    if (user.mfa_enabled) return { mfaRequired: true as const, userId: user.id as string, challenge: await this.mfa.createChallenge(user.id) };
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const session = await this.createSession(c, user.id, dto.device);
      await audit(c, { actorId: user.id, action: 'auth.login', entityType: 'user', entityId: user.id, details: { ipHash: sha256(ip) } });
      await c.query('COMMIT');
      return { mfaRequired: false as const, userId: user.id as string, session };
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }

  async completeMfaLogin(mfaToken: string, sf: { code?: string; recoveryCode?: string }) {
    const { userId, via } = await this.mfa.completeChallenge(mfaToken, sf);
    const st = (await this.pool.query('SELECT status FROM users WHERE id = $1', [userId])).rows[0]?.status;
    if (st !== 'active') throw new ApiError(403, 'account_unavailable', 'This account cannot sign in.');
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const session = await this.createSession(c, userId);
      await audit(c, { actorId: userId, action: 'auth.login', entityType: 'user', entityId: userId, details: { mfa: via } });
      await c.query('COMMIT');
      return { userId, session };
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }

  async logout(ctx: AuthContext) {
    await this.pool.query(`UPDATE user_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [ctx.sessionId]);
    await audit(this.pool, { actorId: ctx.actor.userId, action: 'auth.logout', entityType: 'session', entityId: ctx.sessionId });
  }

  private async createSession(db: { query: Pool['query'] }, userId: string, device?: string): Promise<SessionResult> {
    const token = randomBytes(32).toString('base64url');
    const expires = new Date(Date.now() + this.cfg.sessionTtlHours * 3600_000);
    await db.query(`INSERT INTO user_sessions(user_id, token_hash, device, expires_at) VALUES ($1,$2,$3,$4)`, [userId, sha256(token), device ?? null, expires]);
    return { token, expiresAt: expires.toISOString() };   // only the hash is stored
  }

  /** Resolves a bearer token to an actor with their active role assignments, or null. */
  async authenticate(token: string): Promise<AuthContext | null> {
    if (!token || token.length > 200) return null;
    const { rows } = await this.pool.query(
      `SELECT s.id AS session_id, s.user_id, u.status FROM user_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`, [sha256(token)]);
    const s = rows[0];
    if (!s || s.status !== 'active') return null;
    const roles = await this.pool.query(`SELECT role_code, scope_id FROM user_roles WHERE user_id = $1 AND revoked_at IS NULL`, [s.user_id]);
    return { sessionId: s.session_id, actor: { userId: s.user_id, status: 'active', roles: roles.rows.map((r) => ({ role: r.role_code as RoleCode, scopeId: r.scope_id })) } };
  }
}
