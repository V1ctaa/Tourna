// Proves the profile validator rejects incomplete or over-claimed profiles.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..');
const run = (mutate) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-p-'));
  fs.cpSync(path.join(repo, 'knowledge'), path.join(dir, 'knowledge'), { recursive: true });
  mutate(dir);
  const r = spawnSync('node', [path.join(here, 'validate-profiles.js')], { env: { ...process.env, ARENA_ROOT: dir }, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true }); return r;
};
const edit = (slug, fn) => (dir) => { const p = path.join(dir, 'knowledge/game-profiles', `${slug}.json`); const j = JSON.parse(fs.readFileSync(p, 'utf8')); fn(j); fs.writeFileSync(p, JSON.stringify(j)); };
test('the real profiles pass', () => assert.equal(run(() => {}).status, 0));
test('rejects a profile missing a section', () => { const r = run(edit('chess', (j) => j.sections.pop())); assert.notEqual(r.status, 0); assert.match(r.stderr, /exactly 24 sections/); });
test('rejects sections out of order', () => { const r = run(edit('chess', (j) => { [j.sections[0], j.sections[1]] = [j.sections[1], j.sections[0]]; })); assert.notEqual(r.status, 0); assert.match(r.stderr, /must be/); });
test('rejects an empty section that claims to be researched', () => { const r = run(edit('rugby', (j) => { j.sections[2].status = 'VERIFIED'; })); assert.notEqual(r.status, 0); assert.match(r.stderr, /empty section must be UNVERIFIED/); });
test('rejects a verified section with no source', () => { const r = run(edit('rugby', (j) => { Object.assign(j.sections[2], { status: 'VERIFIED', content: 'Players score tries.', sources: [] }); })); assert.notEqual(r.status, 0); assert.match(r.stderr, /cites no source/); });
test('rejects a verified section citing an unverified source', () => { const r = run(edit('rugby', (j) => { Object.assign(j.sections[2], { status: 'VERIFIED', content: 'Players score tries.', sources: ['SRC-032'] }); })); assert.notEqual(r.status, 0); assert.match(r.stderr, /unverified source/); });
test('rejects a profile pointing at a ruleset that does not exist', () => { const r = run(edit('rugby', (j) => { j.rulesetKeys = ['nope']; })); assert.notEqual(r.status, 0); assert.match(r.stderr, /unknown ruleset/); });
