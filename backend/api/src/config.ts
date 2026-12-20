export interface ApiConfig {
  trustProxy: boolean;
  sessionTtlHours: number;
  loginMaxFailures: number;      // failed logins per (ip + email) in the window
  loginIpMaxFailures: number;    // failed logins per ip in the window
  loginWindowMs: number;
  registerMaxPerIp: number;      // registrations per ip per hour
  emailTokenTtlHours: number;
  resendMaxPerHour: number;
  orgCreateMaxPerDay: number;
  /** 32-byte key that encrypts TOTP secrets at rest. When null, two-factor setup is refused (503) rather than storing secrets unprotected. */
  mfaKey: Buffer | null;
  /** Rotation-aware keyring (ARENA_MFA_KEYS="v2:...,v1:..."). When unset, mfaKey is used as key "v1". */
  mfaKeyring?: Keyring | null;
  mfaIssuer: string;
  /** Shared rate-limit store (e.g. redis://localhost:6379). When null, each API server limits on its own. */
  redisUrl: string | null;
  /** Test hook: a replaceable clock (milliseconds). Production leaves it undefined. */
  clock?: () => number;
}
export const CONFIG = Symbol('CONFIG');
export const DB = Symbol('DB');
import { parseKey, parseKeyring } from '../../identity/src/secretbox.ts';
import type { Keyring } from '../../identity/src/secretbox.ts';
export function configFromEnv(env = process.env): ApiConfig {
  const n = (k: string, d: number) => (env[k] !== undefined && Number.isFinite(Number(env[k])) ? Number(env[k]) : d);
  return {
    trustProxy: env.ARENA_TRUST_PROXY === '1',
    sessionTtlHours: n('ARENA_SESSION_TTL_HOURS', 24 * 7),
    loginMaxFailures: n('ARENA_LOGIN_MAX_FAILURES', 5),
    loginIpMaxFailures: n('ARENA_LOGIN_IP_MAX_FAILURES', 30),
    loginWindowMs: n('ARENA_LOGIN_WINDOW_MS', 15 * 60 * 1000),
    registerMaxPerIp: n('ARENA_REGISTER_MAX_PER_IP', 10),
    emailTokenTtlHours: n('ARENA_EMAIL_TOKEN_TTL_HOURS', 24),
    resendMaxPerHour: n('ARENA_RESEND_MAX_PER_HOUR', 3),
    orgCreateMaxPerDay: n('ARENA_ORG_CREATE_MAX_PER_DAY', 5),
    mfaKey: env.ARENA_MFA_KEYS ? parseKeyring(env.ARENA_MFA_KEYS, undefined)!.current.key : env.ARENA_MFA_KEY ? parseKey(env.ARENA_MFA_KEY) : null,   // throws at startup if a key is malformed
    mfaKeyring: parseKeyring(env.ARENA_MFA_KEYS, env.ARENA_MFA_KEY),
    mfaIssuer: env.ARENA_MFA_ISSUER ?? 'Global Arena',
    redisUrl: env.ARENA_REDIS_URL || null,
  };
}
