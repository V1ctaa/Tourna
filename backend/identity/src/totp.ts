// HOTP (RFC 4226) and TOTP (RFC 6238), base32 (RFC 4648), recovery codes. Pure and dependency-free (node:crypto only).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type Algo = 'sha1' | 'sha256' | 'sha512';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const s = input.replace(/[\s=]/g, '').toUpperCase();
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of s) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('invalid base32 character');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

/** HOTP(K, C) with dynamic truncation (RFC 4226 section 5.3). */
export function hotp(secret: Buffer, counter: number | bigint, digits = 6, algo: Algo = 'sha1'): string {
  if (!Number.isInteger(digits) || digits < 6 || digits > 8) throw new Error('digits must be 6 to 8');
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(algo, secret).update(msg).digest();
  const offset = h[h.length - 1] & 0x0f;
  const bin = ((h[offset] & 0x7f) << 24) | ((h[offset + 1] & 0xff) << 16) | ((h[offset + 2] & 0xff) << 8) | (h[offset + 3] & 0xff);
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export interface TotpOptions { digits?: number; step?: number; algo?: Algo }
export const totpCounter = (timeMs: number, step = 30): number => Math.floor(timeMs / 1000 / step);   // T = floor((time - T0) / X), T0 = 0
export const totp = (secret: Buffer, timeMs: number, o: TotpOptions = {}): string => hotp(secret, totpCounter(timeMs, o.step ?? 30), o.digits ?? 6, o.algo ?? 'sha1');

const safeEqual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Checks a code against the counters in [now - window, now + window] (RFC 6238 section 5.2 recommends at most one step of delay).
 * Returns the matching counter or null. A counter at or below `afterCounter` is refused, so a code can never be used twice (RFC 6238 section 5.2).
 * Every candidate is compared, so timing does not reveal which counter matched.
 */
export function verifyTotp(secret: Buffer, code: string, timeMs: number, o: TotpOptions & { window?: number; afterCounter?: number | null } = {}): number | null {
  const digits = o.digits ?? 6;
  if (code.length !== digits || !/^\d+$/.test(code)) return null;
  const now = totpCounter(timeMs, o.step ?? 30), w = o.window ?? 1;
  let match: number | null = null;
  for (let c = now - w; c <= now + w; c++) {
    if (c < 0) continue;
    if (safeEqual(hotp(secret, c, digits, o.algo ?? 'sha1'), code) && (o.afterCounter == null || c > o.afterCounter)) match = c;
  }
  return match;
}

/** 160-bit secret: the length of the HMAC-SHA1 output, as RFC 6238 section 5.1 recommends. */
export const generateSecret = (bytes = 20): Buffer => randomBytes(bytes);

export function otpauthUrl(p: { issuer: string; account: string; secret: Buffer; digits?: number; period?: number }): string {
  const label = `${encodeURIComponent(p.issuer)}:${encodeURIComponent(p.account)}`;
  const q = new URLSearchParams({ secret: base32Encode(p.secret), issuer: p.issuer, algorithm: 'SHA1', digits: String(p.digits ?? 6), period: String(p.period ?? 30) });
  return `otpauth://totp/${label}?${q.toString()}`;
}

/** Ten characters of base32 (50 bits) shown as XXXXX-XXXXX. Each of 10 random bytes keeps 5 bits; 32 divides 256, so there is no modulo bias. */
export function generateRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => { const s = [...randomBytes(10)].map((b) => B32[b & 31]).join(''); return `${s.slice(0, 5)}-${s.slice(5)}`; });
}
export const normaliseRecoveryCode = (s: string): string => s.replace(/[\s-]/g, '').toUpperCase();
