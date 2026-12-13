import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, transition, reviseResult, toStandingsResult, TRANSITIONS, MatchError } from '../src/match.ts';
import type { Match, MatchStatus } from '../src/match.ts';
import type { Actor } from '../../../packages/shared-types/src/index.ts';
import { computeStandings } from '../../competition-engine/src/standings.ts';

const ORG = 'org1';
const act = (userId: string, role: Actor['roles'][number]['role'], scopeId: string | null = ORG): Actor => ({ userId, status: 'active', roles: [{ role, scopeId }] });
const official = act('off1', 'official');
const official2 = act('off2', 'official');
const supervisor = act('sup1', 'tournament_supervisor');
const supervisor2 = act('sup2', 'tournament_supervisor');
const player = act('p1', 'player', null);
const T = new Date('2026-12-12T10:00:00Z');
const fresh = () => createMatch('m1', ORG, 'A', 'B', 'org', T);
const go = (m: Match, to: MatchStatus, actor = official, extra: object = {}) => transition(m, { to, actor, at: T, ...extra });
const live = () => go(go(go(fresh(), 'CHECK_IN'), 'READY'), 'LIVE');
const completed = (s = { home: 2, away: 1 }) => go(live(), 'COMPLETED', official, { score: s });

test('happy path: SCHEDULED -> CHECK_IN -> READY -> LIVE -> COMPLETED -> RESULT_VERIFIED', () => {
  const v = go(completed(), 'RESULT_VERIFIED', official2);
  assert.equal(v.status, 'RESULT_VERIFIED');
  assert.deepEqual(v.log.map((l) => l.to), ['SCHEDULED', 'CHECK_IN', 'READY', 'LIVE', 'COMPLETED', 'RESULT_VERIFIED']);
  assert.equal(v.verifiedBy, 'off2');
});

test('every pair of states not in the table is rejected', () => {
  const states = Object.keys(TRANSITIONS) as MatchStatus[];
  for (const from of states) for (const to of states) {
    if (TRANSITIONS[from].includes(to)) continue;
    const m = { ...fresh(), status: from };
    assert.throws(() => go(m, to, supervisor, { reason: 'x', score: { home: 0, away: 0 }, awardedTo: 'home' }), MatchError, `${from}->${to}`);
  }
});

test('cannot go back from COMPLETED to LIVE; CANCELLED is terminal', () => {
  assert.throws(() => go(completed(), 'LIVE'), /illegal transition/);
  const c = go(fresh(), 'CANCELLED', supervisor, { reason: 'venue closed' });
  for (const to of Object.keys(TRANSITIONS) as MatchStatus[]) assert.throws(() => go(c, to, supervisor, { reason: 'x' }));
});

test('four-eyes: the submitter cannot verify their own result', () => {
  assert.throws(() => go(completed(), 'RESULT_VERIFIED', official), /cannot verify their own/);
});

test('permissions: a player cannot score or verify; organisation isolation holds', () => {
  assert.throws(() => go(fresh(), 'CHECK_IN', player), /not permitted/);
  assert.throws(() => go(completed(), 'RESULT_VERIFIED', act('x', 'official', 'otherOrg')), /not permitted/);
});

test('COMPLETED needs a valid integer non-negative score', () => {
  for (const s of [undefined, { home: -1, away: 0 }, { home: 1.5, away: 0 }, { home: NaN, away: 0 }])
    assert.throws(() => go(live(), 'COMPLETED', official, { score: s }));
});

test('reasons are mandatory for postpone/cancel/walkover/dispute', () => {
  assert.throws(() => go(fresh(), 'POSTPONED', official), /reason/);
  assert.throws(() => go(fresh(), 'WALKOVER', official, { awardedTo: 'home' }), /reason/);
  assert.throws(() => go(completed(), 'UNDER_REVIEW', supervisor), /reason/);
});

