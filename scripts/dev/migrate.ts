// Applies the SQL migrations to the configured database without needing psql. Safe to run repeatedly: each file is recorded with a checksum.
//   npm run dev:setup      apply anything new
//   npm run dev:reset      drop everything and apply from scratch (development/test databases only)
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import pg from 'pg';
import { loadDevEnv } from './env.ts';

loadDevEnv();
const reset = process.argv.includes('--reset');
const db = process.env.PGDATABASE!;
if (reset && !/(dev|test|arena)$/.test(db) && process.env.ARENA_ALLOW_RESET !== '1') {
  console.error(`Refusing to reset database "${db}". Reset is only allowed for databases whose name ends in dev, test or arena (or set ARENA_ALLOW_RESET=1).`);
  process.exit(2);
}

// The seed files are generated from the knowledge/ and RBAC sources, so regenerate them first.
for (const g of ['gen-rbac-seed', 'gen-match-seed', 'gen-games-seed', 'gen-rules-seed']) execFileSync('node', [`scripts/migration/${g}.ts`], { stdio: 'ignore' });

const files = fs.readdirSync('scripts/migration').filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
const client = new pg.Client();
try { await client.connect(); } catch (e: any) {
  console.error(`Cannot connect to PostgreSQL at ${process.env.PGHOST}:${process.env.PGPORT} as ${process.env.PGUSER} (database ${db}): ${e.message}`);
  console.error('Is PostgreSQL running? With Docker: docker compose -f infrastructure/docker/docker-compose.yml up -d');
  process.exit(1);
}
try {
  if (reset) { await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); console.log(`Reset database ${db}.`); }
  await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Map((await client.query('SELECT name, checksum FROM schema_migrations')).rows.map((r) => [r.name, r.checksum]));
  let applied = 0;
  for (const f of files) {
    const sql = fs.readFileSync(`scripts/migration/${f}`, 'utf8');
    const sum = createHash('sha256').update(sql).digest('hex');
    if (done.has(f)) {
      if (done.get(f) !== sum) { console.error(`Migration ${f} changed after it was applied. Run "npm run dev:reset" to rebuild the development database.`); process.exit(1); }
      continue;
    }
    try { await client.query(sql); } catch (e: any) { console.error(`Migration ${f} failed: ${e.message}`); process.exit(1); }
    await client.query('INSERT INTO schema_migrations(name, checksum) VALUES ($1,$2)', [f, sum]);
    console.log(`applied ${f}`); applied++;
  }
  console.log(applied ? `Done: ${applied} migration(s) applied.` : 'Database is up to date.');
} finally { await client.end(); }
