import assert from 'node:assert/strict';
import test from 'node:test';
import {SEED_SAMPLE_SESSIONS, SEED_VOCAB} from '../data/seedData.ts';
import type {ErrorEvent, VocabItem} from '../types.ts';
import {deriveUserSkillProfile, rankRecurringErrors} from './errorPatterns.ts';
import {
  addSampleData,
  buildSampleData,
  hasSampleData,
  isSampleId,
  removeSampleData,
  withoutSampleErrorEvents,
} from './sampleData.ts';
import {computeIlrProfile} from './todayPlan.ts';

const myWord: VocabItem = {
  ...SEED_VOCAB[0],
  id: 'v-mine-1',
  term: 'mi palabra propia',
  createdAt: '2026-11-20T10:00:00.000Z',
};
const myEvent: ErrorEvent = {
  id: 'err-mine',
  key: 'ser_estar',
  source: 'opi',
  sessionId: 'opi-mine-1',
  wrong: 'es cansado',
  fix: 'está cansado',
  language: 'es',
  at: '2026-11-28T10:00:00.000Z',
};

test('sample records all carry the sample- prefix and arrive scheduled', async () => {
  const sample = await buildSampleData('2026-12-01T10:00:00.000Z');
  assert.equal(sample.vocabItems.length, SEED_VOCAB.length);
  assert.equal(sample.sessions.length, SEED_SAMPLE_SESSIONS.length);
  assert.ok(sample.vocabItems.every((v) => isSampleId(v.id) && v.fsrs));
  assert.ok(sample.sessions.every((s) => isSampleId(s.id)));
});

test('loading adds samples without touching the learner’s data, once; removing takes away only samples', async () => {
  const sample = await buildSampleData();
  const mine = {vocabItems: [myWord], sessions: [], errorEvents: [myEvent]};
  assert.equal(hasSampleData(mine), false);

  const loaded = addSampleData(mine, sample);
  assert.equal(hasSampleData(loaded), true);
  assert.deepEqual(loaded.vocabItems[0], myWord, 'own word first and unchanged');
  assert.equal(loaded.vocabItems.length, 1 + SEED_VOCAB.length);
  assert.deepEqual(addSampleData(loaded, sample), loaded, 'loading twice adds nothing');

  const sampleEvent: ErrorEvent = {...myEvent, id: 'err-sample', sessionId: SEED_SAMPLE_SESSIONS[0].id};
  const removed = removeSampleData({...loaded, errorEvents: [myEvent, sampleEvent]});
  assert.deepEqual(removed.vocabItems, [myWord]);
  assert.deepEqual(removed.sessions, []);
  assert.deepEqual(removed.errorEvents, [myEvent]);
  assert.equal(hasSampleData(removed), false);
});

test('sample data never counts toward the ILR profile or the error log', async () => {
  const sample = await buildSampleData();
  const empty = computeIlrProfile({language: 'es', sessions: [], dlptResults: [], errorEvents: []});
  const withSample = computeIlrProfile({language: 'es', sessions: sample.sessions, dlptResults: [], errorEvents: []});
  assert.deepEqual(withSample, empty, 'profile is identical with or without the sample session');
  assert.deepEqual(
    deriveUserSkillProfile({language: 'es', sessions: sample.sessions}),
    deriveUserSkillProfile({language: 'es', sessions: []})
  );

  // Events from practice on a sample session are dropped before they are stored.
  const fromSample: ErrorEvent = {...myEvent, id: 'e2', sessionId: sample.sessions[0].id};
  assert.deepEqual(withoutSampleErrorEvents([myEvent, fromSample]), [myEvent]);
  assert.equal(rankRecurringErrors(withoutSampleErrorEvents([fromSample, fromSample]), {language: 'es'}).length, 0);
});
