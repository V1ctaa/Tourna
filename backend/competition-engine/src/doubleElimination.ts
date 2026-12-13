// Double elimination (blueprint §6.1, §7.2): winners bracket, losers bracket, grand final, optional bracket reset.
// Pure and deterministic. Any N >= 3: the bracket is built for the next power of two and matches that can never have two
// real participants are pruned (byes), with participants/outputs passed through to where they actually play.

export interface DEFixture {
  matchNo: number;
  bracket: 'winners' | 'losers' | 'grand';
  round: number;                     // round within the bracket (grand final = 1, reset = 2)
  home: string | null;               // participant id when known at creation (round-1 entrants and bye advancers)
  away: string | null;
  winnerTo: { matchNo: number; slot: 'home' | 'away' } | null;
  loserTo: { matchNo: number; slot: 'home' | 'away' } | null;   // null = eliminated (or n/a for the grand final)
  isReset: boolean;                  // the conditional second grand final; both slots are filled by the grand final itself
}

type Src = { t: 'p'; id: string } | { t: 'w'; n: Node } | { t: 'l'; n: Node } | { t: 'e' };
type Res = { k: 'p'; id: string } | { k: 'm'; n: Node; out: 'w' | 'l' } | { k: 'e' };
interface Node {
  bracket: 'winners' | 'losers' | 'grand'; round: number; a: Src; b: Src;
  ra?: Res; rb?: Res; live?: boolean; matchNo?: number;
  winnerTo?: { n: Node; slot: 'home' | 'away' }; loserTo?: { n: Node; slot: 'home' | 'away' };
}

import { seedOrder, nextPowerOfTwo } from './formats.ts';

export function doubleElimination(participants: string[], opts: { bracketReset?: boolean } = {}): DEFixture[] {
  const n = participants.length;
  if (n < 3) throw new Error('double elimination needs at least 3 participants');
  if (new Set(participants).size !== n) throw new Error('participant ids must be unique');
  const reset = opts.bracketReset ?? true;
  const S = nextPowerOfTwo(n), k = Math.log2(S);
  const order = seedOrder(S);
  const seat = (seed: number): Src => (seed <= n ? { t: 'p', id: participants[seed - 1] } : { t: 'e' });

  const nodes: Node[] = [];
  const mk = (bracket: Node['bracket'], round: number, a: Src, b: Src): Node => { const x: Node = { bracket, round, a, b }; nodes.push(x); return x; };

  const WB: Node[][] = [];
  WB.push(Array.from({ length: S / 2 }, (_, i) => mk('winners', 1, seat(order[2 * i]), seat(order[2 * i + 1]))));
  for (let r = 2; r <= k; r++) {
    const prev = WB[r - 2];
    WB.push(Array.from({ length: S / 2 ** r }, (_, i) => mk('winners', r, { t: 'w', n: prev[2 * i] }, { t: 'w', n: prev[2 * i + 1] })));
  }
  const LB: Node[][] = [];   // LB[round-1]
  for (let j = 1; j <= k - 1; j++) {
    const c = S / 2 ** (j + 1);
    // odd round 2j-1
    const feed = j === 1 ? WB[0] : LB[2 * (j - 1) - 1];
    LB.push(Array.from({ length: c }, (_, i) =>
      mk('losers', 2 * j - 1, j === 1 ? { t: 'l', n: feed[2 * i] } : { t: 'w', n: feed[2 * i] }, j === 1 ? { t: 'l', n: feed[2 * i + 1] } : { t: 'w', n: feed[2 * i + 1] })));
    // even round 2j: LB winners vs WB(j+1) losers (reversed to postpone rematches)
    const lbPrev = LB[2 * j - 2], wbLosers = WB[j];
    LB.push(Array.from({ length: c }, (_, i) => mk('losers', 2 * j, { t: 'w', n: lbPrev[i] }, { t: 'l', n: wbLosers[c - 1 - i] })));
  }
  const gf = mk('grand', 1, { t: 'w', n: WB[k - 1][0] }, { t: 'w', n: LB[LB.length - 1][0] });

  // Resolve byes in creation order (sources always precede their consumers).
  const resolve = (s: Src): Res => {
    if (s.t === 'p') return { k: 'p', id: s.id };
    if (s.t === 'e') return { k: 'e' };
    const m = s.n;
    if (m.live) return { k: 'm', n: m, out: s.t };
    // Pruned match: the winner output is whichever side is real; there is no loser.
    if (s.t === 'l') return { k: 'e' };
    return m.ra!.k === 'e' ? m.rb! : m.ra!;
  };
  for (const nd of nodes) {
    nd.ra = resolve(nd.a); nd.rb = resolve(nd.b);
    nd.live = nd.ra.k !== 'e' && nd.rb.k !== 'e';
  }
  const live = nodes.filter((x) => x.live);
  live.forEach((x, i) => { x.matchNo = i + 1; });
  const link = (r: Res, to: Node, slot: 'home' | 'away') => {
    if (r.k !== 'm') return;
    const field = r.out === 'w' ? 'winnerTo' : 'loserTo';
    if (r.n[field]) throw new Error('internal: bracket output used twice');
    r.n[field] = { n: to, slot };
  };
  for (const nd of live) { link(nd.ra!, nd, 'home'); link(nd.rb!, nd, 'away'); }

  const out: DEFixture[] = live.map((nd) => ({
    matchNo: nd.matchNo!, bracket: nd.bracket, round: nd.round,
    home: nd.ra!.k === 'p' ? nd.ra!.id : null, away: nd.rb!.k === 'p' ? nd.rb!.id : null,
    winnerTo: nd.winnerTo ? { matchNo: nd.winnerTo.n.matchNo!, slot: nd.winnerTo.slot } : null,
    loserTo: nd.loserTo ? { matchNo: nd.loserTo.n.matchNo!, slot: nd.loserTo.slot } : null,
    isReset: false,
  }));
  if (reset) out.push({ matchNo: out.length + 1, bracket: 'grand', round: 2, home: null, away: null, winnerTo: null, loserTo: null, isReset: true });
  void gf;
  return out;
}

/** Played-match count when the winners-bracket champion wins the grand final (no reset). */
export const doubleEliminationMatches = (n: number) => 2 * n - 2;
