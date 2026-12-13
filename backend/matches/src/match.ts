// Match lifecycle state machine with verification, disputes and result revisions (blueprint §9.2, §21, §32 rule 4, §35.2).
// Pure and immutable: every command returns a NEW match; nothing is mutated or deleted. The transition table is PROPOSED
// and must be reviewed against each game's ruleset in Stage 2/4.
import { can } from '../../../packages/shared-types/src/index.ts';
import type { Actor, PermissionCode } from '../../../packages/shared-types/src/index.ts';

export type MatchStatus =
  | 'SCHEDULED' | 'CHECK_IN' | 'READY' | 'LIVE' | 'COMPLETED' | 'RESULT_VERIFIED'
  | 'POSTPONED' | 'DELAYED' | 'ABANDONED' | 'SUSPENDED' | 'WALKOVER' | 'FORFEITED'
  | 'DISPUTED' | 'CANCELLED' | 'UNDER_REVIEW';

export const TRANSITIONS: Record<MatchStatus, MatchStatus[]> = {
  SCHEDULED: ['CHECK_IN', 'POSTPONED', 'CANCELLED', 'WALKOVER', 'FORFEITED'],
  CHECK_IN: ['READY', 'POSTPONED', 'CANCELLED', 'WALKOVER', 'FORFEITED'],
  READY: ['LIVE', 'DELAYED', 'POSTPONED', 'CANCELLED', 'WALKOVER', 'FORFEITED'],
  DELAYED: ['READY', 'LIVE', 'POSTPONED', 'CANCELLED', 'WALKOVER', 'FORFEITED'],
  POSTPONED: ['SCHEDULED', 'CANCELLED'],
  LIVE: ['COMPLETED', 'SUSPENDED', 'ABANDONED', 'FORFEITED'],
  SUSPENDED: ['LIVE', 'ABANDONED', 'CANCELLED'],
  COMPLETED: ['RESULT_VERIFIED', 'DISPUTED', 'UNDER_REVIEW'],
  WALKOVER: ['RESULT_VERIFIED', 'DISPUTED'],
  FORFEITED: ['RESULT_VERIFIED', 'DISPUTED'],
  DISPUTED: ['UNDER_REVIEW'],
  ABANDONED: ['UNDER_REVIEW', 'SCHEDULED', 'CANCELLED'],
  UNDER_REVIEW: ['RESULT_VERIFIED', 'SCHEDULED', 'WALKOVER', 'FORFEITED'],
  RESULT_VERIFIED: ['UNDER_REVIEW'],   // only route to change anything: an appeal/correction review
  CANCELLED: [],
};

export interface Score { home: number; away: number }
export interface Revision { previous: Score | null; next: Score; reason: string; by: string; at: string }
export interface LogEntry { seq: number; at: string; by: string; from: MatchStatus | null; to: MatchStatus; reason?: string }

export interface Match {
  readonly id: string;
  readonly organisationId: string;
  readonly home: string;                 // participant ids
  readonly away: string;
  readonly status: MatchStatus;
  readonly score: Score | null;          // final/provisional score
  readonly awardedTo: 'home' | 'away' | null;  // walkover / forfeit beneficiary
  readonly resultSubmittedBy: string | null;
  readonly verifiedBy: string | null;
  readonly revisions: readonly Revision[];
  readonly log: readonly LogEntry[];
}

export class MatchError extends Error {}

export function createMatch(id: string, organisationId: string, home: string, away: string, by: string, at: Date): Match {
  if (home === away) throw new MatchError('a participant cannot play itself');
  return { id, organisationId, home, away, status: 'SCHEDULED', score: null, awardedTo: null, resultSubmittedBy: null, verifiedBy: null,
    revisions: [], log: [{ seq: 1, at: at.toISOString(), by, from: null, to: 'SCHEDULED' }] };
}

const validScore = (s: Score) => Number.isInteger(s.home) && Number.isInteger(s.away) && s.home >= 0 && s.away >= 0;
const NEEDS_REASON: MatchStatus[] = ['POSTPONED', 'CANCELLED', 'WALKOVER', 'FORFEITED', 'ABANDONED', 'SUSPENDED', 'DISPUTED', 'UNDER_REVIEW', 'DELAYED'];
const OPERATIONAL: MatchStatus[] = ['CANCELLED', 'CHECK_IN', 'READY', 'LIVE', 'DELAYED', 'POSTPONED', 'SUSPENDED', 'ABANDONED', 'COMPLETED', 'SCHEDULED'];

export interface Command {
  to: MatchStatus;
  actor: Actor;
  at: Date;
  reason?: string;
  score?: Score;                              // required for COMPLETED
  awardedTo?: 'home' | 'away';                // required for WALKOVER / FORFEITED
  actorIsParticipant?: boolean;               // for DISPUTED: caller asserts the actor took part in this match
}

