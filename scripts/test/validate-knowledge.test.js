// Proves the research-integrity validator actually rejects bad records (so a green check means something).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..');
const validator = path.join(here, 'validate-knowledge.js');

function withCopy(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-k-'));
  fs.cpSync(path.join(repo, 'knowledge'), path.join(dir, 'knowledge'), { recursive: true });
  mutate(dir);
  const r = spawnSync('node', [validator], { env: { ...process.env, ARENA_ROOT: dir }, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}
const editRuleset = (name, fn) => (dir) => {
  const p = path.join(dir, 'knowledge/rulesets', name);
  const j = JSON.parse(fs.readFileSync(p, 'utf8')); fn(j); fs.writeFileSync(p, JSON.stringify(j));
};

test('the real knowledge base passes', () => {
  const r = withCopy(() => {});
  assert.equal(r.status, 0, r.stderr);
});

test('rejects a VERIFIED claim that cites no source', () => {
  const r = withCopy(editRuleset('football-ifab-2026-27.json', (j) => { j.claims[0].sources = []; }));
  assert.notEqual(r.status, 0); assert.match(r.stderr, /cites no source/);
});

test('rejects a VERIFIED claim that cites an unknown source id', () => {
  const r = withCopy(editRuleset('chess-fide-swiss-2026-02.json', (j) => { j.claims[0].sources = ['SRC-999']; }));
  assert.notEqual(r.status, 0); assert.match(r.stderr, /unknown source/);
});

test('rejects a claim that rests on an unverified or conflicting source', () => {
  const r = withCopy(editRuleset('dls-27-config.json', (j) => { j.claims[3].classification = 'VERIFIED'; j.claims[3].sources = ['SRC-032']; }));
  assert.notEqual(r.status, 0); assert.match(r.stderr, /not itself verified/);
});

test('rejects a ruleset marked VERIFIED without an independent reviewer', () => {
  const r = withCopy(editRuleset('football-ifab-2026-27.json', (j) => { j.verificationStatus = 'VERIFIED'; }));
  assert.notEqual(r.status, 0); assert.match(r.stderr, /independent reviewer/);
});

test('rejects a ruleset whose reviewer is also its author', () => {
  const r = withCopy(editRuleset('football-ifab-2026-27.json', (j) => { j.verificationStatus = 'VERIFIED'; j.reviewStatus = 'INDEPENDENTLY_REVIEWED'; j.reviewer = 'Claude'; }));
  assert.notEqual(r.status, 0); assert.match(r.stderr, /not the author/);
});

test('rejects an invalid classification and a missing required field', () => {
  let r = withCopy(editRuleset('chess-fide-swiss-2026-02.json', (j) => { j.claims[0].classification = 'PROBABLY TRUE'; }));
  assert.notEqual(r.status, 0); assert.match(r.stderr, /bad claim classification/);
  r = withCopy(editRuleset('chess-fide-swiss-2026-02.json', (j) => { delete j.effectiveDate; }));
  assert.notEqual(r.status, 0); assert.match(r.stderr, /missing effectiveDate/);
});

test('rejects a verified registry source with no reviewer or date', () => {
  const r = withCopy((dir) => {
    const p = path.join(dir, 'knowledge/authoritative-sources/registry.csv');
    const before = fs.readFileSync(p, 'utf8');
    const after = before.replace(/^(SRC-022,.*?),"Claude \(author, UNREVIEWED\)",2026-12-13,/m, '$1,,,');
    assert.notEqual(after, before, 'test setup: the mutation must actually change the file');
    fs.writeFileSync(p, after);
  });
  assert.notEqual(r.status, 0); assert.match(r.stderr, /need reviewer and date/);
});
