import assert from 'node:assert/strict';
import test from 'node:test';
import type {DlptPassagePayload, DlptPoolItem, DlptSetup, TargetLanguage} from '../types.ts';
import {createDlptSession, dlptSessionReducer} from './dlptSession.ts';
import {
  clearDlptDraft,
  DLPT_ACTIVE_DRAFT_STORAGE_KEY,
  DLPT_DRAFT_MAX_AGE_MS,
  type DlptSessionDraft,
  loadDlptDraft,
  sanitizeDlptDraft,
  saveDlptDraft,
} from './dlptDraft.ts';

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function makeItem(id: string, language: TargetLanguage = 'es'): DlptPoolItem {
  return {
    id,
    language,
    title: `Story ${id}`,
    topic: 'economy',
    ilrLevel: '2',
    sourceName: 'Test Feed',
    sourceUrl: 'https://example.invalid/story',
    sourceKind: 'feed',
    dialectId: language === 'es' ? 'es-MX' : 'pt-BR',
    orientationLine: 'News report about local transit.',
    publishedAt: '2026-12-01T12:00:00.000Z',
  };
}

function makePayload(id: string, language: TargetLanguage = 'es'): DlptPassagePayload {
  return {
    passage: {
      id,
      title: `Story ${id}`,
      language,
      dialectId: language === 'es' ? 'es-MX' : 'pt-BR',
      ilrLevel: '2',
      targetLevel: '2',
      orientationLine: 'News report about local transit.',
      text: 'El servicio ferroviario amplió su horario matutino para atender la demanda regional.',
      words: 12,
      topic: 'economy',
      sourceName: 'Test Feed',
      sourceUrl: 'https://example.invalid/story',
      sourceKind: 'feed',
      passageSource: 'rss',
    },
    questions: [
      {
        id: `${id}-q1`,
        questionType: 'main_idea',
        question: 'What is the main point of the report?',
        options: ['Transit hours expanded', 'Trains were halted', 'Fares doubled', 'Stations closed'],
        correctIndex: 0,
        explanation: 'The report states that morning rail service expanded.',
        sourceQuote: 'amplió su horario matutino',
      },
    ],
  };
}

function makeDraft(overrides: Partial<DlptSessionDraft> = {}, language: TargetLanguage = 'es'): DlptSessionDraft {
  const pool = [makeItem('p1', language), makeItem('p2', language), makeItem('p3', language)];
  let session = createDlptSession({
    language,
    skill: 'listening',
    mode: 'practice',
    level: '2',
    length: 'short',
    topic: 'all',
    pool,
  });
  session = dlptSessionReducer(session, {type: 'loaded', id: 'p1', payload: makePayload('p1', language)});
  session = dlptSessionReducer(session, {type: 'audioDone', id: 'p1'});
  session = dlptSessionReducer(session, {type: 'answer', questionId: 'p1-q1', choice: 0});
  session = dlptSessionReducer(session, {type: 'next'});
  session = dlptSessionReducer(session, {type: 'loaded', id: 'p2', payload: makePayload('p2', language)});
  session = dlptSessionReducer(session, {type: 'audioDone', id: 'p2'});
  session = dlptSessionReducer(session, {type: 'answer', questionId: 'p2-q1', choice: 0});
  session = dlptSessionReducer(session, {type: 'next'});
  session = dlptSessionReducer(session, {type: 'loaded', id: 'p3', payload: makePayload('p3', language)});

  const setup: DlptSetup = {
    skill: 'listening',
    level: '2',
    length: 'short',
    mode: 'practice',
    topic: 'all',
    workFocus: false,
    timer: true,
    audioPreference: 'prefer_real',
  };

  return {
    version: 1,
    savedAt: '2026-12-07T12:00:00.000Z',
    setup,
    session,
    poolMeta: {practiceFallback: false, realAudioCount: 1},
    remainingSeconds: 540,
    playsDone: {p1: 1, p2: 2, p3: 1},
    lastQuote: {passageId: 'p3', quote: 'amplió su horario matutino'},
    ...overrides,
  };
}

