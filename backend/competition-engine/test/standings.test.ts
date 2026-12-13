import test from 'node:test';
import assert from 'node:assert/strict';
import { computeStandings, FOOTBALL_DEFAULT } from '../src/standings.ts';
import type { MatchResult, StandingsConfig } from '../src/standings.ts';

const v = (home: string, hs: number, as: number, away: string, status: MatchResult['status'] = 'verified'): MatchResult =>
  ({ home, away, homeScore: hs, awayScore: as, status });

// Reference league, derived by hand (not by the engine):
//   A: P3 W1 D1 L1 GF3 GA2 GD+1 Pts4    B: P3 W1 D1 L1 GF5 GA5 GD0 Pts4
//   C: P3 W0 D3 L0 GF4 GA4 GD0 Pts3     D: P3 W1 D1 L1 GF3 GA4 GD-1 Pts4
const league: MatchResult[] = [v('A', 2, 0, 'B'), v('A', 1, 1, 'C'), v('A', 0, 1, 'D'), v('B', 2, 2, 'C'), v('B', 3, 1, 'D'), v('C', 1, 1, 'D')];
const teams = ['A', 'B', 'C', 'D'];

test('hand-derived reference table: stats', () => {
  const t = Object.fromEntries(computeStandings(teams, league).map((r) => [r.id, r]));
  assert.deepEqual([t.A.played, t.A.won, t.A.drawn, t.A.lost, t.A.goalsFor, t.A.goalsAgainst, t.A.goalDifference, t.A.points], [3, 1, 1, 1, 3, 2, 1, 4]);
  assert.deepEqual([t.B.goalsFor, t.B.goalsAgainst, t.B.goalDifference, t.B.points], [5, 5, 0, 4]);
  assert.deepEqual([t.C.won, t.C.drawn, t.C.lost, t.C.points], [0, 3, 0, 3]);
  assert.deepEqual([t.D.goalsFor, t.D.goalsAgainst, t.D.goalDifference, t.D.points], [3, 4, -1, 4]);
});

test('default order: points, then goal difference', () => {
  assert.deepEqual(computeStandings(teams, league).map((r) => r.id), ['A', 'B', 'D', 'C']);
});

test('tie-break order is configurable, not hard-coded: goals-for first gives B, A, D', () => {
  const cfg: StandingsConfig = { ...FOOTBALL_DEFAULT, tiebreakers: ['goalsFor', 'goalDifference'] };
  // GF: A3 B5 D3 -> B first; A and D level on GF -> GD: A+1 over D-1.
  assert.deepEqual(computeStandings(teams, league, cfg).map((r) => r.id), ['B', 'A', 'D', 'C']);
});

test('head-to-head among tied teams only (C is excluded from the mini-table)', () => {
  const cfg: StandingsConfig = { ...FOOTBALL_DEFAULT, tiebreakers: ['headToHeadPoints', 'headToHeadGoalDifference'] };
  // A,B,D each have 3 h2h points (A>B, D>A, B>D); h2h GD: A+1, B0, D-1.
  const rows = computeStandings(teams, league, cfg);
  assert.deepEqual(rows.map((r) => r.id), ['A', 'B', 'D', 'C']);
  assert.ok(rows.every((r) => !r.unresolvedTie));
});

test('configurable points (e.g. 2-1-0) change the table', () => {
  const cfg: StandingsConfig = { points: { win: 2, draw: 1, loss: 0 }, tiebreakers: ['goalDifference'] };
  const t = Object.fromEntries(computeStandings(teams, league, cfg).map((r) => [r.id, r.points]));
  assert.deepEqual(t, { A: 3, B: 3, C: 3, D: 3 });
});

test('unverified and disputed results never count', () => {
  const rows = computeStandings(['A', 'B'], [v('A', 5, 0, 'B', 'unverified'), v('B', 1, 0, 'A', 'disputed')]);
  assert.ok(rows.every((r) => r.played === 0 && r.points === 0));
});

test('unresolved ties are flagged, ordered deterministically by id, and share no hidden advantage', () => {
  const draws = [v('X', 0, 0, 'Y'), v('Y', 0, 0, 'Z'), v('Z', 0, 0, 'X')];
  const rows = computeStandings(['Z', 'X', 'Y'], draws);
  assert.deepEqual(rows.map((r) => r.id), ['X', 'Y', 'Z']);
  assert.ok(rows.every((r) => r.unresolvedTie));
});

test('form is chronological; invalid input rejected', () => {
  const rows = computeStandings(['A', 'B'], [v('A', 1, 0, 'B'), v('B', 2, 2, 'A'), v('A', 0, 3, 'B')]);
  assert.deepEqual(rows.find((r) => r.id === 'A')!.form, ['W', 'D', 'L']);
  assert.throws(() => computeStandings(['A', 'B'], [v('A', 1, 0, 'Q')]));
  assert.throws(() => computeStandings(['A', 'B'], [v('A', -1, 0, 'B')]));
  assert.throws(() => computeStandings(['A', 'A'], []));
});

test('standings are invariant to the order results are supplied (except form)', () => {
  const a = computeStandings(teams, league).map((r) => r.id);
  const b = computeStandings(teams, [...league].reverse()).map((r) => r.id);
  assert.deepEqual(a, b);
});
