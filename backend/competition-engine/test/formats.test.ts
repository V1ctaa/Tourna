import test from 'node:test';
import assert from 'node:assert/strict';
import { singleElimination, roundRobin, doubleRoundRobin, seedOrder, expectedMatches } from '../src/formats.ts';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `P${i + 1}`);
const pairKey = (a: string, b: string) => [a, b].sort().join('|');

test('seed order matches the standard bracket', () => {
  assert.deepEqual(seedOrder(2), [1, 2]);
  assert.deepEqual(seedOrder(4), [1, 4, 2, 3]);
  assert.deepEqual(seedOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
});

test('blueprint examples: 16-team knockout = 15 matches; 16-team round robin = 120', () => {
  assert.equal(singleElimination(ids(16)).length, 15);
  assert.equal(roundRobin(ids(16)).length, 120);
  assert.equal(doubleRoundRobin(ids(16)).length, 240);
});

test('single elimination: playable matches = N-1 for every N in 2..64 (incl. odd N and byes)', () => {
  for (let n = 2; n <= 64; n++) assert.equal(singleElimination(ids(n)).length, expectedMatches.singleElimination(n), `N=${n}`);
});

test('single elimination: every participant appears once in round 1 or is advanced by a bye; progression is consistent', () => {
  for (let n = 2; n <= 40; n++) {
    const f = singleElimination(ids(n));
    const seen = new Set<string>();
    // Everyone is in the structure exactly once at their entry point.
    for (const m of f) for (const p of [m.home, m.away]) if (p) { assert.ok(!seen.has(p), `dup ${p} N=${n}`); seen.add(p); }
    assert.equal(seen.size, n, `all participants placed N=${n}`);
    // Exactly one match has no winnerTo (the final) and it is in the last round.
    const finals = f.filter((m) => !m.winnerTo);
    assert.equal(finals.length, 1);
    assert.equal(finals[0].round, Math.max(...f.map((m) => m.round)));
    // Every winnerTo points to a later round's existing match, and each target slot is fed at most once.
    const fed = new Set<string>();
    for (const m of f.filter((x) => x.winnerTo)) {
      const t = f.find((x) => x.matchNo === m.winnerTo!.matchNo)!;
      assert.ok(t.round > m.round);
      const k = `${t.matchNo}.${m.winnerTo!.slot}`;
      assert.ok(!fed.has(k)); fed.add(k);
    }
  }
});

test('single elimination: top seeds get byes; seed 1 and 2 cannot meet before the final', () => {
  const f = singleElimination(ids(6)); // size 8, seeds 1 and 2 get byes
  const r1 = f.filter((m) => m.round === 1);
  assert.equal(r1.length, 2);
  const r1players = new Set(r1.flatMap((m) => [m.home, m.away]));
  assert.ok(!r1players.has('P1') && !r1players.has('P2'));
  const f8 = singleElimination(ids(8));
  const m1 = f8.find((m) => m.home === 'P1')!, m2 = f8.find((m) => m.home === 'P2' || m.away === 'P2')!;
  assert.notEqual(m1.winnerTo!.matchNo, m2.winnerTo!.matchNo);
});

test('round robin: each pair exactly once, nobody twice in a round, for N in 2..40', () => {
  for (let n = 2; n <= 40; n++) {
    const f = roundRobin(ids(n));
    assert.equal(f.length, expectedMatches.roundRobin(n), `N=${n}`);
    const pairs = new Set(f.map((m) => pairKey(m.home!, m.away!)));
    assert.equal(pairs.size, f.length, `unique pairs N=${n}`);
    const byRound = new Map<number, string[]>();
    for (const m of f) byRound.set(m.round, [...(byRound.get(m.round) ?? []), m.home!, m.away!]);
    for (const [r, ps] of byRound) assert.equal(new Set(ps).size, ps.length, `round ${r} N=${n}`);
    assert.equal(Math.max(...f.map((m) => m.round)), n % 2 ? n : n - 1);
  }
});

test('double round robin: N(N-1) matches, each ordered pair exactly once', () => {
  for (let n = 2; n <= 20; n++) {
    const f = doubleRoundRobin(ids(n));
    assert.equal(f.length, expectedMatches.doubleRoundRobin(n));
    assert.equal(new Set(f.map((m) => `${m.home}>${m.away}`)).size, f.length);
  }
});

test('determinism: identical input gives identical output', () => {
  assert.deepEqual(singleElimination(ids(13)), singleElimination(ids(13)));
  assert.deepEqual(roundRobin(ids(9)), roundRobin(ids(9)));
});

test('invalid input rejected', () => {
  assert.throws(() => singleElimination(['A']));
  assert.throws(() => roundRobin(['A', 'A']));
  assert.throws(() => seedOrder(6));
});
