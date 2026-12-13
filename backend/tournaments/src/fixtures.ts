// Turns the pure format generators into database rows and persists them atomically (blueprint §7.1).
import { randomUUID } from 'node:crypto';
import { singleElimination, roundRobin, doubleRoundRobin } from '../../competition-engine/src/formats.ts';
import { doubleElimination } from '../../competition-engine/src/doubleElimination.ts';
import type { Fixture } from '../../competition-engine/src/formats.ts';

export interface Entrant { id: string; seed: number }
export interface PlannedMatch {
  id: string; round: number; matchNo: number; home: string | null; away: string | null;
  winnerToId: string | null; winnerToSlot: 'home' | 'away' | null;
  loserToId: string | null; loserToSlot: 'home' | 'away' | null;
  bracket: 'winners' | 'losers' | 'grand' | null; isReset: boolean;
}

export const GENERATABLE = ['single_elimination', 'double_elimination', 'round_robin', 'double_round_robin'] as const;

/** Pure planning step: validates seeds, runs the generator, assigns ids and winner links. */
export function planFixtures(format: string, entrants: Entrant[]): PlannedMatch[] {
  if (!(GENERATABLE as readonly string[]).includes(format)) throw new Error(`fixture generation for format "${format}" is not implemented yet`);
  const sorted = [...entrants].sort((a, b) => a.seed - b.seed);
  sorted.forEach((e, i) => { if (e.seed !== i + 1) throw new Error('seeds must be exactly 1..N with no gaps or duplicates before fixtures can be generated'); });
  const ids = sorted.map((e) => e.id);
  if (format === 'double_elimination') {
    const fx = doubleElimination(ids);
    const idByNo = new Map(fx.map((f) => [f.matchNo, randomUUID()]));
    return fx.map((f) => ({
      id: idByNo.get(f.matchNo)!, round: f.round, matchNo: f.matchNo, home: f.home, away: f.away,
      winnerToId: f.winnerTo ? idByNo.get(f.winnerTo.matchNo)! : null, winnerToSlot: f.winnerTo?.slot ?? null,
      loserToId: f.loserTo ? idByNo.get(f.loserTo.matchNo)! : null, loserToSlot: f.loserTo?.slot ?? null,
      bracket: f.bracket, isReset: f.isReset,
    }));
  }
  const fixtures: Fixture[] = format === 'single_elimination' ? singleElimination(ids) : format === 'round_robin' ? roundRobin(ids) : doubleRoundRobin(ids);
  const idByNo = new Map(fixtures.map((f) => [f.matchNo, randomUUID()]));
  return fixtures.map((f) => ({
    id: idByNo.get(f.matchNo)!, round: f.round, matchNo: f.matchNo, home: f.home, away: f.away,
    winnerToId: f.winnerTo ? idByNo.get(f.winnerTo.matchNo)! : null, winnerToSlot: f.winnerTo?.slot ?? null,
    loserToId: null, loserToSlot: null, bracket: null, isReset: false,
  }));
}

/** Minimal client shape (compatible with node-postgres Client/PoolClient). */
export interface Db { query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }> }

/**
 * Locks the tournament, generates fixtures from its participants and moves it to `running`, all in one transaction.
 * Refuses unless registration is closed, there are enough seeded participants and no fixtures exist yet.
 */
export async function generateFixtures(db: Db, tournamentId: string, actorUserId: string): Promise<PlannedMatch[]> {
  await db.query('BEGIN');
  try {
    await db.query(`SELECT set_config('arena.actor', $1, true)`, [actorUserId]);
    const t = (await db.query('SELECT id, organisation_id, format, status FROM tournaments WHERE id = $1 FOR UPDATE', [tournamentId])).rows[0];
    if (!t) throw new Error('tournament not found');
    if (t.status !== 'registration_closed') throw new Error(`fixtures can only be generated when registration is closed (status: ${t.status})`);
    if ((await db.query('SELECT 1 FROM matches WHERE tournament_id = $1 LIMIT 1', [tournamentId])).rowCount) throw new Error('fixtures already generated');
    const entrants = (await db.query(
      `SELECT id::text AS id, seed FROM tournament_participants WHERE tournament_id = $1 AND status IN ('registered','checked_in') ORDER BY seed NULLS LAST`, [tournamentId])).rows as Entrant[];
    if (entrants.some((e) => e.seed == null)) throw new Error('every participant must be seeded before fixtures can be generated');
    const plan = planFixtures(t.format, entrants);
    // Insert later rounds first so winner_to references already exist.
    for (const m of [...plan].sort((a, b) => b.matchNo - a.matchNo))
      await db.query(
        `INSERT INTO matches(id, tournament_id, organisation_id, home, away, round, match_no, winner_to_match_id, winner_to_slot,
                             loser_to_match_id, loser_to_slot, bracket, is_reset)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [m.id, tournamentId, t.organisation_id, m.home, m.away, m.round, m.matchNo, m.winnerToId, m.winnerToSlot,
         m.loserToId, m.loserToSlot, m.bracket, m.isReset]);
    await db.query(`UPDATE tournaments SET status = 'running' WHERE id = $1`, [tournamentId]);
    await db.query('COMMIT');
    return plan;
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  }
}
