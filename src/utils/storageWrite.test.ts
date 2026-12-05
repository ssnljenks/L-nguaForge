import test from 'node:test';
import assert from 'node:assert/strict';
import {writeStoredValue, type StorageWriteTarget} from './storageWrite.ts';

/** In-memory storage with a byte budget, like a phone whose localStorage is nearly full. */
function quotaStorage(budgetChars: number, seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  const used = () => [...data].reduce((n, [k, v]) => n + k.length + v.length, 0);
  const storage: StorageWriteTarget & {data: Map<string, string>} = {
    data,
    getItem: (k) => data.get(k) ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => {
      const without = used() - (data.has(k) ? k.length + data.get(k)!.length : 0);
      if (without + k.length + v.length > budgetChars) {
        throw Object.assign(new Error('The quota has been exceeded.'), {name: 'QuotaExceededError'});
      }
      data.set(k, v);
    },
  };
  return storage;
}

test('a normal write is stored and reports success', () => {
  const storage = quotaStorage(10_000);
  const failures: string[] = [];
  assert.equal(
    writeStoredValue('linguaforge_vocab_v2', [{term: 'a'}], {storage, onFailed: (k) => failures.push(k)}),
    true
  );
  assert.equal(storage.getItem('linguaforge_vocab_v2'), '[{"term":"a"}]');
  assert.deepEqual(failures, []);
});

test('storage full: rebuildable caches are dropped and the learner data is still saved', () => {
  const cache = 'x'.repeat(5_000);
  const storage = quotaStorage(5_500, {linguaforge_word_cache_v2: cache});
  const failures: string[] = [];
  const freed: string[] = [];
  const words = Array.from({length: 40}, (_, i) => ({term: `palabra-${i}`}));
  const ok = writeStoredValue('linguaforge_vocab_v2', words, {
    storage,
    freeSpace: (s) => {
      freed.push('caches');
      s.removeItem('linguaforge_word_cache_v2');
    },
    onFailed: (k) => failures.push(k),
  });
  assert.equal(ok, true);
  assert.deepEqual(freed, ['caches']);
  assert.equal(storage.getItem('linguaforge_word_cache_v2'), null);
  assert.deepEqual(JSON.parse(storage.getItem('linguaforge_vocab_v2')!), words);
  assert.deepEqual(failures, []);
});

test('storage still full after freeing caches: the failure is reported, never swallowed', () => {
  const storage = quotaStorage(50);
  const failures: string[] = [];
  const ok = writeStoredValue('linguaforge_sessions_v1', [{id: 's1', transcript: 'y'.repeat(200)}], {
    storage,
    freeSpace: () => undefined,
    onFailed: (k) => failures.push(k),
  });
  assert.equal(ok, false);
  assert.deepEqual(failures, ['linguaforge_sessions_v1']);
});

test('blocked storage (private mode that throws on every write) is reported', () => {
  const failures: string[] = [];
  const storage: StorageWriteTarget = {
    getItem: () => null,
    removeItem: () => undefined,
    setItem: () => {
      throw new Error('SecurityError');
    },
  };
  assert.equal(
    writeStoredValue(
      'linguaforge_config_v1',
      {language: 'es'},
      {storage, freeSpace: () => undefined, onFailed: (k) => failures.push(k)}
    ),
    false
  );
  assert.deepEqual(failures, ['linguaforge_config_v1']);
});
