import assert from 'node:assert/strict';
import test from 'node:test';
import {mean, ranks, spearman} from './stats.ts';

test('ranks share ties', () => {
  assert.deepEqual(ranks([10, 20, 20, 30]), [1, 2.5, 2.5, 4]);
});

test('spearman: perfect, inverse, constant and tied series', () => {
  assert.equal(spearman([0, 1, 2, 3, 4], [1, 2, 3, 4, 5]), 1);
  assert.equal(spearman([0, 1, 2, 3, 4], [5, 4, 3, 2, 1]), -1);
  assert.equal(spearman([0, 1, 2, 3, 4], [3, 3, 3, 3, 3]), 0);
  const tied = spearman([0, 0, 1, 1, 2, 2], [1, 2, 2, 3, 4, 5]);
  assert.ok(tied > 0.8 && tied < 1, String(tied));
  assert.equal(mean([]), 0);
});
