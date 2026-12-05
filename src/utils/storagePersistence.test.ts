import assert from 'node:assert/strict';
import test from 'node:test';
import {
  askBrowserToKeepData,
  hasRealLearnerData,
  sanitizeStoragePersistState,
  shouldRequestPersistence,
  shouldShowIosHomeScreenTip,
} from './storagePersistence.ts';

const empty = {vocabItems: [], sessions: [], history: [], dlptResults: [], chatThreads: []};

test('only the learner’s own data counts as worth keeping; sample data does not', () => {
  assert.equal(hasRealLearnerData(empty), false);
  assert.equal(hasRealLearnerData({...empty, vocabItems: [{id: 'sample-v1'}], sessions: [{id: 'sample-s1'}]}), false);
  assert.equal(hasRealLearnerData({...empty, vocabItems: [{id: 'v-123'}]}), true);
  assert.equal(hasRealLearnerData({...empty, chatThreads: [{id: 'talk-1'}]}), true);
  assert.equal(hasRealLearnerData({...empty, dlptResults: [{id: 'dlpt-1'}]}), true);
});

test('the browser is asked once, and only when there is something to keep', () => {
  assert.equal(shouldRequestPersistence({}, false), false, 'not on first launch');
  assert.equal(shouldRequestPersistence({}, true), true);
  assert.equal(shouldRequestPersistence({askedAt: '2026-12-05T10:00:00.000Z', result: 'denied'}, true), false);
});

test('a refusal, a missing API or an error never throws', async () => {
  assert.equal(await askBrowserToKeepData(undefined), 'unsupported');
  assert.equal(await askBrowserToKeepData({}), 'unsupported');
  assert.equal(await askBrowserToKeepData({persisted: async () => false, persist: async () => false}), 'denied');
  assert.equal(await askBrowserToKeepData({persisted: async () => false, persist: async () => true}), 'granted');
  assert.equal(
    await askBrowserToKeepData({
      persisted: async () => true,
      persist: async () => {
        throw new Error('should not be asked again');
      },
    }),
    'granted'
  );
  assert.equal(
    await askBrowserToKeepData({
      persist: async () => {
        throw new Error('SecurityError');
      },
    }),
    'unsupported'
  );
});

test('the Home Screen tip shows once, only in iPhone Safari outside the installed app, and only with real data', () => {
  const base = {isIOSSafari: true, isInstalled: false, hasRealData: true, state: {}};
  assert.equal(shouldShowIosHomeScreenTip(base), true);
  assert.equal(shouldShowIosHomeScreenTip({...base, isInstalled: true}), false);
  assert.equal(shouldShowIosHomeScreenTip({...base, isIOSSafari: false}), false);
  assert.equal(shouldShowIosHomeScreenTip({...base, hasRealData: false}), false);
  assert.equal(shouldShowIosHomeScreenTip({...base, state: {iosTipDismissedAt: '2026-12-05T10:00:00.000Z'}}), false);
});

test('stored state is validated', () => {
  assert.equal(sanitizeStoragePersistState(null), undefined);
  assert.equal(sanitizeStoragePersistState([]), undefined);
  assert.deepEqual(sanitizeStoragePersistState({askedAt: 'nope', result: 'maybe', iosTipDismissedAt: 3}), {});
  const ok = {askedAt: '2026-12-05T10:00:00.000Z', result: 'denied', iosTipDismissedAt: '2026-12-06T10:00:00.000Z'};
  assert.deepEqual(sanitizeStoragePersistState(ok), ok);
});
