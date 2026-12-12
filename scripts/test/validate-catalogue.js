const c = require('../../knowledge/game-profiles/catalogue.json');
const assert = require('assert');
assert.strictEqual(c.length, 24, 'catalogue must contain 24 games');
assert.strictEqual(new Set(c.map(g => g.slug)).size, 24, 'slugs must be unique');
assert.strictEqual(c.filter(g => g.launchWave === 1).length, 3, 'wave 1 = football, chess, DLS');
console.log('catalogue OK');
