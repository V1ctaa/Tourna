// League standings with configurable, ordered tie-breakers (blueprint §7.3). Pure and deterministic.
// Only VERIFIED results are counted: unverified/disputed results never move the table (blueprint §3, §9.2).

export interface MatchResult {
  home: string; away: string;
  homeScore: number; awayScore: number;
  status: 'verified' | 'unverified' | 'disputed';
}

export type Criterion =
  | 'goalDifference' | 'goalsFor' | 'wins'
  | 'headToHeadPoints' | 'headToHeadGoalDifference' | 'headToHeadGoalsFor';

export interface StandingsConfig {
  points: { win: number; draw: number; loss: number };
  /** Applied in order after total points. Not hard-coded: organisers choose the order. */
  tiebreakers: Criterion[];
}

export const FOOTBALL_DEFAULT: StandingsConfig = {
  points: { win: 3, draw: 1, loss: 0 },
  tiebreakers: ['goalDifference', 'goalsFor'],
};

export interface Row {
  id: string; played: number; won: number; drawn: number; lost: number;
  goalsFor: number; goalsAgainst: number; goalDifference: number; points: number;
  form: ('W' | 'D' | 'L')[];           // chronological, as supplied
  rank: number;
  /** True when this row is still level with a neighbour after every configured tie-breaker. */
  unresolvedTie: boolean;
  /** Rows sharing a tieGroup are inseparable by the configured criteria (used to detect ties across a qualification cut-line). */
  tieGroup: number;
}

type Stats = { points: number; gd: number; gf: number; wins: number };

function tally(ids: string[], results: MatchResult[], cfg: StandingsConfig, onlyAmong?: Set<string>): Map<string, Stats> {
  const m = new Map<string, Stats>(ids.map((id) => [id, { points: 0, gd: 0, gf: 0, wins: 0 }]));
  for (const r of results) {
    if (r.status !== 'verified') continue;
    if (onlyAmong && !(onlyAmong.has(r.home) && onlyAmong.has(r.away))) continue;
    const h = m.get(r.home), a = m.get(r.away);
    if (!h || !a) continue;
    h.gf += r.homeScore; a.gf += r.awayScore;
    h.gd += r.homeScore - r.awayScore; a.gd += r.awayScore - r.homeScore;
    if (r.homeScore > r.awayScore) { h.points += cfg.points.win; a.points += cfg.points.loss; h.wins++; }
    else if (r.homeScore < r.awayScore) { a.points += cfg.points.win; h.points += cfg.points.loss; a.wins++; }
    else { h.points += cfg.points.draw; a.points += cfg.points.draw; }
  }
  return m;
}

function value(c: Criterion, id: string, full: Map<string, Stats>, h2h: Map<string, Stats>): number {
  switch (c) {
    case 'goalDifference': return full.get(id)!.gd;
    case 'goalsFor': return full.get(id)!.gf;
    case 'wins': return full.get(id)!.wins;
    case 'headToHeadPoints': return h2h.get(id)!.points;
    case 'headToHeadGoalDifference': return h2h.get(id)!.gd;
    case 'headToHeadGoalsFor': return h2h.get(id)!.gf;
  }
}

/** Orders a group of teams level on points, applying criteria in order; returns ordered sub-groups (ties kept together). */
function resolve(group: string[], criteria: Criterion[], results: MatchResult[], cfg: StandingsConfig, full: Map<string, Stats>): string[][] {
  if (group.length <= 1 || criteria.length === 0) return [group];
  const [c, ...rest] = criteria;
  // Head-to-head criteria are computed among the currently tied teams only.
  const h2h = tally(group, results, cfg, new Set(group));
  const buckets = new Map<number, string[]>();
  for (const id of group) { const v = value(c, id, full, h2h); buckets.set(v, [...(buckets.get(v) ?? []), id]); }
  return [...buckets.entries()].sort((a, b) => b[0] - a[0]).flatMap(([, ids]) => resolve(ids, rest, results, cfg, full));
}

export function computeStandings(teamIds: string[], results: MatchResult[], cfg: StandingsConfig = FOOTBALL_DEFAULT): Row[] {
  if (new Set(teamIds).size !== teamIds.length) throw new Error('team ids must be unique');
  const known = new Set(teamIds);
  for (const r of results) {
    if (!known.has(r.home) || !known.has(r.away) || r.home === r.away) throw new Error(`invalid fixture ${r.home} v ${r.away}`);
    if (!Number.isInteger(r.homeScore) || !Number.isInteger(r.awayScore) || r.homeScore < 0 || r.awayScore < 0) throw new Error('scores must be non-negative integers');
  }
  const full = tally(teamIds, results, cfg);
  const rec = new Map(teamIds.map((id) => [id, { played: 0, won: 0, drawn: 0, lost: 0, ga: 0, form: [] as ('W' | 'D' | 'L')[] }]));
  for (const r of results) {
    if (r.status !== 'verified') continue;
    const side = (id: string, f: number, a: number) => {
      const x = rec.get(id)!; x.played++; x.ga += a;
      const o = f > a ? 'W' : f < a ? 'L' : 'D';
      if (o === 'W') x.won++; else if (o === 'L') x.lost++; else x.drawn++;
      x.form.push(o);
    };
    side(r.home, r.homeScore, r.awayScore); side(r.away, r.awayScore, r.homeScore);
  }
  // Primary: points. Then configured tie-breakers within each points bucket.
  const byPoints = new Map<number, string[]>();
  for (const id of teamIds) { const p = full.get(id)!.points; byPoints.set(p, [...(byPoints.get(p) ?? []), id]); }
  const ordered: string[][] = [...byPoints.entries()].sort((a, b) => b[0] - a[0])
    .flatMap(([, ids]) => resolve(ids, cfg.tiebreakers, results, cfg, full));

  const rows: Row[] = [];
  for (const [tieGroup, grp] of ordered.entries()) {
    // Unresolved ties are listed in id order (deterministic) and flagged rather than hidden.
    for (const id of [...grp].sort()) {
      const s = full.get(id)!, x = rec.get(id)!;
      rows.push({ id, played: x.played, won: x.won, drawn: x.drawn, lost: x.lost, goalsFor: s.gf, goalsAgainst: x.ga,
        goalDifference: s.gf - x.ga, points: s.points, form: x.form, rank: rows.length + 1, unresolvedTie: grp.length > 1, tieGroup });
    }
  }
  return rows;
}
