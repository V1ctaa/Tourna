export const API_URL = process.env.ARENA_API_URL ?? 'http://localhost:3000';
/** Secure cookies (and the __Host- prefix) are on in production unless explicitly disabled, e.g. for plain-http local testing. */
export const COOKIE_SECURE = process.env.ARENA_COOKIE_SECURE ? process.env.ARENA_COOKIE_SECURE === '1' : process.env.NODE_ENV === 'production';
export const SESSION_COOKIE = COOKIE_SECURE ? '__Host-arena_session' : 'arena_session';
export const MFA_COOKIE = COOKIE_SECURE ? '__Host-arena_mfa' : 'arena_mfa';
export const FLASH_CODES_COOKIE = 'arena_flash_codes';   // path-scoped to /settings/security, so no __Host- prefix
export const MFA_SETUP_COOKIE = 'arena_mfa_setup';
export const PUBLIC_URL = process.env.ARENA_PUBLIC_URL;   // e.g. https://arena.example; otherwise derived from the request