test('saveDlptDraft and loadDlptDraft preserve passage index, answers, audio plays, timer, and loaded payloads', () => {
  const storage = createMemoryStorage();
  const nowMs = Date.parse('2026-12-07T12:05:00.000Z');
  const draft = makeDraft();

  assert.equal(saveDlptDraft(draft, {storage, nowMs}), true);

  const loaded = loadDlptDraft('es', {storage, nowMs});
  assert.ok(loaded);
  assert.equal(loaded.session.index, 2);
  assert.equal(loaded.session.planned, 3);
  assert.equal(loaded.session.answers['p1-q1'], 0);
  assert.equal(loaded.session.answers['p2-q1'], 0);
  assert.equal(loaded.session.audioDone.p1, true);
  assert.equal(loaded.session.lineup[2].payload?.passage.id, 'p3');
  assert.equal(loaded.remainingSeconds, 540);
  assert.deepEqual(loaded.playsDone, {p1: 1, p2: 2, p3: 1});
  assert.deepEqual(loaded.lastQuote, {passageId: 'p3', quote: 'amplió su horario matutino'});
  assert.equal(loaded.poolMeta.realAudioCount, 1);
});

test('drafts are isolated per target language and clearing one preserves the other', () => {
  const storage = createMemoryStorage();
  const nowMs = Date.parse('2026-12-07T12:05:00.000Z');

  saveDlptDraft(makeDraft({}, 'es'), {storage, nowMs});
  saveDlptDraft(makeDraft({}, 'pt'), {storage, nowMs});

  assert.equal(loadDlptDraft('es', {storage, nowMs})?.session.language, 'es');
  assert.equal(loadDlptDraft('pt', {storage, nowMs})?.session.language, 'pt');

  clearDlptDraft('es', {storage, nowMs});
  assert.equal(loadDlptDraft('es', {storage, nowMs}), null);
  assert.equal(loadDlptDraft('pt', {storage, nowMs})?.session.language, 'pt');

  clearDlptDraft('pt', {storage, nowMs});
  assert.equal(storage.getItem(DLPT_ACTIVE_DRAFT_STORAGE_KEY), null);
});

test('expired drafts, finished sessions, and malformed payloads are rejected cleanly', () => {
  const draft = makeDraft();
  const savedMs = Date.parse(draft.savedAt);

  assert.ok(sanitizeDlptDraft(draft, savedMs + DLPT_DRAFT_MAX_AGE_MS - 1000));
  assert.equal(sanitizeDlptDraft(draft, savedMs + DLPT_DRAFT_MAX_AGE_MS + 1000), null);

  const finished = {...draft, session: {...draft.session, stage: 'finished' as const}};
  assert.equal(sanitizeDlptDraft(finished, savedMs), null);
  const storage = createMemoryStorage();
  assert.equal(saveDlptDraft(finished, {storage, nowMs: savedMs}), false);

  const badStorage = createMemoryStorage({[DLPT_ACTIVE_DRAFT_STORAGE_KEY]: '{not valid json'});
  assert.equal(loadDlptDraft('es', {storage: badStorage, nowMs: savedMs}), null);
});

test('sanitizeDlptDraft strips transient load errors and supports adaptive lineups shorter than planned', () => {
  const pool = [makeItem('a1'), makeItem('a2'), makeItem('a3')];
  const adaptive = createDlptSession({
    language: 'es',
    skill: 'listening',
    mode: 'test',
    level: '2',
    length: 'short',
    topic: 'all',
    pool,
  });
  adaptive.lineup[0].error = 'Temporary 503 error';
  adaptive.consecutiveOutageFailures = 2;

  const draft = makeDraft({
    setup: {
      skill: 'listening',
      level: '2',
      length: 'short',
      mode: 'test',
      topic: 'all',
      workFocus: false,
      timer: false,
      audioPreference: 'prefer_real',
    },
    session: adaptive,
    remainingSeconds: null,
  });
  const cleaned = sanitizeDlptDraft(draft, Date.parse(draft.savedAt));
  assert.ok(cleaned);
  assert.equal(cleaned.session.lineup.length, 1);
  assert.equal(cleaned.session.planned, 3);
  assert.equal(cleaned.session.lineup[0].error, undefined);
  assert.equal(cleaned.session.consecutiveOutageFailures, 0);
});
