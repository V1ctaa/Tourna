// DB-backed tests. Run via scripts/test/db-tournament-test.sh (creates a throwaway database and sets ARENA_DB_TEST=1).
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { generateFixtures, planFixtures } from '../src/fixtures.ts';
import { computeStandings } from '../../competition-engine/src/standings.ts';

const RUN = process.env.ARENA_DB_TEST === '1';
const U = (n: number) => `00000000-0000-0000-0000-00000000000${n}`;
const [ORGANISER, OFFICIAL, VERIFIER, REVIEWER] = [U(1), U(2), U(3), U(4)];
const ORG = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

async function setup() {
  const c = new pg.Client(); await c.connect();
  for (const n of [1, 2, 3, 4]) await c.query(`INSERT INTO users(id,email,password_hash) VALUES ($1,$2,'h') ON CONFLICT DO NOTHING`, [U(n), `u${n}@x.com`]);
  await c.query(`INSERT INTO organisations(id,name,kind) VALUES ($1,'Org','club') ON CONFLICT DO NOTHING`, [ORG]);
  return c;
}
async function newTournament(c: pg.Client, format: string, n: number, opts: { seeds?: boolean; max?: number; min?: number; close?: boolean } = {}) {
  const { rows: [t] } = await c.query(
    `INSERT INTO tournaments(organisation_id,name,game_id,competition_type,format,min_participants,max_participants,created_by)
     VALUES ($1,$2,1,'teams',$3,$4,$5,$6) RETURNING id`, [ORG, `T ${format} ${n}`, format, opts.min ?? 2, opts.max ?? 64, ORGANISER]);
  for (const s of ['published', 'registration_open']) await c.query('UPDATE tournaments SET status=$2 WHERE id=$1', [t.id, s]);
  for (let i = 1; i <= n; i++)
    await c.query('INSERT INTO tournament_participants(tournament_id,display_name,seed) VALUES ($1,$2,$3)', [t.id, `Team ${i}`, opts.seeds === false ? null : i]);
  if (opts.close !== false) await c.query(`UPDATE tournaments SET status='registration_closed' WHERE id=$1`, [t.id]);
  return t.id as string;
}
const as = (c: pg.Client, u: string, reason = '') => c.query(`SELECT set_config('arena.actor',$1,false), set_config('arena.reason',$2,false)`, [u, reason]);
const setStatus = async (c: pg.Client, id: string, to: string, actor: string, reason = '', extra = '') => {
  await as(c, actor, reason); await c.query(`UPDATE matches SET status=$2 ${extra} WHERE id=$1`, [id, to]);
};
async function play(c: pg.Client, id: string, h: number, a: number) {
  for (const s of ['CHECK_IN', 'READY', 'LIVE']) await setStatus(c, id, s, OFFICIAL);
  await setStatus(c, id, 'COMPLETED', OFFICIAL, '', `, score_home=${h}, score_away=${a}`);
  await setStatus(c, id, 'RESULT_VERIFIED', VERIFIER);
}
const matches = async (c: pg.Client, tid: string) => (await c.query('SELECT * FROM matches WHERE tournament_id=$1 ORDER BY match_no', [tid])).rows;
const rejects = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => re.test(e.message) || (() => { throw new Error(`wrong error: ${e.message}`); })());

test('games catalogue is seeded with 24 games (UNVERIFIED rules)', { skip: !RUN }, async () => {
  const c = await setup();
  const { rows } = await c.query(`SELECT count(*)::int n, count(*) FILTER (WHERE rules_status='UNVERIFIED')::int u FROM games`);
  assert.deepEqual(rows[0], { n: 24, u: 24 }); await c.end();
});

test('single elimination, 6 entrants: 5 matches, byes resolved, whole bracket plays through to a completed tournament', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newTournament(c, 'single_elimination', 6);
  const plan = await generateFixtures(c, tid, ORGANISER);
  assert.equal(plan.length, 5);
  let ms = await matches(c, tid);
  assert.equal((await c.query('SELECT status FROM tournaments WHERE id=$1', [tid])).rows[0].status, 'running');
  const r1 = ms.filter((m) => m.round === 1);
  assert.equal(r1.length, 2);
  assert.ok(ms.filter((m) => m.round > 1).some((m) => m.home === null || m.away === null), 'later rounds have TBD slots');
  // Play in match order; each winner must appear in the next round automatically.
  for (const m of ms) {
    const cur = (await c.query('SELECT * FROM matches WHERE id=$1', [m.id])).rows[0];
    assert.ok(cur.home && cur.away, `match ${cur.match_no} has both participants when its turn comes`);
    await play(c, m.id, 2, 1); // home always wins
  }
  ms = await matches(c, tid);
  assert.ok(ms.every((m) => m.status === 'RESULT_VERIFIED'));
  assert.equal((await c.query('SELECT status FROM tournaments WHERE id=$1', [tid])).rows[0].status, 'completed');
  const prog = await c.query(`SELECT count(*)::int n FROM audit_events WHERE action='match.progression'`);
  assert.ok(prog.rows[0].n >= 3, 'progressions are audited');
  await c.end();
});

