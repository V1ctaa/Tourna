// Shared by the local-development scripts. Loads .env and .env.local, fills in sensible defaults for the Docker database,
// and (development only) creates an encryption key for two-factor secrets so the feature works out of the box.
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

export function loadDevEnv(): void {
  if (process.env.NODE_ENV === 'production') throw new Error('The development scripts refuse to run with NODE_ENV=production.');
  for (const f of ['.env', '.env.local']) if (fs.existsSync(f)) process.loadEnvFile(f);
  process.env.PGHOST ??= 'localhost';
  process.env.PGPORT ??= '5432';
  process.env.PGUSER ??= 'arena';
  process.env.PGPASSWORD ??= 'arena';
  process.env.PGDATABASE ??= 'arena';
}

/** Creates ARENA_MFA_KEY in .env.local on first use. Development convenience only: a real deployment must supply and back up its own key. */
export function ensureDevMfaKey(): void {
  if (process.env.ARENA_MFA_KEY) return;
  const key = randomBytes(32).toString('base64');
  fs.appendFileSync('.env.local', `${fs.existsSync('.env.local') && !fs.readFileSync('.env.local', 'utf8').endsWith('\n') ? '\n' : ''}ARENA_MFA_KEY=${key}\n`);
  process.env.ARENA_MFA_KEY = key;
  console.log('Created a development ARENA_MFA_KEY in .env.local (this file is git-ignored; do not reuse the key in production).');
}

export const WEB_URL = () => process.env.ARENA_WEB_URL ?? 'http://localhost:3001';
