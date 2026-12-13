// Keeps stage reporting honest. Prints the real position; fails on inconsistent data; flags unapproved out-of-order work.
// Usage: node scripts/test/validate-roadmap.js [--strict] [--table]
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.ARENA_ROOT ?? path.join(here, '..', '..');
const r = JSON.parse(fs.readFileSync(path.join(root, 'docs/product/ROADMAP.json'), 'utf8'));
const STATUSES = ['not_started', 'in_progress', 'awaiting_review', 'complete'];
assert.strictEqual(r.stages.length, 16, 'blueprint defines 16 stages (0-15)');
r.stages.forEach((s, i) => {
  assert.strictEqual(s.id, i, `stage ${i} out of order`);
  assert(STATUSES.includes(s.status), `stage ${i}: bad status ${s.status}`);
  assert(s.acceptance.length > 0, `stage ${i}: no acceptance criteria`);
  for (const c of s.acceptance) {
    if (c.met) assert(c.evidence, `stage ${i}: "${c.text}" marked met without evidence`);
  }
  const allMet = s.acceptance.every((c) => c.met);
  if (s.status === 'complete') {
    assert(allMet, `stage ${i} is complete but not every criterion is met`);
    assert(s.independentReview && s.independentReview.reviewer && s.independentReview.reviewer !== s.independentReview.author, `stage ${i} is complete without an independent reviewer who is not the author`);
  }
  if (s.status === 'awaiting_review') assert(allMet, `stage ${i} awaiting review but criteria are unmet`);
  if (s.status === 'not_started') assert(!allMet || s.acceptance.length === 0, `stage ${i} not started but all criteria met`);
});
const isDone = (id) => r.stages[id].status === 'complete';
const violations = [];
for (const s of r.stages) {
  if (s.status === 'not_started') continue;
  for (let e = 0; e < s.id; e++) {
    if (isDone(e)) continue;
    const w = r.waivers.find((x) => x.stage === s.id && x.whileOpen.includes(e));
    if (!w) violations.push(`stage ${s.id} is ${s.status} while stage ${e} is ${r.stages[e].status}: NO waiver recorded`);
    else if (!w.approvedBy || !w.approvedOn) violations.push(`stage ${s.id} is ${s.status} while stage ${e} is ${r.stages[e].status}: waiver exists but the owner has NOT approved it`);
  }
}
const lowest = r.stages.find((s) => s.status !== 'complete');
if (lowest && r.currentStage !== lowest.id) violations.push(`currentStage is ${r.currentStage} but the lowest incomplete stage is ${lowest.id}`);
if (process.argv.includes('--table')) {
  for (const s of r.stages) {
    const met = s.acceptance.filter((c) => c.met).length;
    console.log(`${String(s.id).padStart(2)}  ${s.status.padEnd(15)} ${met}/${s.acceptance.length}  ${s.name}`);
  }
  console.log(`\nCurrent stage: ${r.currentStage}`);
}
if (violations.length) {
  console.log(`ORDER NOTES (${violations.length}):`); violations.forEach((v) => console.log(' - ' + v));
  if (process.argv.includes('--strict')) { console.error('strict mode: unapproved out-of-order work'); process.exit(1); }
} else console.log('roadmap OK: no out-of-order work');
console.log('roadmap data OK');
