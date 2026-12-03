import assert from 'node:assert/strict';
import test from 'node:test';
import type {DlptPassagePayload} from '../types.ts';
import {
  cachedPool,
  DLPT_PASSAGE_CACHE_KEY,
  DLPT_PASSAGE_CACHE_MAX,
  DLPT_PASSAGE_CACHE_TTL_MS,
  findCachedPassage,
  readPassageCache,
  savePassage,
} from './dlptPassageCache.ts';

function memoryStore() {
  const data = new Map<string, string>();
  return {getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data};
}

function payload(id: string, language: 'es' | 'pt' = 'es'): DlptPassagePayload {
  return {
    passage: {
      id,
      title: `T ${id}`,
      sourceName: 'Diario Test',
      sourceUrl: 'https://news.test/a',
      sourceKind: 'feed',
      passageSource: 'rss',
      language,
      dialectId: 'neutral_latam',
      ilrLevel: '2',
      targetLevel: '2',
      topic: 'society',
      orientationLine: 'o',
      text: 'Texto del pasaje.',
      words: 3,
    },
    questions: [{id: `${id}-q1`, question: 'Q?', options: ['a', 'b', 'c', 'd'], correctIndex: 1, explanation: 'e'}],
  };
}

test('saved passages come back for the same skill and level, and form an offline pool', () => {
  const store = memoryStore();
  savePassage(payload('a'), 'reading', '2', 1000, store);
  savePassage(payload('b', 'pt'), 'reading', '2', 1000, store);
  savePassage(payload('c'), 'listening', '1+', 1000, store);
  assert.equal(findCachedPassage('a', 'reading', '2', 2000, store)?.passage.id, 'a');
  assert.equal(findCachedPassage('a', 'listening', '2', 2000, store), null, 'questions differ by skill');
  assert.deepEqual(
    cachedPool('es', 'reading', 2000, store).map((i) => i.id),
    ['a']
  );
  assert.equal(cachedPool('es', 'listening', 2000, store)[0].ilrLevel, '1+');
});

test('entries expire after 7 days, the cache is capped, and invalid data is ignored', () => {
  const store = memoryStore();
  savePassage(payload('old'), 'reading', '2', 0, store);
  assert.equal(readPassageCache(DLPT_PASSAGE_CACHE_TTL_MS + 1, store).length, 0);
  for (let i = 0; i < DLPT_PASSAGE_CACHE_MAX + 5; i++) savePassage(payload(`p${i}`), 'reading', '2', 10 + i, store);
  assert.equal(readPassageCache(100, store).length, DLPT_PASSAGE_CACHE_MAX);
  assert.equal(readPassageCache(100, store)[0].payload.passage.id, `p${DLPT_PASSAGE_CACHE_MAX + 4}`, 'newest first');

  store.setItem(DLPT_PASSAGE_CACHE_KEY, JSON.stringify([{skill: 'reading', level: '2', savedAt: 1, payload: {}}, 'x']));
  assert.deepEqual(readPassageCache(2, store), []);
  store.setItem(DLPT_PASSAGE_CACHE_KEY, '{not json');
  assert.deepEqual(readPassageCache(2, store), []);
});

test('offline passage cache preserves author and CC BY 3.0 license attribution', () => {
  const store = memoryStore();
  const attributed = payload('gv1');
  attributed.passage.author = 'Laura Vidal';
  attributed.passage.licenseName = 'CC BY 3.0';
  attributed.passage.licenseUrl = 'https://creativecommons.org/licenses/by/3.0/';
  savePassage(attributed, 'reading', '3', 1000, store);

  const restored = findCachedPassage('gv1', 'reading', '3', 2000, store);
  assert.equal(restored?.passage.author, 'Laura Vidal');
  assert.equal(restored?.passage.licenseName, 'CC BY 3.0');
  assert.equal(restored?.passage.licenseUrl, 'https://creativecommons.org/licenses/by/3.0/');

  const offlineItem = cachedPool('es', 'reading', 2000, store)[0];
  assert.equal(offlineItem.author, 'Laura Vidal');
  assert.equal(offlineItem.licenseName, 'CC BY 3.0');
  assert.equal(offlineItem.licenseUrl, 'https://creativecommons.org/licenses/by/3.0/');
});
