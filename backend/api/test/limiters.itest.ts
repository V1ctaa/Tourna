import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LimiterFactory } from '../src/limiters.ts';

const url = process.env.ARENA_REDIS_URL;
const run = url ? test : test.skip;

run('rate limits are shared across two API servers (one Redis), reset clears, windows expire', async () => {
  const a = new LimiterFactory(url!), b = new LimiterFactory(url!);
  const name = `t${Date.now()}`;
  const la = a.make(name, 3, 1500), lb = b.make(name, 3, 1500);
  try {
    await la.hit('k'); await lb.hit('k'); await la.hit('k');
    const r = await lb.check('k');
    assert.equal(r.allowed, false); assert.ok(r.retryAfterSec >= 1);
    assert.equal((await la.check('other')).allowed, true);
    await lb.reset('k');
    assert.equal((await la.check('k')).allowed, true);
    for (let i = 0; i < 3; i++) await la.hit('w');
    assert.equal((await lb.check('w')).allowed, false);
    await new Promise((r) => setTimeout(r, 1700));
    assert.equal((await lb.check('w')).allowed, true);
  } finally { await a.close(); await b.close(); }
});

test('with no Redis URL limits still work per process; an unreachable Redis falls back instead of failing', async () => {
  const m = new LimiterFactory(null).make('m', 2, 5000);
  await m.hit('x'); await m.hit('x');
  assert.equal((await m.check('x')).allowed, false);
  const dead = new LimiterFactory('redis://127.0.0.1:1');
  const l = dead.make('d', 2, 5000);
  try {
    await l.hit('x'); await l.hit('x');
    assert.equal((await l.check('x')).allowed, false);
  } finally { await dead.close(); }
});
