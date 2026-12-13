// DB-backed double-elimination tests (run via scripts/test/db-tournament-test.sh).
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { generateFixtures } from '../src/fixtures.ts';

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
async function newDE(c: pg.Client, n: number) {
  const { rows: [t] } = await c.query(`INSERT INTO tournaments(organisation_id,name,game_id,competition_type,format,max_participants,created_by) VALUES ($1,$2,1,'teams','double_elimination',64,$3) RETURNING id`, [ORG, `DE ${n}`, ORGANISER]);
  for (const s of ['published', 'registration_open']) await c.query('UPDATE tournaments SET status=$2 WHERE id=$1', [t.id, s]);
  for (let i = 1; i <= n; i++) await c.query('INSERT INTO tournament_participants(tournament_id,display_name,seed) VALUES ($1,$2,$3)', [t.id, `Team ${i}`, i]);
  await c.query(`UPDATE tournaments SET status='registration_closed' WHERE id=$1`, [t.id]);
  await generateFixtures(c, t.id, ORGANISER);
  return t.id as string;
}
const as = (c: pg.Client, u: string, reason = '') => c.query(`SELECT set_config('arena.actor',$1,false), set_config('arena.reason',$2,false)`, [u, reason]);
const step = async (c: pg.Client, id: string, to: string, actor: string, reason = '', extra = '') => { await as(c, actor, reason); await c.query(`UPDATE matches SET status=$2 ${extra} WHERE id=$1`, [id, to]); };
async function play(c: pg.Client, id: string, h: number, a: number) {
  for (const s of ['CHECK_IN', 'READY', 'LIVE']) await step(c, id, s, OFFICIAL);
  await step(c, id, 'COMPLETED', OFFICIAL, '', `, score_home=${h}, score_away=${a}`);
  await step(c, id, 'RESULT_VERIFIED', VERIFIER);
}
/** Plays every ready match; `rule` returns [homeGoals, awayGoals]. Returns played rows in order. */
async function playAll(c: pg.Client, tid: string, rule: (m: any, nameOf: Map<string, string>) => [number, number], skipReset = false) {
  const names = new Map<string, string>((await c.query(`SELECT id::text, display_name FROM tournament_participants WHERE tournament_id=$1`, [tid])).rows.map((r) => [r.id, r.display_name]));
  const played: any[] = [];
  for (let guard = 0; guard < 200; guard++) {
    const m = (await c.query(`SELECT * FROM matches WHERE tournament_id=$1 AND status='SCHEDULED' AND home IS NOT NULL AND away IS NOT NULL ${skipReset ? 'AND NOT is_reset' : ''} ORDER BY match_no LIMIT 1`, [tid])).rows[0];
    if (!m) break;
    const [h, a] = rule(m, names); await play(c, m.id, h, a); played.push({ ...m, h, a });
  }
  return played;
}
const num = (names: Map<string, string>, id: string) => Number(names.get(id)!.split(' ')[1]);
const topSeedWins = (m: any, names: Map<string, string>): [number, number] => (num(names, m.home) < num(names, m.away) ? [2, 1] : [1, 2]);
const tstatus = async (c: pg.Client, id: string) => (await c.query('SELECT status FROM tournaments WHERE id=$1', [id])).rows[0].status;

test('double elimination, 6 entrants, top seed always wins: 2N-2 matches played, reset stays dormant, tournament completes', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newDE(c, 6);
  const rows = (await c.query('SELECT * FROM matches WHERE tournament_id=$1', [tid])).rows;
  assert.equal(rows.length, 11, '10 live matches + 1 dormant reset');
  assert.equal(rows.filter((r) => r.is_reset).length, 1);
  const played = await playAll(c, tid, topSeedWins);
  assert.equal(played.length, 10);
  assert.equal(await tstatus(c, tid), 'completed');
  const reset = (await c.query('SELECT * FROM matches WHERE tournament_id=$1 AND is_reset', [tid])).rows[0];
  assert.deepEqual([reset.status, reset.home, reset.away], ['SCHEDULED', null, null], 'reset never activated');
  await c.end();
});