test('knockout: a drawn result cannot be verified; nobody advances on an unverified score', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newTournament(c, 'single_elimination', 4);
  await generateFixtures(c, tid, ORGANISER);
  const [m1] = await matches(c, tid);
  for (const s of ['CHECK_IN', 'READY', 'LIVE']) await setStatus(c, m1.id, s, OFFICIAL);
  await setStatus(c, m1.id, 'COMPLETED', OFFICIAL, '', ', score_home=1, score_away=1');
  const next = async () => (await c.query('SELECT home, away FROM matches WHERE id=$1', [m1.winner_to_match_id])).rows[0];
  assert.deepEqual(await next(), { home: null, away: null }, 'COMPLETED alone does not advance anyone');
  await rejects(setStatus(c, m1.id, 'RESULT_VERIFIED', VERIFIER), /cannot be verified as a draw/);
  assert.deepEqual(await next(), { home: null, away: null });
  await c.end();
});

test('correcting a verified result re-routes the winner while the next match is still SCHEDULED, and is refused once it has progressed', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newTournament(c, 'single_elimination', 4);
  await generateFixtures(c, tid, ORGANISER);
  const [m1, m2] = await matches(c, tid);
  await play(c, m1.id, 2, 0);
  const slot = m1.winner_to_slot as 'home' | 'away';
  const final = async () => (await c.query('SELECT * FROM matches WHERE id=$1', [m1.winner_to_match_id])).rows[0];
  assert.equal((await final())[slot], m1.home);
  // Appeal: review, revise to an away win, re-verify by a third person.
  await setStatus(c, m1.id, 'UNDER_REVIEW', REVIEWER, 'appeal');
  await as(c, REVIEWER, 'screenshot shows away win');
  await c.query('BEGIN');
  await c.query(`INSERT INTO match_revisions(match_id,prev_home,prev_away,next_home,next_away,reason,revised_by) VALUES ($1,2,0,0,1,'evidence',$2)`, [m1.id, REVIEWER]);
  await c.query('UPDATE matches SET score_home=0, score_away=1 WHERE id=$1', [m1.id]);
  await c.query('COMMIT');
  await setStatus(c, m1.id, 'RESULT_VERIFIED', ORGANISER, 'correction confirmed');
  assert.equal((await final())[slot], m1.away, 'winner slot updated to the corrected winner');
  // Now let the other semi finish and the final start; a second correction must be refused.
  await play(c, m2.id, 1, 0);
  const f = await final();
  for (const s of ['CHECK_IN', 'READY', 'LIVE']) await setStatus(c, f.id, s, OFFICIAL);
  await setStatus(c, m1.id, 'UNDER_REVIEW', REVIEWER, 'second appeal');
  await as(c, REVIEWER, 'swap back');
  await c.query('BEGIN');
  await c.query(`INSERT INTO match_revisions(match_id,prev_home,prev_away,next_home,next_away,reason,revised_by) VALUES ($1,0,1,3,0,'x',$2)`, [m1.id, REVIEWER]);
  await c.query('UPDATE matches SET score_home=3, score_away=0 WHERE id=$1', [m1.id]);
  await c.query('COMMIT');
  await rejects(setStatus(c, m1.id, 'RESULT_VERIFIED', ORGANISER, 'ok'), /already progressed/);
  await c.end();
});

test('round robin, 5 entrants: 10 matches, every pair once; verified results produce the expected table', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newTournament(c, 'round_robin', 5);
  const plan = await generateFixtures(c, tid, ORGANISER);
  assert.equal(plan.length, 10);
  const ms = await matches(c, tid);
  assert.equal(new Set(ms.map((m) => [m.home, m.away].sort().join('|'))).size, 10);
  assert.ok(ms.every((m) => m.winner_to_match_id === null));
  // Home side wins 1-0 in every match: points follow the number of home fixtures.
  for (const m of ms) await play(c, m.id, 1, 0);
  const ids = (await c.query(`SELECT id::text FROM tournament_participants WHERE tournament_id=$1 ORDER BY seed`, [tid])).rows.map((r) => r.id);
  const rows = computeStandings(ids, (await matches(c, tid)).map((m) => ({ home: m.home, away: m.away, homeScore: m.score_home, awayScore: m.score_away, status: 'verified' as const })));
  const homeCount = new Map<string, number>(); for (const m of ms) homeCount.set(m.home, (homeCount.get(m.home) ?? 0) + 1);
  for (const r of rows) assert.equal(r.points, 3 * (homeCount.get(r.id) ?? 0), 'points = 3 x home wins');
  assert.equal(rows.reduce((s, r) => s + r.played, 0), 20);
  assert.equal((await c.query('SELECT status FROM tournaments WHERE id=$1', [tid])).rows[0].status, 'completed');
  await c.end();
});

