// Enforces the research-integrity rules (blueprint sections 10.3, 41, 46): classifications are from the allowed set, every VERIFIED
// claim cites a registry source, sources are real registry ids, and nothing is VERIFIED without independent review.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLASSES = ['VERIFIED', 'VERIFIED WITH LIMITATIONS', 'ASSUMED', 'PROPOSED', 'UNVERIFIED', 'CONFLICTING', 'SUPERSEDED'];
const root = process.env.ARENA_ROOT ?? path.join(__dirname, '..', '..');
const csv = fs.readFileSync(path.join(root, 'knowledge/authoritative-sources/registry.csv'), 'utf8').trim().split('\n');
const parseRow = (l) => { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
const header = parseRow(csv[0]); const reg = new Map();
for (const l of csv.slice(1)) { const r = Object.fromEntries(parseRow(l).map((v, i) => [header[i], v])); assert(!reg.has(r.id), `duplicate registry id ${r.id}`); reg.set(r.id, r); }
for (const r of reg.values()) {
  assert(CLASSES.includes(r.classification), `${r.id}: bad classification "${r.classification}"`);
  assert(/^https?:\/\//.test(r.url), `${r.id}: url`);
  if (['VERIFIED', 'VERIFIED WITH LIMITATIONS'].includes(r.classification)) assert(r.reviewer && r.date_reviewed, `${r.id}: verified sources need reviewer and date`);
  if (r.classification === 'VERIFIED') assert(r.game_version, `${r.id}: VERIFIED needs the applicable edition/version`);
}
const REQUIRED = ['rulesetId', 'gameId', 'governingOrganisation', 'edition', 'effectiveDate', 'supersededDate', 'jurisdiction', 'competitionLevel', 'sourceUrl', 'verificationStatus', 'reviewStatus', 'reviewer', 'revisionHistory', 'claims'];
const dir = path.join(root, 'knowledge/rulesets');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
assert(files.length >= 3, 'expected football, chess and DLS ruleset records');
const catalogue = JSON.parse(fs.readFileSync(path.join(root, 'knowledge/game-profiles/catalogue.json'), 'utf8'));
for (const f of files) {
  const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  for (const k of REQUIRED) assert(k in r, `${f}: missing ${k}`);
  assert(CLASSES.includes(r.verificationStatus), `${f}: bad verificationStatus`);
  assert(catalogue.some((g) => g.id === r.gameId), `${f}: unknown gameId ${r.gameId}`);
  assert(r.revisionHistory.length > 0, `${f}: revision history`);
  if (r.verificationStatus === 'VERIFIED') assert(r.reviewStatus === 'INDEPENDENTLY_REVIEWED' && r.reviewer && r.reviewer !== r.author, `${f}: VERIFIED requires an independent reviewer who is not the author`);
  for (const c of r.claims) {
    assert(CLASSES.includes(c.classification), `${f}: bad claim classification`);
    assert(c.statement && c.statement.length > 10, `${f}: empty claim`);
    for (const s of c.sources) assert(reg.has(s), `${f}: unknown source ${s}`);
    if (['VERIFIED', 'VERIFIED WITH LIMITATIONS'].includes(c.classification)) {
      assert(c.sources.length > 0, `${f}: "${c.statement.slice(0, 40)}" is ${c.classification} but cites no source`);
      for (const s of c.sources) assert(['VERIFIED', 'VERIFIED WITH LIMITATIONS'].includes(reg.get(s).classification), `${f}: claim cites source ${s} that is not itself verified`);
    }
  }
}
console.log(`knowledge OK: ${reg.size} sources, ${files.length} rulesets`);