function authorise(m: Match, c: Command): void {
  const res = { organisationId: m.organisationId };
  const anyOf = (...perms: PermissionCode[]) => {
    if (!perms.some((p) => can(c.actor, p, res))) throw new MatchError(`not permitted to move match to ${c.to}`);
  };
  const from = m.status;
  if (c.to === 'DISPUTED') {
    if (!can(c.actor, 'match.dispute.submit', {}) && !can(c.actor, 'match.dispute.submit', res)) throw new MatchError('not permitted to dispute');
    if (!c.actorIsParticipant) throw new MatchError('only a participant of this match may open a dispute');
    return;
  }
  if (c.to === 'RESULT_VERIFIED') {
    if (from === 'UNDER_REVIEW') return anyOf('match.dispute.resolve');
    return anyOf('match.verify');
  }
  if (c.to === 'UNDER_REVIEW') return anyOf('match.dispute.resolve', 'match.verify');
  if (from === 'UNDER_REVIEW') return anyOf('match.dispute.resolve');   // replay / walkover / penalty decisions
  if (OPERATIONAL.includes(c.to) || c.to === 'WALKOVER' || c.to === 'FORFEITED') return anyOf('match.score', 'tournament.manage');
  throw new MatchError(`unhandled target ${c.to}`);
}

export function transition(m: Match, c: Command): Match {
  if (!TRANSITIONS[m.status].includes(c.to)) throw new MatchError(`illegal transition ${m.status} -> ${c.to}`);
  if (c.actor.status !== 'active') throw new MatchError('inactive actor');
  authorise(m, c);
  if (NEEDS_REASON.includes(c.to) && !c.reason?.trim()) throw new MatchError(`a reason is required for ${c.to}`);
  if (m.status === 'UNDER_REVIEW' && !c.reason?.trim()) throw new MatchError('a recorded decision reason is required when leaving review');

  let score = m.score, awardedTo = m.awardedTo, submittedBy = m.resultSubmittedBy, verifiedBy = m.verifiedBy;
  let revisions = m.revisions;

  if (c.to === 'COMPLETED') {
    if (!c.score || !validScore(c.score)) throw new MatchError('COMPLETED requires a valid non-negative integer score');
    score = c.score; submittedBy = c.actor.userId;
  }
  if (c.to === 'WALKOVER' || c.to === 'FORFEITED') {
    if (!c.awardedTo) throw new MatchError(`${c.to} requires awardedTo`);
    awardedTo = c.awardedTo; submittedBy = c.actor.userId;
  }
  if (c.to === 'RESULT_VERIFIED') {
    // Four-eyes: whoever entered the result cannot verify it (blueprint §36.4 principle applied to results).
    if (submittedBy === c.actor.userId && m.status !== 'UNDER_REVIEW') throw new MatchError('the result submitter cannot verify their own result');
    if (m.status === 'UNDER_REVIEW' && m.revisions.length && m.revisions[m.revisions.length - 1].by === c.actor.userId)
      throw new MatchError('the person who corrected the result cannot also verify the correction');
    if (!score && !awardedTo) throw new MatchError('nothing to verify: no result recorded');
    verifiedBy = c.actor.userId;
  }
  if (c.to === 'SCHEDULED' && (m.status === 'UNDER_REVIEW' || m.status === 'ABANDONED' || m.status === 'POSTPONED')) {
    if (m.status !== 'POSTPONED') { score = null; awardedTo = null; submittedBy = null; verifiedBy = null; } // replay: fresh result slate; history stays in log/revisions
  }
  if (c.to === 'UNDER_REVIEW' && m.status === 'RESULT_VERIFIED') verifiedBy = null;   // verification must be redone after review

  const entry: LogEntry = { seq: m.log.length + 1, at: c.at.toISOString(), by: c.actor.userId, from: m.status, to: c.to, ...(c.reason ? { reason: c.reason } : {}) };
  return { ...m, status: c.to, score, awardedTo, resultSubmittedBy: submittedBy, verifiedBy, revisions, log: [...m.log, entry] };
}

/** Correct a score. Only during review, only with match.revise and a reason. The previous value is preserved as a Revision. */
export function reviseResult(m: Match, actor: Actor, next: Score, reason: string, at: Date): Match {
  if (m.status !== 'UNDER_REVIEW') throw new MatchError('results can only be revised while UNDER_REVIEW');
  if (actor.status !== 'active' || !can(actor, 'match.revise', { organisationId: m.organisationId })) throw new MatchError('not permitted to revise results');
  if (!reason.trim()) throw new MatchError('a reason is required');
  if (!validScore(next)) throw new MatchError('invalid score');
  const rev: Revision = { previous: m.score, next, reason, by: actor.userId, at: at.toISOString() };
  return { ...m, score: next, awardedTo: null, revisions: [...m.revisions, rev] };
}

export interface WalkoverRule { winnerGoals: number; loserGoals: number }
/** Bridge to the standings engine. Only RESULT_VERIFIED counts as verified; review/dispute states are reported as such. */
export function toStandingsResult(m: Match, walkover: WalkoverRule = { winnerGoals: 3, loserGoals: 0 }) {
  const status = m.status === 'RESULT_VERIFIED' ? 'verified' : (m.status === 'DISPUTED' || m.status === 'UNDER_REVIEW') ? 'disputed' : 'unverified';
  let hs = m.score?.home ?? 0, as = m.score?.away ?? 0;
  if (m.awardedTo) { hs = m.awardedTo === 'home' ? walkover.winnerGoals : walkover.loserGoals; as = m.awardedTo === 'home' ? walkover.loserGoals : walkover.winnerGoals; }
  return { home: m.home, away: m.away, homeScore: hs, awayScore: as, status } as const;
}
