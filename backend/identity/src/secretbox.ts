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

/** Several keys so the encryption key can be rotated: new secrets use the current key, old ones stay readable until re-encrypted. */
export interface Keyring { current: { id: string; key: Buffer }; byId: Map<string, Buffer> }

/** Format: "v2:<base64>,v1:<base64>" (first = current). A lone ARENA_MFA_KEY is treated as key "v1". */
export function parseKeyring(keys: string | undefined, single: string | undefined): Keyring | null {
  const entries: { id: string; key: Buffer }[] = [];
  if (keys) for (const part of keys.split(',').map((x) => x.trim()).filter(Boolean)) {
    const i = part.indexOf(':'); if (i < 1) throw new Error('ARENA_MFA_KEYS entries must look like id:base64key');
    const id = part.slice(0, i); if (!/^[A-Za-z0-9_-]{1,16}$/.test(id)) throw new Error('key ids use letters, digits, - and _ (max 16)');
    if (entries.some((e) => e.id === id)) throw new Error(`duplicate key id ${id}`);
    entries.push({ id, key: parseKey(part.slice(i + 1)) });
  } else if (single) entries.push({ id: 'v1', key: parseKey(single) });
  if (!entries.length) return null;
  return { current: entries[0], byId: new Map(entries.map((e) => [e.id, e.key])) };
}
export const encryptWithKeyring = (plain: Buffer, ring: Keyring, context: string) => encryptSecret(plain, ring.current.key, context, ring.current.id);
export function keyIdOf(boxed: string): string { const i = boxed.indexOf(':'); return i < 1 ? '' : boxed.slice(0, i); }
export function decryptWithKeyring(boxed: string, ring: Keyring, context: string): Buffer {
  const key = ring.byId.get(keyIdOf(boxed));
  if (!key) throw new Error(`no key available for id "${keyIdOf(boxed)}"`);
  return decryptSecret(boxed, key, context);
}
