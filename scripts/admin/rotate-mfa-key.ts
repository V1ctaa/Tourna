// Re-encrypts every stored two-factor secret with the CURRENT key. Procedure:
//   1. Generate a new key:  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
//   2. Set ARENA_MFA_KEYS="v2:<new key>,v1:<old key>"  (first = current) on the API servers and restart them.
//   3. Run:  npm run admin:rotate-mfa-key        (preview: -- --dry-run)
//   4. When it reports 0 secrets left on old keys, the old key can be removed from ARENA_MFA_KEYS.
import pg from 'pg';
import { decryptWithKeyring, encryptWithKeyring, keyIdOf, parseKeyring } from '../../backend/identity/src/secretbox.ts';
import { loadDevEnv } from '../dev/env.ts';

if (process.env.NODE_ENV !== 'production') loadDevEnv();
const ring = parseKeyring(process.env.ARENA_MFA_KEYS, process.env.ARENA_MFA_KEY);
if (!ring) { console.error('Set ARENA_MFA_KEYS (or ARENA_MFA_KEY) first.'); process.exit(2); }
const dry = process.argv.includes('--dry-run');
const client = new pg.Client(); await client.connect();
let rotated = 0, current = 0, unreadable = 0;
try {
  const rows = (await client.query('SELECT user_id, secret_enc FROM user_mfa')).rows;
  for (const r of rows) {
    if (keyIdOf(r.secret_enc) === ring.current.id) { current++; continue; }
    let plain: Buffer;
    try { plain = decryptWithKeyring(r.secret_enc, ring, r.user_id); } catch { unreadable++; continue; }   // never print secrets or ciphertext
    if (!dry) {
      const upd = await client.query('UPDATE user_mfa SET secret_enc = $3 WHERE user_id = $1 AND secret_enc = $2', [r.user_id, r.secret_enc, encryptWithKeyring(plain, ring, r.user_id)]);
      if (!upd.rowCount) continue;   // changed meanwhile; the next run will pick it up
    }
    rotated++;
  }
  console.log(`${dry ? 'would re-encrypt' : 're-encrypted'} ${rotated} secret(s); ${current} already on key "${ring.current.id}"; ${unreadable} unreadable (their key is missing from ARENA_MFA_KEYS).`);
  if (unreadable) process.exitCode = 1;
} finally { await client.end(); }
