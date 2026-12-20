import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..');
const run = (mutate, args = []) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-r-'));
  fs.mkdirSync(path.join(dir, 'docs/product'), { recursive: true });
  const p = path.join(dir, 'docs/product/ROADMAP.json');
  const j = JSON.parse(fs.readFileSync(path.join(repo, 'docs/product/ROADMAP.json'), 'utf8')); mutate(j);
  fs.writeFileSync(p, JSON.stringify(j));
  const r = spawnSync('node', [path.join(here, 'validate-roadmap.js'), ...args], { env: { ...process.env, ARENA_ROOT: dir }, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true }); return r;
};
test('real roadmap is consistent (and reports unapproved out-of-order work)', () => {
  const r = run(() => {}); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /NOT approved|roadmap OK/);
});
test('--strict fails while out-of-order work lacks the owner approval, and passes once approved', () => {
  const unapproved = run((j) => { for (const w of j.waivers) { w.approvedBy = null; w.approvedOn = null; } }, ['--strict']);
  assert.notEqual(unapproved.status, 0); assert.match(unapproved.stdout, /NOT approved/);
  assert.equal(run(() => {}, ['--strict']).status, 0, 'the real roadmap has the owner\'s approval recorded');
});
test('approving the waivers clears the notes', () => {
  const r = run((j) => { for (const w of j.waivers) { w.approvedBy = 'Ondoma'; w.approvedOn = '2026-12-13'; } j.currentStage = 0; }, ['--strict']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
test('work on a later stage with no waiver at all is flagged', () => {
  const r = run((j) => { j.waivers = []; }, ['--strict']); assert.notEqual(r.status, 0); assert.match(r.stdout, /NO waiver/);
});
test('a stage cannot be complete with unmet criteria or without an independent reviewer', () => {
  let r = run((j) => { j.stages[0].status = 'complete'; }); assert.notEqual(r.status, 0); assert.match(r.stderr, /not every criterion is met/);
  r = run((j) => { j.stages[2].status = 'complete'; j.stages[2].acceptance.forEach((c) => { c.met = true; c.evidence = 'x'; }); }); assert.notEqual(r.status, 0); assert.match(r.stderr, /independent reviewer/);
  r = run((j) => { const s = j.stages[2]; s.status = 'complete'; s.acceptance.forEach((c) => { c.met = true; c.evidence = 'x'; }); s.independentReview = { author: 'Claude', reviewer: 'Claude' }; }); assert.notEqual(r.status, 0);
});
test('a criterion marked met needs evidence; currentStage must be the lowest incomplete stage', () => {
  let r = run((j) => { j.stages[2].acceptance[0].met = true; j.stages[2].acceptance[0].evidence = null; }); assert.notEqual(r.status, 0); assert.match(r.stderr, /without evidence/);
  r = run((j) => { j.currentStage = 4; }, ['--strict']); assert.notEqual(r.status, 0);
});
