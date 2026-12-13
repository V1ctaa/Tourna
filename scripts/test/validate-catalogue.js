// Stage 0 catalogue check (ES module: the repo's package.json sets "type": "module").
import fs from 'node:fs';
import assert from 'node:assert';
const c = JSON.parse(fs.readFileSync(new URL('../../knowledge/game-profiles/catalogue.json', import.meta.url), 'utf8'));
assert.strictEqual(c.length, 24, 'catalogue must contain 24 games');
assert.strictEqual(new Set(c.map((g) => g.slug)).size, 24, 'slugs must be unique');
assert.strictEqual(c.filter((g) => g.launchWave === 1).length, 3, 'wave 1 = football, chess, DLS');
console.log('catalogue OK');
