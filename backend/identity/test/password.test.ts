import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword } from '../src/password.ts';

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
  // Stored parameters scryptSync rejects (N not a power of two) must return false, not throw.
  assert.equal(verifyPassword('anything-long-enough', 'scrypt$3$8$1$c2FsdA==$a2V5'), false);
  assert.equal(verifyPassword('anything-long-enough', 'scrypt$131072$8$1$c2FsdA==$'), false);
});
