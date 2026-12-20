import test from 'node:test';
import assert from 'node:assert/strict';
import { can, validateAssignment, roleCodes, permissionCodes, roleMatrix } from '../../../packages/shared-types/src/index.ts';
import type { Actor } from '../../../packages/shared-types/src/index.ts';

const actor = (roles: Actor['roles'], status: Actor['status'] = 'active'): Actor => ({ userId: 'u1', status, roles });

test('deny by default', () => {
  assert.equal(can(actor([]), 'tournament.create', { organisationId: 'orgA' }), false);
  assert.equal(can(actor([{ role: 'spectator', scopeId: null }]), 'team.create'), false);
});

test('organisation isolation: organiser of orgA cannot manage orgB', () => {
  const a = actor([{ role: 'organiser', scopeId: 'orgA' }]);
  assert.equal(can(a, 'tournament.manage', { organisationId: 'orgA' }), true);
  assert.equal(can(a, 'tournament.manage', { organisationId: 'orgB' }), false);
  assert.equal(can(a, 'tournament.manage', {}), false);
});

test('team role applies only to its own team', () => {
  const a = actor([{ role: 'team_manager', scopeId: 't1' }]);
  assert.equal(can(a, 'team.manage', { teamId: 't1' }), true);
  assert.equal(can(a, 'team.manage', { teamId: 't2' }), false);
});

test('platform role applies everywhere', () => {
  const a = { ...actor([{ role: 'platform_admin', scopeId: null }]), mfa: true };   // administrators need two-factor for their powers to apply
  assert.equal(can(a, 'audit.read', { organisationId: 'anything' }), true);
});

test('suspended and deleted actors are denied even with roles', () => {
  for (const s of ['suspended', 'deleted'] as const)
    assert.equal(can({ ...actor([{ role: 'platform_admin', scopeId: null }], s), mfa: true }, 'audit.read'), false);
});

test('malformed org assignment without scopeId never grants access', () => {
  const a = actor([{ role: 'organiser', scopeId: null }]);
  assert.equal(can(a, 'tournament.create', { organisationId: null }), false);
});

test('official can score but cannot revise a result; revision needs supervisor/admin', () => {
  const o = actor([{ role: 'official', scopeId: 'orgA' }]);
  assert.equal(can(o, 'match.score', { organisationId: 'orgA' }), true);
  assert.equal(can(o, 'match.revise', { organisationId: 'orgA' }), false);
  const s = actor([{ role: 'tournament_supervisor', scopeId: 'orgA' }]);
  assert.equal(can(s, 'match.revise', { organisationId: 'orgA' }), true);
});

test('assignment validation', () => {
  assert.equal(validateAssignment({ role: 'player', scopeId: null }), null);
  assert.ok(validateAssignment({ role: 'player', scopeId: 'x' }));
  assert.ok(validateAssignment({ role: 'organiser', scopeId: null }));
  assert.equal(validateAssignment({ role: 'organiser', scopeId: 'orgA' }), null);
});

test('matrix integrity: every role permission is a defined permission', () => {
  for (const r of roleCodes) for (const p of roleMatrix[r].permissions) assert.ok(permissionCodes.includes(p as never), `${r}:${p}`);
});

test('platform administrators need two-factor: without it their powers are inert, with it they work; other roles are unaffected', () => {
  const admin = (mfa?: boolean): Actor => ({ userId: 'a', status: 'active', roles: [{ role: 'platform_admin', scopeId: null }], ...(mfa === undefined ? {} : { mfa }) });
  assert.equal(can(admin(), 'user.manage'), false); assert.equal(can(admin(false), 'user.manage'), false); assert.equal(can(admin(true), 'user.manage'), true);
  const org: Actor = { userId: 'o', status: 'active', roles: [{ role: 'organiser', scopeId: 'orgA' }] };
  assert.equal(can(org, 'tournament.manage', { organisationId: 'orgA' }), true, 'organisers do not need it (yet)');
});
