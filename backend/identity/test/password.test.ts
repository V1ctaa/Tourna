import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, hashPasswordAsync, verifyPasswordAsync } from '../src/password.ts';

test('hash verifies correct password and rejects wrong one', () => {
  const h = hashPassword('correct horse battery');
  assert.equal(verifyPassword('correct horse battery', h), true);
  assert.equal(verifyPassword('correct horse batterz', h), false);
});
test('salts differ per hash', () => {
  assert.notEqual(hashPassword('same-password-123'), hashPassword('same-password-123'));
});
test('short passwords rejected; malformed stored hash fails closed', () => {
  assert.throws(() => hashPassword('short'));
  assert.equal(verifyPassword('anything-long-enough', 'garbage'), false);
});

test('async variants agree with the sync ones in both directions', async () => {
  const a = await hashPasswordAsync('another long passphrase');
  assert.equal(verifyPassword('another long passphrase', a), true);
  assert.equal(await verifyPasswordAsync('another long passphrase', a), true);
  assert.equal(await verifyPasswordAsync('wrong long passphrase!', a), false);
  const b = hashPassword('sync made hash 12345');
  assert.equal(await verifyPasswordAsync('sync made hash 12345', b), true);
  await assert.rejects(hashPasswordAsync('short'));
  assert.equal(await verifyPasswordAsync('anything-long-enough', 'garbage'), false);
});