test('guards: registration window, capacity, seeds, lifecycle, generation preconditions', { skip: !RUN }, async () => {
  const c = await setup();
  // capacity
  const tid = await newTournament(c, 'round_robin', 3, { max: 3, close: false });
  await rejects(c.query(`INSERT INTO tournament_participants(tournament_id,display_name,seed) VALUES ($1,'Extra',4)`, [tid]), /full/);
  // duplicate seed
  const t2 = await newTournament(c, 'round_robin', 2, { close: false });
  await rejects(c.query(`INSERT INTO tournament_participants(tournament_id,display_name,seed) VALUES ($1,'Dup',1)`, [t2]), /tp_seed_uq|duplicate/);
  // generation before closing registration
  await rejects(generateFixtures(c, t2, ORGANISER), /registration is closed/);
  // closed registration refuses entrants
  await c.query(`UPDATE tournaments SET status='registration_closed' WHERE id=$1`, [t2]);
  await rejects(c.query(`INSERT INTO tournament_participants(tournament_id,display_name,seed) VALUES ($1,'Late',3)`, [t2]), /registration is not open/);
  // illegal lifecycle jump
  const t3 = await newTournament(c, 'round_robin', 3, { close: false });
  await rejects(c.query(`UPDATE tournaments SET status='running' WHERE id=$1`, [t3]), /illegal tournament transition/);
  // not enough participants to start
  const t4 = await newTournament(c, 'round_robin', 2, { min: 4, close: false });
  await c.query(`UPDATE tournaments SET status='registration_closed' WHERE id=$1`, [t4]);
  await rejects(generateFixtures(c, t4, ORGANISER), /cannot start/);
  assert.equal((await c.query('SELECT count(*)::int n FROM matches WHERE tournament_id=$1', [t4])).rows[0].n, 0, 'failed generation rolled back');
  // unseeded participants
  const t5 = await newTournament(c, 'single_elimination', 4, { seeds: false });
  await rejects(generateFixtures(c, t5, ORGANISER), /seeded/);
  // double generation
  const t6 = await newTournament(c, 'round_robin', 3);
  await generateFixtures(c, t6, ORGANISER);
  await rejects(generateFixtures(c, t6, ORGANISER), /registration is closed|already generated/);
  // format locked after publish; participants never deleted; tournaments never deleted
  await rejects(c.query(`UPDATE tournaments SET format='single_elimination' WHERE id=$1`, [t6]), /locked/);
  await rejects(c.query('DELETE FROM tournament_participants WHERE tournament_id=$1', [t6]), /never deleted/);
  await rejects(c.query('DELETE FROM tournaments WHERE id=$1', [t6]), /never deleted/);
  // seeds locked once running
  await rejects(c.query(`UPDATE tournament_participants SET seed=99 WHERE tournament_id=$1 AND seed=1`, [t6]), /locked once/);
  // later-round slots cannot be filled by hand; TBD matches cannot start
  const t7 = await newTournament(c, 'single_elimination', 4);
  await generateFixtures(c, t7, ORGANISER);
  const final = (await matches(c, t7)).find((m) => m.round === 2)!;
  await rejects(c.query('UPDATE matches SET home=$2 WHERE id=$1', [final.id, 'someone']), /immutable/);
  await as(c, OFFICIAL); await rejects(c.query(`UPDATE matches SET status='CHECK_IN' WHERE id=$1`, [final.id]), /both participants must be known/);
  await c.end();
});

test('planFixtures (pure): seeds must be exactly 1..N; unsupported formats refused', () => {
  assert.throws(() => planFixtures('single_elimination', [{ id: 'a', seed: 1 }, { id: 'b', seed: 3 }]), /seeds must be exactly/);
  assert.throws(() => planFixtures('swiss', [{ id: 'a', seed: 1 }, { id: 'b', seed: 2 }]), /not implemented/);
  const p = planFixtures('single_elimination', Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, seed: i + 1 })));
  assert.equal(p.length, 7);
  assert.equal(p.filter((m) => m.winnerToId === null).length, 1);
});
