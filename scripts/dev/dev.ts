// Starts the API (port 3000) and the web app (port 3001) together for local development. Press Ctrl+C to stop both.   npm run dev
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureDevMfaKey, loadDevEnv } from './env.ts';

loadDevEnv(); ensureDevMfaKey();
if (!fs.existsSync('apps/web/node_modules')) { console.log('Installing the web app packages (first run only)...'); execFileSync('npm', ['install', '--prefix', 'apps/web'], { stdio: 'inherit', shell: process.platform === 'win32' }); }
console.log('Building the API...');
execFileSync('npx', ['tsc', '-p', 'tsconfig.api.json'], { stdio: 'inherit', shell: process.platform === 'win32' });

const apiPort = process.env.API_PORT ?? '3000', webPort = process.env.WEB_PORT ?? '3001';
const children = [
  spawn('node', ['dist-api/backend/api/src/main.js'], { env: { ...process.env, PORT: apiPort, ARENA_TRUST_PROXY: '1' }, stdio: ['ignore', 'pipe', 'pipe'] }),
  // Next is started through node directly (not npx or a shell wrapper) so that stopping this script really stops the server, on every platform.
  spawn(process.execPath, [path.join('node_modules', 'next', 'dist', 'bin', 'next'), 'dev', '-p', webPort], { cwd: 'apps/web', env: { ...process.env, ARENA_API_URL: `http://localhost:${apiPort}`, ARENA_COOKIE_SECURE: '0' }, stdio: ['ignore', 'pipe', 'pipe'] }),
];
const names = ['api', 'web'];
children.forEach((c, i) => {
  for (const s of [c.stdout!, c.stderr!]) s.on('data', (d: Buffer) => process.stdout.write(String(d).split('\n').filter(Boolean).map((l) => `[${names[i]}] ${l}`).join('\n') + '\n'));
  c.on('exit', (code) => { console.log(`[${names[i]}] stopped (${code})`); stop(); });
});
let stopping = false;
function stop() { if (stopping) return; stopping = true; for (const c of children) c.kill(); setTimeout(() => process.exit(0), 500); }
process.on('SIGINT', stop); process.on('SIGTERM', stop);
console.log(`\nOpen http://localhost:${webPort} in your browser.  (API: http://localhost:${apiPort})  Ctrl+C stops everything.\n`);
