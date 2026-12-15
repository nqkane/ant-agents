// Rule cards (warm memory layer): which tasks and roles read which card, and the config checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as cards from '../lib/cards.mjs';

const doc = {
  maxLines: 3,
  cards: [
    { file: 'rules/cards/high-risk.md', when: { minTier: 2 } },
    { file: 'rules/cards/licensing.md', when: { title: 'dependenc|licen', roles: ['security-gate'] } },
    { file: 'rules/cards/geokit.md', when: { areas: ['kernel'] } },
  ],
};
const all = cards.load(doc);
const names = (list) => list.map((c) => c.file.split('/').pop());

test('a task reads the cards its area, tier or title calls for, and no others', () => {
  assert.deepEqual(names(cards.forTask({ title: 'Fillet edges', area: 'kernel', tier: 2 }, all)), ['high-risk.md', 'geokit.md']);
  assert.deepEqual(names(cards.forTask({ title: 'Add a dependency on ryu', area: 'platform', tier: 2 }, all)), ['high-risk.md', 'licensing.md']);
  assert.deepEqual(names(cards.forTask({ title: 'Toolbar spacing', area: 'app', tier: 1 }, all)), []);
  assert.deepEqual(names(cards.forTask({ title: 'Docs', story: 'ACM-30 Licence page', tier: 0 }, all)), ['licensing.md']);
  assert.deepEqual(cards.forTask(null, all), []);
});

test('a role reads only the cards that name it', () => {
  assert.deepEqual(names(cards.forRole('security-gate', all)), ['licensing.md']);
  assert.deepEqual(cards.forRole('developer', all), []);
});

test('config problems: missing file, over budget, bad pattern, no condition', () => {
  const files = { 'a.md': 2, 'long.md': 9 };
  const exists = (f) => f in files; const count = (f) => files[f];
  const bad = {
    maxLines: 3,
    cards: [
      { file: 'a.md', when: { minTier: 2 } },
      { file: 'gone.md', when: { minTier: 2 } },
      { file: 'long.md', when: { title: '(' } },
      { file: 'a.md', when: {} },
    ],
  };
  const p = cards.problems(bad, exists, count);
  assert.equal(p.length, 4, p.join('\n'));
  assert.match(p[0], /gone\.md is missing/);
  assert.match(p[1], /long\.md 9 lines > 3/);
  assert.match(p[2], /bad title pattern/);
  assert.match(p[3], /no "when"/);
  assert.deepEqual(cards.problems(doc, () => true, () => 1), []);
});
