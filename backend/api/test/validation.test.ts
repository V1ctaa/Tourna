import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRegister, parseLogin, parsePatchMe, parseGrantRole, parseCreateOrg, parseAddMember, parseVerifyEmail, parsePage, validDob, isMinor, ApiError } from '../src/validation.ts';
import { RateLimiter } from '../src/ratelimit.ts';

const good = { email: ' Ann@Example.COM ', password: 'a-long-password', username: 'ann_1', displayName: ' Ann ' };
const fields = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as ApiError).fields; } return undefined; };

test('register: normalises email/name/country; accepts optional fields', () => {
  assert.deepEqual(parseRegister({ ...good, countryCode: 'ug', dateOfBirth: '2000-02-29' }),
    { email: 'ann@example.com', password: 'a-long-password', username: 'ann_1', displayName: 'Ann', countryCode: 'UG', dateOfBirth: '2000-02-29' });
});
test('register: reports every problem at once, rejects unknown fields (no mass assignment)', () => {
  const f = fields(() => parseRegister({ email: 'nope', password: 'short', username: 'x', displayName: '   ', role: 'platform_admin', status: 'active' }))!;
  for (const k of ['email', 'password', 'username', 'displayName', 'role', 'status']) assert.ok(f[k], k);
});
test('register: body must be an object; wrong types rejected', () => {
  for (const b of [null, [], 'x', 5]) assert.ok(fields(() => parseRegister(b))!._body);
  assert.ok(fields(() => parseRegister({ ...good, email: 5 }))!.email);
});
test('dates: real, past, 1900+; leap days; minors computed by birthday', () => {
  assert.equal(validDob('2000-02-29'), true); assert.equal(validDob('2001-02-29'), false); assert.equal(validDob('2099-01-01'), false);
  assert.equal(validDob('1899-12-31'), false); assert.equal(validDob('2000-13-01'), false); assert.equal(validDob('01/02/2000'), false);
  const today = new Date('2026-12-13T12:00:00Z');
  assert.equal(isMinor('2008-12-13', today), false, '18th birthday today = adult');
  assert.equal(isMinor('2008-12-14', today), true, 'turns 18 tomorrow = still minor');
  assert.equal(isMinor(undefined, today), false);
});
test('login/patch/grant parsers', () => {
  assert.deepEqual(parseLogin({ email: ' A@B.CO ', password: 'x' }), { email: 'a@b.co', password: 'x', device: undefined });
  assert.ok(fields(() => parseLogin({ email: 'a@b.co' }))!.password);
  assert.deepEqual(parsePatchMe({ visibility: 'public', countryCode: 'ke' }), { visibility: 'public', countryCode: 'KE' });
  assert.ok(fields(() => parsePatchMe({}))!._body);
  assert.ok(fields(() => parsePatchMe({ visibility: 'everyone' }))!.visibility);
  assert.ok(fields(() => parsePatchMe({ status: 'active' }))!.status);
  assert.deepEqual(parseGrantRole({ role: 'organiser', scopeId: '11111111-1111-1111-1111-111111111111' }), { role: 'organiser', scopeId: '11111111-1111-1111-1111-111111111111' });
  assert.deepEqual(parseGrantRole({ role: 'player' }), { role: 'player', scopeId: null });
  assert.ok(fields(() => parseGrantRole({ role: 'god' }))!.role);
  assert.ok(fields(() => parseGrantRole({ role: 'organiser', scopeId: 'x' }))!.scopeId);
});
test('rate limiter: blocks at the limit, reports retry time, expires, resets, sweeps', () => {
  let t = 0; const rl = new RateLimiter(3, 1000, () => t);
  for (let i = 0; i < 3; i++) { assert.equal(rl.check('k').allowed, true); rl.hit('k'); t += 100; }
  const blocked = rl.check('k'); assert.equal(blocked.allowed, false); assert.equal(blocked.retryAfterSec, 1);
  assert.equal(rl.check('other').allowed, true, 'keys are independent');
  t += 800; assert.equal(rl.check('k').allowed, true, 'oldest hit expired');
  rl.hit('k'); rl.hit('k'); rl.reset('k'); assert.equal(rl.check('k').allowed, true);
  rl.hit('a'); t += 5000; rl.sweep(); assert.equal(rl.size, 0);
});

test('organisation, member and token parsers; pagination bounds', () => {
  assert.deepEqual(parseCreateOrg({ name: '  Kampala   Chess  Club ', kind: 'club', countryCode: 'ug' }), { name: 'Kampala Chess Club', kind: 'club', countryCode: 'UG' });
  for (const bad of [{ name: 'x', kind: 'club' }, { name: 'Ok name', kind: 'nope' }, { name: 'Ok name', kind: 'club', owner: 'me' }, { kind: 'club' }, { name: '   ', kind: 'club' }])
    assert.ok(fields(() => parseCreateOrg(bad)), JSON.stringify(bad));
  assert.deepEqual(parseAddMember({ userId: '11111111-1111-1111-1111-111111111111' }), { userId: '11111111-1111-1111-1111-111111111111' });
  assert.deepEqual(parseAddMember({ username: 'ann_1' }), { username: 'ann_1' });
  assert.ok(fields(() => parseAddMember({ userId: 'x' }))!.userId);
  assert.ok(fields(() => parseAddMember({ username: 'no spaces' }))!.username);
  assert.ok(fields(() => parseAddMember({}))!.userId, 'one of the two is required');
  assert.ok(fields(() => parseAddMember({ userId: '11111111-1111-1111-1111-111111111111', username: 'ann_1' }))!.userId, 'not both');
  assert.deepEqual(parseVerifyEmail({ token: 'A'.repeat(43) }), { token: 'A'.repeat(43) });
  for (const t of ['short', 'has spaces in it but is long enough!!', 5, undefined]) assert.ok(fields(() => parseVerifyEmail({ token: t })), String(t));
  assert.deepEqual(parsePage(undefined, undefined), { limit: 20, cursor: null });
  assert.deepEqual(parsePage('100', '11111111-1111-1111-1111-111111111111'), { limit: 100, cursor: '11111111-1111-1111-1111-111111111111' });
  for (const l of ['0', '101', '1.5', 'abc', '-1']) assert.ok(fields(() => parsePage(l, undefined))!.limit, l);
  assert.ok(fields(() => parsePage(undefined, 'nope'))!.cursor);
});
