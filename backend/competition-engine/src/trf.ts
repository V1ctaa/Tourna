// Minimal reader/validator for the FIDE tournament report file (TRF) player lines, used to consume independent reference data
// for the Swiss module (blueprint 36.4). Parses only what pairing verification needs; it is NOT a full TRF implementation.

export type Colour = 'w' | 'b' | '-';
export interface RoundEntry {
  round: number;                 // 1-based
  opponent: number | null;       // starting rank of the opponent; null when unpaired (bye / absence)
  colour: Colour | null;         // null when blank
  result: string;                // TRF result code: 1 0 = + - H F U Z W D L, or ' ' when absent
}
export interface TrfPlayer { rank: number; name: string; rating: number | null; points: number; entries: RoundEntry[] }
export interface Tournament { name: string; players: Map<number, TrfPlayer>; roundsPlayed: number; system: string | null; declaredRounds: number | null }

const ROUND_START = 91, ROUND_WIDTH = 10;

export function parseTrf(text: string): Tournament {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const players = new Map<number, TrfPlayer>();
  let name = '', system: string | null = null, declaredRounds: number | null = null;
  for (const raw of lines) {
    const code = raw.slice(0, 3);
    if (code === '012') name = raw.slice(4).trim();
    else if (code === '092') system = raw.slice(4).trim();
    else if (raw.startsWith('XXR')) declaredRounds = Number(raw.slice(3).trim());
    else if (code === '001') {
      const rank = Number(raw.slice(4, 8));
      if (!Number.isInteger(rank) || rank < 1) throw new Error(`bad starting rank in line: ${raw.slice(0, 20)}`);
      const rating = raw.slice(48, 52).trim();
      const entries: RoundEntry[] = [];
      for (let r = 0, i = ROUND_START; i + 8 <= raw.length; r++, i += ROUND_WIDTH) {
        const opp = raw.slice(i, i + 4).trim();
        const colour = raw[i + 5] ?? ' ';
        const result = raw[i + 7] ?? ' ';
        if (opp === '' && colour === ' ' && result === ' ') { entries.push({ round: r + 1, opponent: null, colour: null, result: ' ' }); continue; }
        entries.push({ round: r + 1, opponent: opp === '0000' || opp === '0' ? null : Number(opp), colour: colour === ' ' ? null : (colour as Colour), result });
      }
      players.set(rank, { rank, name: raw.slice(14, 47).trim(), rating: rating ? Number(rating) : null, points: Number(raw.slice(80, 84)), entries });
    }
  }
  const roundsPlayed = Math.max(0, ...[...players.values()].map((p) => p.entries.length));
  return { name, players, roundsPlayed, system, declaredRounds };
}

const POINTS = { win: 1, draw: 0.5, loss: 0, pab: 1 } as const;
export function pointsFor(result: string): number {
  switch (result) {
    case '1': case '+': case 'W': case 'F': case 'U': return 1;   // win, forfeit win, unplayed win, full-point bye, pairing-allocated bye
    case '=': case 'D': case 'H': return 0.5;                      // draw, half-point bye
    case '0': case '-': case 'L': case 'Z': case ' ': return 0;    // losses, zero-point bye, absence
    default: throw new Error(`unknown result code "${result}"`);
  }
}
void POINTS;

/** Result codes of games that were actually played over the board. */
export const PLAYED = ['1', '0', '='];

// Acceptable result codes for the opponent. A forfeit loss may face a forfeit win or another forfeit loss (neither player showed up).
const COMPLEMENT: Record<string, string[]> = { '1': ['0'], '0': ['1'], '=': ['='], '+': ['-'], '-': ['+', '-'], W: ['L'], L: ['W'], D: ['D'] };

/** Consistency problems in a tournament file; an empty list means the data is internally coherent. */
export function checkTournament(t: Tournament): string[] {
  const problems: string[] = [];
  for (const p of t.players.values()) {
    const total = p.entries.reduce((s, e) => s + pointsFor(e.result), 0);
    if (Math.abs(total - p.points) > 1e-9) problems.push(`player ${p.rank}: declared ${p.points} points but results sum to ${total}`);
    // Only games actually played count as a meeting. Forfeits (+/-) and unplayed results (W/D/L) do not: the reference engine
    // pairs such players again. ASSUMED from that behaviour; to be confirmed against the FIDE text (see ruleset claims).
    const opponents = p.entries.filter((e) => e.opponent !== null && PLAYED.includes(e.result)).map((e) => e.opponent);
    const seen = new Set<number>();
    for (const o of opponents) { if (o === null) continue; if (seen.has(o)) problems.push(`player ${p.rank} meets ${o} more than once`); seen.add(o); }
    if (p.entries.filter((e) => e.result === 'U').length > 1) problems.push(`player ${p.rank} received more than one pairing-allocated bye`);
  }
  for (const p of t.players.values()) for (const e of p.entries) {
    if (e.opponent === null) continue;
    const q = t.players.get(e.opponent);
    if (!q) { problems.push(`round ${e.round}: player ${p.rank} has unknown opponent ${e.opponent}`); continue; }
    const f = q.entries[e.round - 1];
    if (!f || f.opponent !== p.rank) { problems.push(`round ${e.round}: ${p.rank} v ${e.opponent} is not mirrored`); continue; }
    if (e.colour && e.colour !== '-' && f.colour && f.colour !== '-' && e.colour === f.colour) problems.push(`round ${e.round}: ${p.rank} and ${e.opponent} have the same colour`);
    if (COMPLEMENT[e.result] !== undefined && !COMPLEMENT[e.result].includes(f.result)) problems.push(`round ${e.round}: ${p.rank} (${e.result}) and ${e.opponent} (${f.result}) results disagree`);
  }
  return problems;
}

/** Pairings of one round as the file records them (each played pair once, higher-ranked-first), plus the pairing-allocated bye. */
export function roundPairings(t: Tournament, round: number) {
  const pairs: { white: number; black: number }[] = [];
  let bye: number | null = null;
  for (const p of t.players.values()) {
    const e = p.entries[round - 1];
    if (!e) continue;
    if (e.result === 'U') bye = p.rank;
    else if (e.opponent !== null && e.colour === 'w') pairs.push({ white: p.rank, black: e.opponent });
  }
  pairs.sort((a, b) => Math.min(a.white, a.black) - Math.min(b.white, b.black));
  return { pairs, bye };
}
