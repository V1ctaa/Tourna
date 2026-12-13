// Deterministic fixture generators (blueprint §6.1, §7). Pure functions: same input -> same output, no randomness, no I/O.
// Participants are opaque ids ordered by seed (index 0 = top seed).

export interface Fixture {
  round: number;
  matchNo: number;            // 1-based, unique within the generated structure
  home: string | null;        // null = slot filled by a bye (single elimination only)
  away: string | null;
  /** Single elimination: where the winner goes. */
  winnerTo?: { matchNo: number; slot: 'home' | 'away' };
}

/** Standard seeded bracket order for a power-of-two size: 1v8, 4v5, 2v7, 3v6 for size 8. */
export function seedOrder(size: number): number[] {
  if (size < 1 || (size & (size - 1)) !== 0) throw new Error('size must be a power of two');
  let order = [1];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * Single elimination with automatic byes. Top seeds receive byes.
 * Bye "matches" are not played and are not counted: playable matches = N - 1 (blueprint §7).
 * Byes are resolved up front: the advancing seed is placed directly into the round-2 slot.
 */
export function singleElimination(participants: string[]): Fixture[] {
  const n = participants.length;
  if (n < 2) throw new Error('need at least 2 participants');
  if (new Set(participants).size !== n) throw new Error('participant ids must be unique');
  const size = nextPowerOfTwo(n);
  const rounds = Math.log2(size);
  const order = seedOrder(size);
  const slot = (seed: number) => (seed <= n ? participants[seed - 1] : null);

  // Build all rounds with provisional numbering, then drop bye matches and renumber.
  type Node = Fixture & { id: string; played: boolean };
  const byRound: Node[][] = [];
  for (let r = 1; r <= rounds; r++) {
    const count = size / 2 ** r;
    byRound.push(Array.from({ length: count }, (_, i) => ({ id: `${r}.${i}`, round: r, matchNo: 0, home: null, away: null, played: true })));
  }
  byRound[0].forEach((m, i) => { m.home = slot(order[2 * i]); m.away = slot(order[2 * i + 1]); });

  // Resolve byes in round 1: a match with a missing side is not played; the other side advances.
  // r is the index into byRound of the round being filled (1 = round 2).
  const advance = (r: number, i: number, who: string) => {
    const next = byRound[r]?.[Math.floor(i / 2)];
    if (!next) return;
    if (i % 2 === 0) next.home = who; else next.away = who;
  };
  byRound[0].forEach((m, i) => {
    if (m.home === null || m.away === null) { m.played = false; advance(1, i, (m.home ?? m.away)!); }
  });

  const played = byRound.flatMap((round) => round.filter((m) => m.played));
  played.forEach((m, k) => { m.matchNo = k + 1; });
  const index = new Map(played.map((m) => [m.id, m]));
  for (const m of played) {
    const [r, i] = m.id.split('.').map(Number);
    if (r < rounds) {
      const target = index.get(`${r + 1}.${Math.floor(i / 2)}`)!;
      m.winnerTo = { matchNo: target.matchNo, slot: i % 2 === 0 ? 'home' : 'away' };
    }
  }
  return played.map(({ id, played: _p, ...f }) => f);
}

/** Circle-method round robin. Odd N gets a rotating bye (the bye pairing is omitted). Each pair meets exactly once. */
export function roundRobin(participants: string[]): Fixture[] {
  const n = participants.length;
  if (n < 2) throw new Error('need at least 2 participants');
  if (new Set(participants).size !== n) throw new Error('participant ids must be unique');
  const ring: (string | null)[] = n % 2 ? [...participants, null] : [...participants];
  const m = ring.length;
  const out: Fixture[] = [];
  let matchNo = 1;
  for (let r = 0; r < m - 1; r++) {
    for (let i = 0; i < m / 2; i++) {
      const a = ring[i], b = ring[m - 1 - i];
      if (a === null || b === null) continue;
      // Alternate home/away across rounds for the fixed position to balance venues.
      const flip = i === 0 && r % 2 === 1;
      out.push({ round: r + 1, matchNo: matchNo++, home: flip ? b : a, away: flip ? a : b });
    }
    ring.splice(1, 0, ring.pop() as string | null); // rotate all but the first element
  }
  return out;
}

/** Double round robin: second leg repeats every pairing with home/away reversed. M = N(N-1). */
export function doubleRoundRobin(participants: string[]): Fixture[] {
  const first = roundRobin(participants);
  const rounds = Math.max(...first.map((f) => f.round));
  const second = first.map((f, i) => ({ round: f.round + rounds, matchNo: first.length + i + 1, home: f.away, away: f.home }));
  return [...first, ...second];
}

export const expectedMatches = {
  singleElimination: (n: number) => n - 1,
  roundRobin: (n: number) => (n * (n - 1)) / 2,
  doubleRoundRobin: (n: number) => n * (n - 1),
};
