// Stage 2 profile integrity (blueprint 10.2, 41): every game has all 24 required sections in order; nothing is presented as
// researched without a verified source; empty sections are UNVERIFIED; referenced rulesets exist.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.ARENA_ROOT ?? path.join(here, '..', '..');
const CLASSES = ['VERIFIED', 'VERIFIED WITH LIMITATIONS', 'ASSUMED', 'PROPOSED', 'UNVERIFIED', 'CONFLICTING', 'SUPERSEDED'];
const KEYS = ['introduction', 'history_governing_body', 'objective', 'equipment', 'playing_area', 'number_of_participants', 'configurations', 'duration', 'scoring_rules', 'winning_conditions', 'draw_conditions', 'tie_break_procedures', 'fouls_penalties', 'substitutions', 'disqualification_rules', 'referee_responsibilities', 'tournament_regulations', 'professional_standards', 'beginner_training', 'advanced_strategies', 'faq', 'official_source_references', 'applicable_rules_edition', 'last_verification_date'];
const parseRow = (l) => { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
const csv = fs.readFileSync(path.join(root, 'knowledge/authoritative-sources/registry.csv'), 'utf8').trim().split('\n');
const header = parseRow(csv[0]); const reg = new Map();
for (const l of csv.slice(1)) { const r = Object.fromEntries(parseRow(l).map((v, i) => [header[i], v])); reg.set(r.id, r); }
const catalogue = JSON.parse(fs.readFileSync(path.join(root, 'knowledge/game-profiles/catalogue.json'), 'utf8'));
const rulesetKeys = new Set(fs.readdirSync(path.join(root, 'knowledge/rulesets')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(root, 'knowledge/rulesets', f), 'utf8')).rulesetId));
const files = fs.readdirSync(path.join(root, 'knowledge/game-profiles')).filter((f) => f.endsWith('.json') && f !== 'catalogue.json');
assert.strictEqual(files.length, catalogue.length, `expected ${catalogue.length} profiles, found ${files.length}`);
const report = [];
for (const g of catalogue) {
  const f = `${g.slug}.json`; assert(files.includes(f), `missing profile ${f}`);
  const p = JSON.parse(fs.readFileSync(path.join(root, 'knowledge/game-profiles', f), 'utf8'));
  assert.strictEqual(p.gameId, g.id, `${f}: gameId`);
  assert.strictEqual(p.sections.length, 24, `${f}: needs exactly 24 sections`);
  let researched = 0;
  p.sections.forEach((s, i) => {
    assert.strictEqual(s.key, KEYS[i], `${f}: section ${i + 1} must be ${KEYS[i]}`); assert.strictEqual(s.n, i + 1, `${f}: numbering`);
    assert(CLASSES.includes(s.status), `${f}/${s.key}: bad status ${s.status}`);
    if (s.content === null) assert.strictEqual(s.status, 'UNVERIFIED', `${f}/${s.key}: an empty section must be UNVERIFIED`);
    if (['VERIFIED', 'VERIFIED WITH LIMITATIONS'].includes(s.status)) {
      assert(s.content, `${f}/${s.key}: verified section needs content`); assert(s.sources.length > 0, `${f}/${s.key}: ${s.status} but cites no source`);
      researched++;
    }
    for (const id of s.sources) { assert(reg.has(id), `${f}/${s.key}: unknown source ${id}`); if (['VERIFIED', 'VERIFIED WITH LIMITATIONS'].includes(s.status)) assert(['VERIFIED', 'VERIFIED WITH LIMITATIONS'].includes(reg.get(id).classification), `${f}/${s.key}: cites unverified source ${id}`); }
  });
  for (const k of p.rulesetKeys) assert(rulesetKeys.has(k), `${f}: unknown ruleset ${k}`);
  report.push({ game: g.slug, researched });
}
if (process.argv.includes('--report')) {
  const total = report.reduce((s, r) => s + r.researched, 0);
  for (const r of report) console.log(`${r.game.padEnd(22)} ${String(r.researched).padStart(2)}/24 sections researched`);
  console.log(`TOTAL ${total}/${report.length * 24} (${((100 * total) / (report.length * 24)).toFixed(1)}%)  -- Stage 2 acceptance needs all 24 profiles documented with versioned rules`);
} else console.log(`profiles OK: ${files.length} games x 24 sections`);
