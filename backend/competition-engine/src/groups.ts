// Group stage and group-to-knockout (blueprint §6.1: "Group stage", "Group + knockout"). Pure and deterministic.
import { roundRobin } from './formats.ts';
import type { Fixture } from './formats.ts';
import { singleElimination } from './formats.ts';
import type { Row } from './standings.ts';

export interface Group { name: string; members: string[]; fixtures: Fixture[] }

const groupName = (i: number) => (i < 26 ? String.fromCharCode(65 + i) : `G${i + 1}`);

/**
 * Snake-draft seeding into `groupCount` groups (1..G, then G..1, ...): strong seeds are spread evenly and group sizes differ by at most 1.
 * Each group plays a single round robin. Match numbers are unique across the whole stage and ordered round by round.
 */
export function groupStage(participantsBySeed: string[], groupCount: number): Group[] {
  const n = participantsBySeed.length;
  if (!Number.isInteger(groupCount) || groupCount < 1) throw new Error('groupCount must be a positive integer');
  if (new Set(participantsBySeed).size !== n) throw new Error('participant ids must be unique');
  if (n < 2 * groupCount) throw new Error('every group needs at least 2 participants');
  const members: string[][] = Array.from({ length: groupCount }, () => []);
  participantsBySeed.forEach((p, i) => {
    const row = Math.floor(i / groupCount), col = i % groupCount;
    members[row % 2 === 0 ? col : groupCount - 1 - col].push(p);
  });
  const groups: Group[] = members.map((m, i) => ({ name: groupName(i), members: m, fixtures: roundRobin(m) }));
  // Renumber globally: round 1 of every group first, then round 2, ... so a schedule can run groups in parallel.
  const all = groups.flatMap((g, gi) => g.fixtures.map((f) => ({ gi, f })));
  all.sort((a, b) => a.f.round - b.f.round || a.gi - b.gi || a.f.matchNo - b.f.matchNo);
  all.forEach((x, i) => { x.f.matchNo = i + 1; });
  return groups;
}

export interface Qualifier { group: string; place: number; id: string }
export interface Qualification {
  qualified: Qualifier[];
  /** Groups where teams level on every configured tie-breaker straddle the cut-line; a human/play-off decision is required. */
  undecided: { group: string; place: number }[];
}

/** Takes the top `perGroup` of each group table. Never resolves a cut-line tie arbitrarily. */
export function qualifiers(tables: Record<string, Row[]>, perGroup: number): Qualification {
  const qualified: Qualifier[] = [], undecided: Qualification['undecided'] = [];
  for (const group of Object.keys(tables).sort()) {
    const t = tables[group];
    const take = Math.min(perGroup, t.length);
    for (let i = 0; i < take; i++) qualified.push({ group, place: i + 1, id: t[i].id });
    if (take < t.length && t[take - 1].tieGroup === t[take].tieGroup) undecided.push({ group, place: take });
  }
  return { qualified, undecided };
}

export interface CrossSeeding { seeded: Qualifier[]; sameGroupFirstRound: [string, string][] }

/**
 * Orders qualifiers as knockout seeds: all group winners first, then runners-up, etc. Within each place the groups are rotated/reversed
 * (deterministically) until no first-round match pairs two teams from the same group. If no arrangement exists, the best attempt is
 * returned with its conflicts listed, never hidden.
 */
export function crossSeed(q: Qualifier[]): CrossSeeding {
  const places = [...new Set(q.map((x) => x.place))].sort((a, b) => a - b);
  const groups = [...new Set(q.map((x) => x.group))].sort();
  const byPlace = (p: number) => groups.map((g) => q.find((x) => x.group === g && x.place === p)).filter(Boolean) as Qualifier[];
  const arrangements = (list: Qualifier[]): Qualifier[][] => {
    const out: Qualifier[][] = [];
    for (let s = 0; s < list.length; s++) {
      const rot = [...list.slice(s), ...list.slice(0, s)];
      out.push(rot, [...rot].reverse());
    }
    return out;
  };
  const conflicts = (seeded: Qualifier[]): [string, string][] => {
    if (seeded.length < 2) return [];
    const fx = singleElimination(seeded.map((x) => x.id)).filter((f) => f.round === 1 && f.home && f.away);
    const grp = new Map(seeded.map((x) => [x.id, x.group]));
    return fx.filter((f) => grp.get(f.home!) === grp.get(f.away!)).map((f) => [f.home!, f.away!]);
  };
  // Winners keep group order (the top seeds); later places are searched for a conflict-free arrangement.
  let best: CrossSeeding | null = null;
  const search = (idx: number, prefix: Qualifier[]): CrossSeeding | null => {
    if (idx === places.length) {
      const c = conflicts(prefix);
      const cand = { seeded: prefix, sameGroupFirstRound: c };
      if (!best || c.length < best.sameGroupFirstRound.length) best = cand;
      return c.length === 0 ? cand : null;
    }
    const base = byPlace(places[idx]);
    for (const arr of idx === 0 ? [base] : arrangements(base)) {
      const r = search(idx + 1, [...prefix, ...arr]);
      if (r) return r;
    }
    return null;
  };
  return search(0, []) ?? best!;
}