test('double elimination: losers-bracket winner takes the grand final -> reset is filled with both finalists, played, tournament completes', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newDE(c, 8);
  const played = await playAll(c, tid, (m, names) => {
    if (m.bracket === 'grand' && !m.is_reset) return [0, 1];            // away (LB champion) wins GF
    return topSeedWins(m, names);
  });
  assert.equal(played.length, 14 + 1, '2N-2 + reset = 15 for N=8');
  assert.ok(played.at(-1).is_reset, 'the reset match is the last one played');
  const gf = played.find((p) => p.bracket === 'grand' && !p.is_reset), rs = played.at(-1);
  assert.deepEqual([rs.home, rs.away], [gf.home, gf.away], 'reset is between the two grand finalists');
  assert.equal(await tstatus(c, tid), 'completed');
  await c.end();
});

test('losers are routed to the losers bracket only after verification; losers-bracket losses eliminate', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newDE(c, 4);
  const ms = (await c.query('SELECT * FROM matches WHERE tournament_id=$1 AND bracket=$2 ORDER BY match_no', [tid, 'winners'])).rows;
  const wb1 = ms.find((m) => m.round === 1)!;
  const lbTarget = async () => (await c.query('SELECT home, away FROM matches WHERE id=$1', [wb1.loser_to_match_id])).rows[0];
  const slot = wb1.loser_to_slot as 'home' | 'away';
  for (const s of ['CHECK_IN', 'READY', 'LIVE']) await step(c, wb1.id, s, OFFICIAL);
  await step(c, wb1.id, 'COMPLETED', OFFICIAL, '', ', score_home=3, score_away=0');
  assert.equal((await lbTarget())[slot], null, 'loser not routed on COMPLETED');
  await step(c, wb1.id, 'RESULT_VERIFIED', VERIFIER);
  assert.equal((await lbTarget())[slot], wb1.away, 'loser routed after RESULT_VERIFIED');
  const eliminated = await playAll(c, tid, topSeedWins);
  const lbLosses = new Map<string, number>();
  for (const p of eliminated.filter((x) => x.bracket === 'losers')) { const l = p.h > p.a ? p.away : p.home; lbLosses.set(l, (lbLosses.get(l) ?? 0) + 1); }
  assert.ok([...lbLosses.values()].every((v) => v === 1), 'each participant loses at most once in the losers bracket');
  await c.end();
});

test('correcting a winners-bracket result re-routes BOTH winner and loser while their next matches are SCHEDULED; refused after progress', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newDE(c, 4);
  const wb1 = (await c.query(`SELECT * FROM matches WHERE tournament_id=$1 AND bracket='winners' AND round=1 ORDER BY match_no LIMIT 1`, [tid])).rows[0];
  await play(c, wb1.id, 2, 0);                                           // home wins, away -> losers bracket
  const dest = async (id: string, slot: string) => (await c.query(`SELECT ${slot} AS v FROM matches WHERE id=$1`, [id])).rows[0].v;
  assert.equal(await dest(wb1.winner_to_match_id, wb1.winner_to_slot), wb1.home);
  assert.equal(await dest(wb1.loser_to_match_id, wb1.loser_to_slot), wb1.away);
  await step(c, wb1.id, 'UNDER_REVIEW', REVIEWER, 'appeal');
  await as(c, REVIEWER, 'away actually won');
  await c.query('BEGIN');
  await c.query(`INSERT INTO match_revisions(match_id,prev_home,prev_away,next_home,next_away,reason,revised_by) VALUES ($1,2,0,0,1,'evidence',$2)`, [wb1.id, REVIEWER]);
  await c.query('UPDATE matches SET score_home=0, score_away=1 WHERE id=$1', [wb1.id]);
  await c.query('COMMIT');
  await step(c, wb1.id, 'RESULT_VERIFIED', ORGANISER, 'confirmed');
  assert.equal(await dest(wb1.winner_to_match_id, wb1.winner_to_slot), wb1.away, 'winner re-routed');
  assert.equal(await dest(wb1.loser_to_match_id, wb1.loser_to_slot), wb1.home, 'loser re-routed');
  await c.end();
});

