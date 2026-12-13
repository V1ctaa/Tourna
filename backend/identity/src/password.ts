import { scryptSync, randomBytes, timingSafeEqual } from 'node:crypto';

// scrypt parameters (OWASP-recommended minimum: N=2^17, r=8, p=1). Stored in the hash so they can be raised later.
const N = 131072, R = 8, P = 1, KEYLEN = 64;

export function hashPassword(password: string): string {
  if (password.length < 10) throw new Error('password must be at least 10 characters');
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, KEYLEN, { N, r: R, p: P, maxmem: 256 * 1024 * 1024 });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, salt, key] = parts;
  const expected = Buffer.from(key, 'base64');
  if (expected.length === 0) return false;
  let actual: Buffer;
  try {
    actual = scryptSync(password, Buffer.from(salt, 'base64'), expected.length, {
      N: Number(n), r: Number(r), p: Number(p), maxmem: 256 * 1024 * 1024,
    });
  } catch {
    return false; // malformed stored parameters must fail closed, never throw
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
