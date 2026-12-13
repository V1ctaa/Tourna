import test from 'node:test';
import assert from 'node:assert/strict';
import { groupStage, qualifiers, crossSeed } from '../src/groups.ts';
import type { Qualifier } from '../src/groups.ts';
import { computeStandings } from '../src/standings.ts';
import type { MatchResult } from '../src/standings.ts';
import { singleElimination } from '../src/formats.ts';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `P${i + 1}`);
const v = (home: string, hs: number, as: number, away: string): MatchResult => ({ home, away, homeScore: hs, awayScore: as, status: 'verified' });

test('snake seeding: 16 teams in 4 groups matches the hand-derived draw', () => {
  const g = groupStage(ids(16), 4);
  assert.deepEqual(g.map((x) => x.members), [
    ['P1', 'P8', 'P9', 'P16'], ['P2', 'P7', 'P10', 'P15'], ['P3', 'P6', 'P11', 'P14'], ['P4', 'P5', 'P12', 'P13']]);
  assert.deepEqual(g.map((x) => x.name), ['A', 'B', 'C', 'D']);
});

test('sizes differ by at most 1; every team once; each group plays a full round robin; global match numbers unique', () => {
  for (let groups = 1; groups <= 8; groups++) for (let n = 2 * groups; n <= 40; n++) {
    const g = groupStage(ids(n), groups);
    const sizes = g.map((x) => x.members.length);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, `n=${n} g=${groups}`);
    assert.equal(new Set(g.flatMap((x) => x.members)).size, n);
    for (const x of g) {
      assert.equal(x.fixtures.length, (x.members.length * (x.members.length - 1)) / 2);
      for (const f of x.fixtures) assert.ok(x.members.includes(f.home!) && x.members.includes(f.away!), 'no cross-group fixtures');
    }
    const nos = g.flatMap((x) => x.fixtures.map((f) => f.matchNo));
    assert.equal(new Set(nos).size, nos.length);
    assert.deepEqual([...nos].sort((a, b) => a - b), nos.map((_, i) => i + 1));
  }
});

test('invalid group configurations are rejected', () => {
  assert.throws(() => groupStage(ids(5), 3), /at least 2/);
  assert.throws(() => groupStage(ids(8), 0), /positive/);
  assert.throws(() => groupStage(['A', 'A', 'B', 'C'], 2), /unique/);
});

test('qualification from real standings: hand-derived two-group example', () => {
  // Group A: W beats X, Y, Z; X beats Y, Z; Y beats Z  -> W, X, Y, Z.   Group B: reverse order of ids.
  const a = computeStandings(['W', 'X', 'Y', 'Z'], [v('W', 1, 0, 'X'), v('W', 1, 0, 'Y'), v('W', 1, 0, 'Z'), v('X', 1, 0, 'Y'), v('X', 1, 0, 'Z'), v('Y', 1, 0, 'Z')]);
  const b = computeStandings(['M', 'N', 'O', 'P'], [v('P', 2, 0, 'O'), v('P', 2, 0, 'N'), v('P', 2, 0, 'M'), v('O', 2, 0, 'N'), v('O', 2, 0, 'M'), v('N', 2, 0, 'M')]);
  const q = qualifiers({ A: a, B: b }, 2);
  assert.deepEqual(q.qualified.map((x) => `${x.group}${x.place}:${x.id}`), ['A1:W', 'A2:X', 'B1:P', 'B2:O']);
  assert.deepEqual(q.undecided, []);
  const cs = crossSeed(q.qualified);
  assert.deepEqual(cs.sameGroupFirstRound, []);
  assert.deepEqual(cs.seeded.map((x) => x.id), ['W', 'P', 'X', 'O'], 'winners take seeds 1-2, runners-up seeds 3-4');
  const r1 = singleElimination(cs.seeded.map((x) => x.id)).filter((f) => f.round === 1).map((f) => [f.home, f.away]);
  assert.deepEqual(r1, [['W', 'O'], ['P', 'X']], 'A1 v B2 and B1 v A2 (seed 1 v 4, seed 2 v 3)');
});

test('a tie straddling the cut-line is reported, never silently broken', () => {
  const draws = computeStandings(['X', 'Y', 'Z'], [v('X', 0, 0, 'Y'), v('Y', 0, 0, 'Z'), v('Z', 0, 0, 'X')]);
  const q = qualifiers({ A: draws }, 2);
  assert.deepEqual(q.undecided, [{ group: 'A', place: 2 }]);
  // A tie fully inside the qualifying places (or fully outside) is not a cut-line problem:
  const clear = computeStandings(['X', 'Y', 'Z'], [v('X', 3, 0, 'Y'), v('X', 3, 0, 'Z'), v('Y', 0, 0, 'Z')]);
  assert.deepEqual(qualifiers({ A: clear }, 1).undecided, [], 'winner clear; Y/Z tie is below the line');
  assert.deepEqual(qualifiers({ A: clear }, 2).undecided, [{ group: 'A', place: 2 }], 'cut between tied Y and Z');
});

test('crossSeed: no same-group first-round pairing for 2..8 groups with 1 or 2 qualifiers each; everyone placed once; winners seeded first', () => {
  for (let G = 2; G <= 8; G++) for (const per of [1, 2]) {
    const q: Qualifier[] = [];
    for (let g = 0; g < G; g++) for (let p = 1; p <= per; p++) q.push({ group: String.fromCharCode(65 + g), place: p, id: `${String.fromCharCode(65 + g)}${p}` });
    const cs = crossSeed(q);
    assert.deepEqual(cs.sameGroupFirstRound, [], `G=${G} per=${per}`);
    assert.equal(new Set(cs.seeded.map((x) => x.id)).size, q.length);
    assert.ok(cs.seeded.slice(0, G).every((x) => x.place === 1), 'winners hold the top seeds');
    assert.equal(singleElimination(cs.seeded.map((x) => x.id)).length, q.length - 1);
  }
});

test('crossSeed is deterministic and reports (not hides) an impossible arrangement', () => {
  const q: Qualifier[] = [{ group: 'A', place: 1, id: 'A1' }, { group: 'A', place: 2, id: 'A2' }];   // only one group: they must meet
  const cs = crossSeed(q);
  assert.deepEqual(cs.sameGroupFirstRound, [['A1', 'A2']]);
  const q2: Qualifier[] = ['A', 'B', 'C'].flatMap((g) => [1, 2].map((p) => ({ group: g, place: p, id: `${g}${p}` })));
  assert.deepEqual(crossSeed(q2), crossSeed(q2));
});
