// Authenticated encryption for secrets that must be recoverable (TOTP seeds). AES-256-GCM; the ciphertext is bound to a context
// string (the user id), so a stolen ciphertext cannot be moved to another account. Format: "<keyId>:" + base64url(iv | tag | ciphertext).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function parseKey(b64: string): Buffer {
  const k = Buffer.from(b64, 'base64');
  if (k.length !== 32) throw new Error('the encryption key must be 32 bytes, base64 encoded');
  return k;
}

export function encryptSecret(plain: Buffer, key: Buffer, context: string, keyId = 'v1'): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv); c.setAAD(Buffer.from(`${keyId}|${context}`));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return `${keyId}:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url')}`;
}

export function decryptSecret(boxed: string, key: Buffer, context: string): Buffer {
  const i = boxed.indexOf(':');
  if (i < 1) throw new Error('malformed ciphertext');
  const keyId = boxed.slice(0, i), raw = Buffer.from(boxed.slice(i + 1), 'base64url');
  if (raw.length < 12 + 16 + 1) throw new Error('malformed ciphertext');
  const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12)); d.setAAD(Buffer.from(`${keyId}|${context}`)); d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);   // throws if the key, context or data is wrong
}