test('dispute: only a participant may open it; flows to review; verified result is never silently changed', () => {
  const c = completed();
  assert.throws(() => go(c, 'DISPUTED', player, { reason: 'wrong score' }), /participant/);
  const d = go(c, 'DISPUTED', player, { reason: 'wrong score', actorIsParticipant: true });
  const r = go(d, 'UNDER_REVIEW', supervisor, { reason: 'reviewing evidence' });
  assert.throws(() => reviseResult(r, official, { home: 1, away: 1 }, 'x', T), /not permitted/);
});

test('revision preserves the previous value; corrector cannot verify own correction; re-verification required', () => {
  const v = go(completed({ home: 2, away: 1 }), 'RESULT_VERIFIED', official2);
  const r = go(v, 'UNDER_REVIEW', supervisor, { reason: 'appeal' });
  assert.equal(r.verifiedBy, null);
  const rev = reviseResult(r, supervisor, { home: 1, away: 1 }, 'screenshot shows 1-1', T);
  assert.deepEqual(rev.revisions[0].previous, { home: 2, away: 1 });
  assert.deepEqual(rev.score, { home: 1, away: 1 });
  assert.throws(() => go(rev, 'RESULT_VERIFIED', supervisor, { reason: 'ok' }), /corrected/);
  const ok = go(rev, 'RESULT_VERIFIED', supervisor2, { reason: 'confirmed correction' });
  assert.equal(ok.status, 'RESULT_VERIFIED');
  assert.equal(ok.revisions.length, 1);
});

test('revision outside review, without reason, or with bad score is refused', () => {
  assert.throws(() => reviseResult(completed(), supervisor, { home: 0, away: 0 }, 'x', T), /UNDER_REVIEW/);
  const r = go(completed(), 'UNDER_REVIEW', supervisor, { reason: 'check' });
  assert.throws(() => reviseResult(r, supervisor, { home: 0, away: 0 }, ' ', T), /reason/);
  assert.throws(() => reviseResult(r, supervisor, { home: -2, away: 0 }, 'x', T), /invalid/);
});

test('walkover requires beneficiary and verification; counts via configurable walkover score', () => {
  assert.throws(() => go(fresh(), 'WALKOVER', official, { reason: 'no show' }), /awardedTo/);
  const w = go(fresh(), 'WALKOVER', official, { reason: 'B no-show', awardedTo: 'home' });
  assert.equal(toStandingsResult(w).status, 'unverified');
  const wv = go(w, 'RESULT_VERIFIED', official2);
  assert.deepEqual([toStandingsResult(wv).homeScore, toStandingsResult(wv).awayScore, toStandingsResult(wv).status], [3, 0, 'verified']);
  assert.equal(toStandingsResult(wv, { winnerGoals: 5, loserGoals: 0 }).homeScore, 5);
});

test('replay after review clears the result slate but keeps the full log', () => {
  const r = go(completed(), 'UNDER_REVIEW', supervisor, { reason: 'abandoned by crowd trouble' });
  const s = go(r, 'SCHEDULED', supervisor, { reason: 'replay ordered' });
  assert.equal(s.score, null);
  assert.ok(s.log.length > r.log.length);
});

test('commands do not mutate their input (immutability)', () => {
  const m = fresh(); const before = JSON.stringify(m);
  go(m, 'CHECK_IN');
  assert.equal(JSON.stringify(m), before);
});

test('integration: only RESULT_VERIFIED matches move the league table; disputed ones do not', () => {
  const verified = go(completed({ home: 2, away: 0 }), 'RESULT_VERIFIED', official2);
  const disputed = go(go(completed({ home: 0, away: 5 }), 'DISPUTED', player, { reason: 'x', actorIsParticipant: true }), 'UNDER_REVIEW', supervisor, { reason: 'y' });
  const rows = computeStandings(['A', 'B'], [toStandingsResult(verified), toStandingsResult(disputed)]);
  assert.deepEqual(rows.map((r) => [r.id, r.points, r.played]), [['A', 3, 1], ['B', 0, 1]]);
});

test('inactive actors cannot transition', () => {
  assert.throws(() => go(fresh(), 'CHECK_IN', { ...official, status: 'suspended' }), /inactive|not permitted/);
});
