// Best-of-N series evaluation (blueprint §6.1). Pure.
export type Side = 'home' | 'away';
export interface SeriesState {
  status: 'in_progress' | 'complete';
  homeWins: number; awayWins: number;
  winsNeeded: number;
  winner: Side | null;
  /** Maximum games still possibly needed. */
  maxGamesRemaining: number;
}

export function winsNeeded(bestOf: number): number {
  if (!Number.isInteger(bestOf) || bestOf < 1 || bestOf % 2 === 0) throw new Error('bestOf must be a positive odd integer');
  return (bestOf + 1) / 2;
}

/** Evaluates a series from the ordered game winners. Rejects games recorded after the series was already decided or beyond bestOf. */
export function evaluateSeries(bestOf: number, games: Side[]): SeriesState {
  const need = winsNeeded(bestOf);
  let h = 0, a = 0;
  for (let i = 0; i < games.length; i++) {
    if (h === need || a === need) throw new Error(`game ${i + 1} recorded after the series was already decided`);
    if (games[i] === 'home') h++; else if (games[i] === 'away') a++; else throw new Error('each game needs a winner (home or away)');
  }
  const winner: Side | null = h === need ? 'home' : a === need ? 'away' : null;
  return { status: winner ? 'complete' : 'in_progress', homeWins: h, awayWins: a, winsNeeded: need, winner,
    maxGamesRemaining: winner ? 0 : (need - h) + (need - a) - 1 };
}
