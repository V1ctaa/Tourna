import test from 'node:test';
import assert from 'node:assert/strict';
import { doubleElimination, doubleEliminationMatches } from '../src/doubleElimination.ts';
import type { DEFixture } from '../src/doubleElimination.ts';
import { evaluateSeries, winsNeeded } from '../src/bestOf.ts';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `P${i + 1}`);
function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Plays a whole bracket. `pick` decides the winner side of each match. Returns played matches in order and the champion. */
function simulate(f: DEFixture[], pick: (m: DEFixture, home: string, away: string) => 'home' | 'away') {
  const slots = new Map<number, { home: string | null; away: string | null }>(f.map((m) => [m.matchNo, { home: m.home, away: m.away }]));
  const played: { m: DEFixture; home: string; away: string; winner: string }[] = [];
  const done = new Set<number>();
  const reset = f.find((m) => m.isReset);
  const gf = f.find((m) => m.bracket === 'grand' && !m.isReset)!;
  let champion: string | null = null;
  for (let guard = 0; guard < 10000; guard++) {
    const next = f.find((m) => !done.has(m.matchNo) && slots.get(m.matchNo)!.home && slots.get(m.matchNo)!.away);
    if (!next) break;
    const s = slots.get(next.matchNo)!;
    const side = pick(next, s.home!, s.away!);
    const winner = side === 'home' ? s.home! : s.away!, loser = side === 'home' ? s.away! : s.home!;
    played.push({ m: next, home: s.home!, away: s.away!, winner }); done.add(next.matchNo);
    if (next.winnerTo) slots.get(next.winnerTo.matchNo)![next.winnerTo.slot] = winner;
    if (next.loserTo) slots.get(next.loserTo.matchNo)![next.loserTo.slot] = loser;
    if (next === gf && reset) {
      if (side === 'away') { slots.get(reset.matchNo)!.home = s.home; slots.get(reset.matchNo)!.away = s.away; } else champion = winner;
    }
    if (next === gf && !reset) champion = winner;
    if (next.isReset) champion = winner;
  }
  return { played, champion };
}

test('every N in 3..64: 2N-2 played matches when the winners-bracket champion wins; everyone placed exactly once', () => {
  for (let n = 3; n <= 64; n++) {
    const f = doubleElimination(ids(n));
    const live = f.filter((m) => !m.isReset);
    assert.equal(live.length, doubleEliminationMatches(n), `N=${n}`);
    const seen: string[] = [];
    for (const m of f) for (const p of [m.home, m.away]) if (p) seen.push(p);
    assert.equal(new Set(seen).size, n, `N=${n} unique`); assert.equal(seen.length, n, `N=${n} placed once`);
    assert.equal(f.filter((m) => m.isReset).length, 1);
  }
});

test('link integrity: forward-only links, each slot fed exactly once, every non-final match has a winner route', () => {
  for (let n = 3; n <= 40; n++) {
    const f = doubleElimination(ids(n));
    const by = new Map(f.map((m) => [m.matchNo, m]));
    const fed = new Map<string, number>();
    for (const m of f) for (const [kind, l] of [['w', m.winnerTo], ['l', m.loserTo]] as const) {
      if (!l) continue;
      assert.ok(l.matchNo > m.matchNo, `forward link N=${n}`);
      const key = `${l.matchNo}.${l.slot}`; fed.set(key, (fed.get(key) ?? 0) + 1);
      assert.ok(by.has(l.matchNo)); void kind;
    }
    for (const [k, c] of fed) assert.equal(c, 1, `slot ${k} fed once N=${n}`);
    for (const m of f) {
      if (m.bracket === 'grand') { assert.equal(m.winnerTo, null); assert.equal(m.loserTo, null); continue; }
      assert.ok(m.winnerTo, `winner route m${m.matchNo} N=${n}`);
      if (m.bracket === 'losers') assert.equal(m.loserTo, null, 'losers-bracket loss = elimination');
    }
    // every winners-bracket match that is played by two real people sends its loser somewhere
    for (const m of f.filter((x) => x.bracket === 'winners')) assert.ok(m.loserTo, `WB loser route m${m.matchNo} N=${n}`);
    // every real match has both slots fed (directly or by a route)
    for (const m of f.filter((x) => !x.isReset)) {
      const homeFed = m.home || fed.has(`${m.matchNo}.home`), awayFed = m.away || fed.has(`${m.matchNo}.away`);
      assert.ok(homeFed && awayFed, `m${m.matchNo} both slots fed N=${n}`);
    }
  }
});

test('simulation (top seed always wins): seed 1 is champion, 2N-2 matches, reset never played', () => {
  for (let n = 3; n <= 48; n++) {
    const f = doubleElimination(ids(n));
    const r = simulate(f, (_m, h, a) => (Number(h.slice(1)) < Number(a.slice(1)) ? 'home' : 'away'));
    assert.equal(r.champion, 'P1', `N=${n}`);
    assert.equal(r.played.length, 2 * n - 2, `N=${n}`);
  }
});

test('simulation (random outcomes, 186 brackets): bracket always resolves; 2N-2 matches or 2N-1 with a reset; each loser loses exactly twice', () => {
  for (let n = 3; n <= 33; n += 1) for (let s = 0; s < 6; s++) {
    const rand = rng(n * 1000 + s);
    const f = doubleElimination(ids(n));
    const r = simulate(f, () => (rand() < 0.5 ? 'home' : 'away'));
    assert.ok(r.champion, `champion exists N=${n} s=${s}`);
    const resetPlayed = r.played.some((p) => p.m.isReset);
    assert.equal(r.played.length, resetPlayed ? 2 * n - 1 : 2 * n - 2, `N=${n} s=${s}`);
    const losses = new Map<string, number>();
    for (const p of r.played) { const l = p.winner === p.home ? p.away : p.home; losses.set(l, (losses.get(l) ?? 0) + 1); }
    for (const id of ids(n)) {
      const expected = id === r.champion ? (resetPlayed ? 1 : 0) : 2;
      assert.equal(losses.get(id) ?? 0, expected, `${id} losses N=${n} s=${s}`);
    }
  }
});

test('reset can be disabled; determinism; invalid input', () => {
  assert.equal(doubleElimination(ids(8), { bracketReset: false }).some((m) => m.isReset), false);
  assert.deepEqual(doubleElimination(ids(11)), doubleElimination(ids(11)));
  assert.throws(() => doubleElimination(ids(2)), /at least 3/);
  assert.throws(() => doubleElimination(['A', 'A', 'B']), /unique/);
});

test('best-of series: clinch, ordering, and rejection of games after the decision', () => {
  assert.equal(winsNeeded(3), 2); assert.equal(winsNeeded(5), 3); assert.equal(winsNeeded(1), 1);
  assert.throws(() => winsNeeded(4)); assert.throws(() => winsNeeded(0));
  assert.deepEqual(evaluateSeries(3, ['home']), { status: 'in_progress', homeWins: 1, awayWins: 0, winsNeeded: 2, winner: null, maxGamesRemaining: 2 });
  assert.equal(evaluateSeries(3, ['home', 'away', 'away']).winner, 'away');
  assert.equal(evaluateSeries(5, ['home', 'home', 'away', 'away', 'home']).winner, 'home');
  assert.equal(evaluateSeries(3, ['home', 'home']).status, 'complete');
  assert.throws(() => evaluateSeries(3, ['home', 'home', 'away']), /already decided/);
  assert.throws(() => evaluateSeries(3, ['home', 'draw' as never]), /winner/);
  assert.equal(evaluateSeries(7, []).maxGamesRemaining, 7);
});
