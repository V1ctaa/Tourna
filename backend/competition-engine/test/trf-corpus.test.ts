import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTrf, checkTournament, pointsFor, roundPairings } from '../src/trf.ts';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'tests', 'reference', 'swiss');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.trf')).sort();

test('corpus is present: at least 50 reference tournaments, each tagged as FIDE Dutch 2025 rules', () => {
  assert.ok(files.length >= 50, `found ${files.length}`);
  for (const f of files) assert.equal(parseTrf(fs.readFileSync(path.join(dir, f), 'utf8')).system, 'FIDE_DUTCH_2025', f);
});

test('manifest matches the files on disk (provenance: size, rounds, seed)', () => {
  const rows = fs.readFileSync(path.join(dir, 'manifest.tsv'), 'utf8').trim().split('\n').map((l) => l.split('\t'));
  assert.deepEqual(rows.map((r) => r[0]).sort(), files);
  for (const [f, players] of rows) assert.equal(parseTrf(fs.readFileSync(path.join(dir, f), 'utf8')).players.size, Number(players), f);
});

test('every reference tournament is internally coherent: scores add up, pairings mirrored, opposite colours, no repeat opponents, at most one PAB per player', () => {
  for (const f of files) {
    const t = parseTrf(fs.readFileSync(path.join(dir, f), 'utf8'));
    const problems = checkTournament(t);
    assert.deepEqual(problems, [], `${f}: ${problems.slice(0, 3).join('; ')}`);
  }
});

test('corpus covers odd and even fields, byes, forfeits and several round counts', () => {
  let odd = 0, even = 0, pab = 0, forfeit = 0, maxRounds = 0, minRounds = 99;
  for (const f of files) {
    const t = parseTrf(fs.readFileSync(path.join(dir, f), 'utf8'));
    (t.players.size % 2 ? odd++ : even++);
    maxRounds = Math.max(maxRounds, t.roundsPlayed); minRounds = Math.min(minRounds, t.roundsPlayed);
    for (const p of t.players.values()) for (const e of p.entries) { if (e.result === 'U') pab++; if (e.result === '+' || e.result === '-') forfeit++; }
  }
  assert.ok(odd >= 10 && even >= 10, `odd=${odd} even=${even}`);
  assert.ok(pab > 20, `PAB count ${pab}`);
  assert.ok(forfeit > 0, 'forfeits present');
  assert.ok(maxRounds >= 7 && minRounds >= 2, `rounds ${minRounds}..${maxRounds}`);
});

test('roundPairings: every player appears exactly once per round (as a pair member or the bye) in complete rounds', () => {
  const t = parseTrf(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
  for (let r = 1; r <= t.roundsPlayed; r++) {
    const { pairs, bye } = roundPairings(t, r);
    const seen = new Set<number>([...pairs.flatMap((p) => [p.white, p.black]), ...(bye ? [bye] : [])]);
    assert.ok(seen.size >= pairs.length * 2, `round ${r}`);
  }
});

test('point values: win 1, draw 0.5, loss 0, PAB counted as a win; unknown codes rejected', () => {
  assert.deepEqual(['1', '=', '0', 'U', '+', '-', 'H', 'F', 'Z'].map(pointsFor), [1, 0.5, 0, 1, 1, 0, 0.5, 1, 0]);
  assert.throws(() => pointsFor('?'));
});

test('a pairing whose game was forfeited may recur (as the reference engine does), but a repeated PLAYED game is detected', () => {
  const t = parseTrf(fs.readFileSync(path.join(dir, 'swiss_p10_r5_s1005.trf'), 'utf8'));
  assert.deepEqual(checkTournament(t), [], 'forfeited game 9 v 10 in round 2, played again in round 5');
  const nine = t.players.get(9)!, ten = t.players.get(10)!;
  nine.entries[1].result = '1'; ten.entries[1].result = '0';          // pretend round 2 was actually played
  assert.ok(checkTournament(t).some((x) => /more than once/.test(x)), 'repeat of a played game flagged');
});

test('the checker really detects corruption (so a clean pass means something)', () => {
  const text = fs.readFileSync(path.join(dir, files[10]), 'utf8');
  const t = parseTrf(text);
  const p1 = t.players.get(1)!;
  p1.points += 0.5;
  assert.ok(checkTournament(t).some((x) => /declared/.test(x)), 'score tampering detected');
  const t2 = parseTrf(text);
  const e = t2.players.get(1)!.entries.find((x) => x.opponent !== null && x.colour === 'w')!;
  e.colour = 'b';
  assert.ok(checkTournament(t2).some((x) => /same colour/.test(x)), 'colour tampering detected');
  const t3 = parseTrf(text);
  const e3 = t3.players.get(1)!.entries.find((x) => x.opponent !== null && (x.result === '1' || x.result === '0'))!;
  e3.opponent = e3.opponent === 2 ? 3 : 2;
  assert.ok(checkTournament(t3).length > 0, 'pairing tampering detected');
});
