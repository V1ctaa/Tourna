import test from 'node:test';
import assert from 'node:assert/strict';
import { base32Decode, base32Encode, generateRecoveryCodes, generateSecret, hotp, normaliseRecoveryCode, otpauthUrl, totp, verifyTotp } from '../src/totp.ts';
import { decryptSecret, decryptWithKeyring, encryptSecret, encryptWithKeyring, keyIdOf, parseKey, parseKeyring } from '../src/secretbox.ts';

// ---- Independent references: values published in the RFCs, not produced by this code ----
// RFC 6238 Appendix B, Table 1 (fetched from rfc-editor.org/rfc/rfc6238 on 2026-12-13). Secrets differ per hash (verified erratum 2866):
// SHA1 = 20 bytes "1234567890" x2, SHA256 = 32 bytes, SHA512 = 64 bytes of the same repeating digits.
const SEEDS = {
  sha1: Buffer.from('12345678901234567890'),
  sha256: Buffer.from('12345678901234567890123456789012'),
  sha512: Buffer.from('1234567890123456789012345678901234567890123456789012345678901234'),
} as const;
const TABLE: [number, string, string, string][] = [   // [unix seconds, SHA1, SHA256, SHA512]
  [59, '94287082', '46119246', '90693936'],
  [1111111109, '07081804', '68084774', '25091201'],
  [1111111111, '14050471', '67062674', '99943326'],
  [1234567890, '89005924', '91819424', '93441116'],
  [2000000000, '69279037', '90698825', '38618901'],
  [20000000000, '65353130', '77737706', '47863826'],
];
test('RFC 6238 Appendix B: all 18 published TOTP values (SHA1, SHA256, SHA512, 8 digits)', () => {
  for (const [t, a, b, c] of TABLE) {
    assert.equal(totp(SEEDS.sha1, t * 1000, { digits: 8, algo: 'sha1' }), a, `SHA1 @${t}`);
    assert.equal(totp(SEEDS.sha256, t * 1000, { digits: 8, algo: 'sha256' }), b, `SHA256 @${t}`);
    assert.equal(totp(SEEDS.sha512, t * 1000, { digits: 8, algo: 'sha512' }), c, `SHA512 @${t}`);
  }
});
test('RFC 6238: counters beyond 32 bits work (year 2603, T = 0x27BC86AA is still < 2^32; check a > 2^32 counter does not wrap)', () => {
  assert.equal(hotp(SEEDS.sha1, 0x27bc86aa, 8), '65353130');
  assert.notEqual(hotp(SEEDS.sha1, 2n ** 33n, 8), hotp(SEEDS.sha1, 0, 8), 'a 33-bit counter must not truncate to 0');
});
// RFC 4226 Appendix D: HOTP values for the same 20-byte secret, 6 digits, counters 0..9.
test('RFC 4226 Appendix D: HOTP counters 0-9', () => {
  const want = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  want.forEach((w, c) => assert.equal(hotp(SEEDS.sha1, c), w, `counter ${c}`));
});
// RFC 4648 section 10 test vectors (padding removed).
test('RFC 4648 base32 vectors and round trips', () => {
  const v: [string, string][] = [['', ''], ['f', 'MY'], ['fo', 'MZXQ'], ['foo', 'MZXW6'], ['foob', 'MZXW6YQ'], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI']];
  for (const [plain, enc] of v) { assert.equal(base32Encode(Buffer.from(plain)), enc); assert.equal(base32Decode(enc).toString(), plain); }
  assert.equal(base32Decode('mzxw 6ytb oi======').toString(), 'foobar', 'lowercase, spaces and padding tolerated');
  assert.throws(() => base32Decode('MZXW1'), /invalid base32/);
  for (let i = 0; i < 50; i++) { const b = generateSecret(1 + (i % 33)); assert.deepEqual(base32Decode(base32Encode(b)), b); }
});

test('verification window: current and +/-1 step accepted, 2 steps away refused (RFC 6238 section 5.2 recommends at most one step)', () => {
  const s = generateSecret(), now = 1_700_000_000_000, c = Math.floor(now / 30000);
  for (const off of [-1, 0, 1]) assert.equal(verifyTotp(s, hotp(s, c + off), now), c + off, `offset ${off}`);
  for (const off of [-2, 2, 10, -10]) assert.equal(verifyTotp(s, hotp(s, c + off), now), null, `offset ${off}`);
});
test('replay protection: a counter at or below the last accepted one is refused (RFC 6238 section 5.2: MUST NOT accept a second use)', () => {
  const s = generateSecret(), now = 1_700_000_000_000, c = Math.floor(now / 30000);
  const code = hotp(s, c);
  assert.equal(verifyTotp(s, code, now, { afterCounter: null }), c);
  assert.equal(verifyTotp(s, code, now, { afterCounter: c }), null, 'same counter refused');
  assert.equal(verifyTotp(s, code, now, { afterCounter: c + 5 }), null);
  assert.equal(verifyTotp(s, hotp(s, c + 1), now, { afterCounter: c }), c + 1, 'a later step is fine');
});
test('malformed codes are rejected without throwing', () => {
  const s = generateSecret();
  for (const bad of ['', '12345', '1234567', 'abcdef', '12 456', '１２３４５６']) assert.equal(verifyTotp(s, bad, Date.now()), null, bad);
  assert.throws(() => hotp(s, 0, 5)); assert.throws(() => hotp(s, 0, 9));
});
test('secrets are 160 bits and unique; otpauth URL carries issuer, account and parameters', () => {
  const a = generateSecret(), b = generateSecret(); assert.equal(a.length, 20); assert.notDeepEqual(a, b);
  const u = new URL(otpauthUrl({ issuer: 'Global Arena', account: 'ann@example.com', secret: a }));
  assert.equal(u.protocol, 'otpauth:'); assert.equal(u.host, 'totp');
  assert.equal(decodeURIComponent(u.pathname.slice(1)), 'Global Arena:ann@example.com');
  assert.equal(u.searchParams.get('secret'), base32Encode(a)); assert.equal(u.searchParams.get('issuer'), 'Global Arena');
  assert.equal(u.searchParams.get('digits'), '6'); assert.equal(u.searchParams.get('period'), '30');
});
test('recovery codes: 10 distinct XXXXX-XXXXX codes in the base32 alphabet; normalisation accepts case, spaces and dashes', () => {
  const codes = generateRecoveryCodes();
  assert.equal(codes.length, 10); assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
  assert.equal(normaliseRecoveryCode(' abcde-fghij '), 'ABCDEFGHIJ'); assert.equal(normaliseRecoveryCode(codes[0]), codes[0].replace('-', ''));
});

test('secretbox: round trip; fresh IV each time; wrong key, wrong user context and tampering all fail', () => {
  const key = parseKey(Buffer.alloc(32, 7).toString('base64')), other = parseKey(Buffer.alloc(32, 9).toString('base64'));
  const plain = generateSecret();
  const a = encryptSecret(plain, key, 'user-1'), b = encryptSecret(plain, key, 'user-1');
  assert.notEqual(a, b); assert.ok(a.startsWith('v1:')); assert.ok(!a.includes(base32Encode(plain)));
  assert.deepEqual(decryptSecret(a, key, 'user-1'), plain);
  assert.throws(() => decryptSecret(a, other, 'user-1'), 'wrong key');
  assert.throws(() => decryptSecret(a, key, 'user-2'), 'ciphertext cannot be moved to another account');
  const flipped = a.slice(0, -2) + (a.endsWith('AA') ? 'BB' : 'AA');
  assert.throws(() => decryptSecret(flipped, key, 'user-1'), 'tampering');
  assert.throws(() => decryptSecret('garbage', key, 'user-1')); assert.throws(() => decryptSecret('v1:AAAA', key, 'user-1'));
  assert.throws(() => parseKey('c2hvcnQ='), /32 bytes/);
});

test('key rotation: the keyring encrypts with the first key, still reads older keys, refuses unknown ones, and validates its configuration', () => {
  const k1 = Buffer.alloc(32, 1).toString('base64'), k2 = Buffer.alloc(32, 2).toString('base64');
  const oldRing = parseKeyring(undefined, k1)!, newRing = parseKeyring(`v2:${k2},v1:${k1}`, undefined)!, onlyNew = parseKeyring(`v2:${k2}`, undefined)!;
  assert.equal(oldRing.current.id, 'v1'); assert.equal(newRing.current.id, 'v2'); assert.equal(parseKeyring(undefined, undefined), null);
  const plain = generateSecret(); const oldBox = encryptWithKeyring(plain, oldRing, 'u1'), newBox = encryptWithKeyring(plain, newRing, 'u1');
  assert.equal(keyIdOf(oldBox), 'v1'); assert.equal(keyIdOf(newBox), 'v2');
  assert.deepEqual(decryptWithKeyring(oldBox, newRing, 'u1'), plain, 'old secrets stay readable after rotation'); assert.deepEqual(decryptWithKeyring(newBox, newRing, 'u1'), plain);
  assert.throws(() => decryptWithKeyring(oldBox, onlyNew, 'u1'), /no key available for id "v1"/, 'dropping the old key makes old secrets unreadable');
  assert.throws(() => parseKeyring('nocolon', undefined)); assert.throws(() => parseKeyring(`v1:${k1},v1:${k2}`, undefined), /duplicate/); assert.throws(() => parseKeyring('bad id:AAAA', undefined));
});