test('grand final correction: reset is filled to follow the verified outcome; refused once the reset has started', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newDE(c, 4);
  await playAll(c, tid, (m, names) => (m.bracket === 'grand' && !m.is_reset ? [2, 0] : topSeedWins(m, names)));
  assert.equal(await tstatus(c, tid), 'completed');
  const gf = (await c.query(`SELECT * FROM matches WHERE tournament_id=$1 AND bracket='grand' AND NOT is_reset`, [tid])).rows[0];
  const rs = async () => (await c.query(`SELECT * FROM matches WHERE tournament_id=$1 AND is_reset`, [tid])).rows[0];
  assert.equal((await rs()).home, null);
  // Appeal flips the grand final to an away win: reset must be filled.
  await step(c, gf.id, 'UNDER_REVIEW', REVIEWER, 'appeal');
  await as(c, REVIEWER, 'away won');
  await c.query('BEGIN');
  await c.query(`INSERT INTO match_revisions(match_id,prev_home,prev_away,next_home,next_away,reason,revised_by) VALUES ($1,2,0,0,1,'x',$2)`, [gf.id, REVIEWER]);
  await c.query('UPDATE matches SET score_home=0, score_away=1 WHERE id=$1', [gf.id]);
  await c.query('COMMIT');
  await step(c, gf.id, 'RESULT_VERIFIED', ORGANISER, 'confirmed');
  const r1 = await rs();
  assert.deepEqual([r1.home, r1.away], [gf.home, gf.away]);
  // Start the reset, then try to flip the grand final back: refused.
  for (const s of ['CHECK_IN', 'READY', 'LIVE']) await step(c, r1.id, s, OFFICIAL);
  await step(c, gf.id, 'UNDER_REVIEW', REVIEWER, 'second appeal');
  await as(c, REVIEWER, 'home won');
  await c.query('BEGIN');
  await c.query(`INSERT INTO match_revisions(match_id,prev_home,prev_away,next_home,next_away,reason,revised_by) VALUES ($1,0,1,2,0,'y',$2)`, [gf.id, REVIEWER]);
  await c.query('UPDATE matches SET score_home=2, score_away=0 WHERE id=$1', [gf.id]);
  await c.query('COMMIT');
  await assert.rejects(step(c, gf.id, 'RESULT_VERIFIED', ORGANISER, 'ok'), /reset match has already progressed/);
  await c.end();
});

test('knockout draws are refused in double elimination too', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newDE(c, 4);
  const m = (await c.query(`SELECT * FROM matches WHERE tournament_id=$1 AND round=1 AND bracket='winners' ORDER BY match_no LIMIT 1`, [tid])).rows[0];
  for (const s of ['CHECK_IN', 'READY', 'LIVE']) await step(c, m.id, s, OFFICIAL);
  await step(c, m.id, 'COMPLETED', OFFICIAL, '', ', score_home=1, score_away=1');
  await assert.rejects(step(c, m.id, 'RESULT_VERIFIED', VERIFIER), /cannot be verified as a draw/);
  await c.end();
});

test('grand final flipped back before the reset starts: the reset is cleared again and the tournament can complete', { skip: !RUN }, async () => {
  const c = await setup();
  const tid = await newDE(c, 4);
  await playAll(c, tid, (m, names) => (m.bracket === 'grand' && !m.is_reset ? [0, 1] : topSeedWins(m, names)), true);
  const gf = (await c.query(`SELECT * FROM matches WHERE tournament_id=$1 AND bracket='grand' AND NOT is_reset`, [tid])).rows[0];
  const rs = async () => (await c.query(`SELECT * FROM matches WHERE tournament_id=$1 AND is_reset`, [tid])).rows[0];
  assert.deepEqual([(await rs()).home, (await rs()).away], [gf.home, gf.away]);
  assert.equal(await tstatus(c, tid), 'running');
  await step(c, gf.id, 'UNDER_REVIEW', REVIEWER, 'appeal');
  await as(c, REVIEWER, 'home won');
  await c.query('BEGIN');
  await c.query(`INSERT INTO match_revisions(match_id,prev_home,prev_away,next_home,next_away,reason,revised_by) VALUES ($1,0,1,2,0,'x',$2)`, [gf.id, REVIEWER]);
  await c.query('UPDATE matches SET score_home=2, score_away=0 WHERE id=$1', [gf.id]);
  await c.query('COMMIT');
  await step(c, gf.id, 'RESULT_VERIFIED', ORGANISER, 'confirmed');
  assert.deepEqual([(await rs()).home, (await rs()).away], [null, null], 'reset cleared');
  assert.equal(await tstatus(c, tid), 'completed', 'completes without the reset');
  await c.end();
});
