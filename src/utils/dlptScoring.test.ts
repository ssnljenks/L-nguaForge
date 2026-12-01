import assert from 'node:assert/strict';
import test from 'node:test';
import type {BriefDrillQuestion, DlptDrillResult, DlptPassagePayload, DlptPoolItem} from '../types.ts';
import {computeDlptSkillEstimates} from './dlptRules.ts';
import {
  accuracyByType,
  buildDlptResult,
  dlptErrorEvents,
  dlptErrorLogEntries,
  dlptHistory,
  historyTrend,
  missedVocabulary,
  sentenceWith,
} from './dlptScoring.ts';
import {createDlptSession, dlptSessionReducer, type DlptSessionState} from './dlptSession.ts';
import {sanitizeDlptResults} from './storageSchemas.ts';

const TEXT = 'El ayuntamiento aprobó una medida nueva. La medida empieza en marzo. Los vecinos protestaron.';

function question(id: string, type: BriefDrillQuestion['questionType'], term: string): BriefDrillQuestion {
  return {
    id,
    question: `Question ${id}?`,
    questionType: type,
    options: ['right', 'wrong one', 'wrong two', 'wrong three'],
    correctIndex: 0,
    explanation: 'e',
    sourceQuote: 'La medida empieza en marzo',
    choices: [
      {label: 'A', text: 'right', isCorrect: true, justification: 'j', trapType: null},
      {label: 'B', text: 'wrong one', isCorrect: false, justification: 'j', trapType: 'wrong_detail'},
      {label: 'C', text: 'wrong two', isCorrect: false, justification: 'j', trapType: 'over_inference'},
      {label: 'D', text: 'wrong three', isCorrect: false, justification: 'j', trapType: 'not_in_passage'},
    ],
    targetVocabulary: [{term, english: 'gloss'}],
  };
}

function finishedSession(): DlptSessionState {
  const item: DlptPoolItem = {
    id: 'p1',
    title: 't',
    sourceName: 'Diario',
    sourceUrl: 'https://x.test',
    sourceKind: 'feed',
    language: 'es',
    dialectId: 'neutral_latam',
    ilrLevel: '2',
    topic: 'society',
    publishedAt: '2026-11-30T00:00:00Z',
    orientationLine: 'o',
  };
  const payload: DlptPassagePayload = {
    passage: {
      ...item,
      passageSource: 'rss',
      targetLevel: '2',
      text: TEXT,
      words: 14,
    },
    questions: [
      question('q1', 'main_idea', 'ayuntamiento'),
      question('q2', 'detail', 'medida'),
      question('q3', 'inference', 'vecinos'),
    ],
  };
  let s = createDlptSession({
    language: 'es',
    skill: 'reading',
    mode: 'test',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: [item],
  });
  s = dlptSessionReducer(s, {type: 'loaded', id: 'p1', payload});
  s = dlptSessionReducer(s, {type: 'answer', questionId: 'q1', choice: 0});
  s = dlptSessionReducer(s, {type: 'answer', questionId: 'q2', choice: 1});
  return dlptSessionReducer(s, {type: 'submit'});
}

test('a finished set becomes a stored result with outcomes, traps and the setup', () => {
  const s = finishedSession();
  const r = buildDlptResult(s, {
    id: 'dlpt-res-1',
    completedAt: '2026-12-01T10:00:00Z',
    dialect: 'neutral_latam',
    setLength: 'short',
  });
  assert.equal(r.totalQuestions, 3);
  assert.equal(r.correctCount, 1);
  assert.deepEqual(r.trapsMissed, {wrong_detail: 1});
  assert.equal(r.outcomes[2].answered, false);
  assert.equal(r.origin, 'dlpt_tab');
  assert.equal(r.targetLevel, '2');
  assert.equal(r.profileId, 'dlpt5_ca');
  // Survives a storage round trip.
  assert.deepEqual(sanitizeDlptResults(JSON.parse(JSON.stringify([r]))), [r]);
});

test('accuracy by type, missed words with their sentence, error events and log entries', () => {
  const s = finishedSession();
  const r = buildDlptResult(s, {
    id: 'dlpt-res-1',
    completedAt: '2026-12-01T10:00:00Z',
    dialect: 'neutral_latam',
    setLength: 'short',
  });
  assert.deepEqual(
    accuracyByType(r.outcomes).map((t) => [t.label, t.correct, t.total]),
    [
      ['Main idea', 1, 1],
      ['Detail', 0, 1],
      ['Inference', 0, 1],
    ]
  );
  const words = missedVocabulary(s);
  assert.deepEqual(
    words.map((w) => w.term),
    ['medida', 'vecinos'],
    'words from the missed and the blank question'
  );
  assert.equal(words[0].context, 'El ayuntamiento aprobó una medida nueva.');
  const events = dlptErrorEvents(s, 'dlpt-res-1');
  assert.equal(events.length, 1, 'blanks are not errors; one wrong answer');
  assert.equal(events[0].key, 'wrong_detail');
  assert.equal(events[0].source, 'dlpt');
  assert.equal(events[0].fix, 'right');
  const log = dlptErrorLogEntries(s, 'neutral_latam');
  assert.equal(log.length, 1);
  assert.equal(log[0].category, 'dlpt_trap');
  assert.match(log[0].summary, /^Wrong detail: /);
  assert.equal(sentenceWith('Uno. Dos tres.', 'nada'), 'Uno. Dos tres.');
});

function result(
  id: string,
  at: string,
  correct: number,
  mode: 'practice' | 'test' = 'test',
  level: '1' | '2' | '3' = '2'
): DlptDrillResult {
  return {
    id,
    completedAt: at,
    language: 'es',
    dialect: 'neutral_latam',
    skill: 'reading',
    mode,
    profileId: 'dlpt5_ca',
    passageIds: ['p'],
    passageLevels: [level],
    totalQuestions: 4,
    correctCount: correct,
    outcomes: Array.from({length: 4}, (_, i) => ({
      questionId: `${id}-${i}`,
      briefId: 'p',
      ilrLevel: level,
      questionType: 'detail' as const,
      correct: i < correct,
      answered: true,
    })),
    trapsMissed: {},
  };
}

test('history shows improvement over time; sample data never counts', () => {
  const results = [
    result('a', '2026-11-01', 1),
    result('b', '2026-11-02', 2),
    result('c', '2026-11-03', 1),
    result('d', '2026-11-04', 3),
    result('e', '2026-11-05', 4),
    result('f', '2026-11-06', 3),
    result('sample-x', '2026-11-07', 0),
  ];
  const points = dlptHistory(results, 'es', 'reading');
  assert.equal(points.length, 6);
  assert.equal(points[0].id, 'a');
  assert.equal(historyTrend(points), 50); // last three average 83%, the three before 33%
  assert.equal(historyTrend(points.slice(0, 3)), null);
});

test('the ILR estimate uses Test-like sets when there are any, skips sample data, and is per skill', () => {
  const practiceOnly = computeDlptSkillEstimates([result('p1', '2026-11-01', 4, 'practice')], 'es');
  assert.equal(practiceOnly.reading.basis, 'practice');
  assert.equal(practiceOnly.reading.estimatedIlr, '2');
  assert.equal(practiceOnly.listening.estimatedIlr, null);

  const mixed = computeDlptSkillEstimates(
    [result('p1', '2026-11-01', 4, 'practice', '3'), result('t1', '2026-11-02', 4, 'test', '1')],
    'es'
  );
  assert.equal(mixed.reading.basis, 'test');
  assert.equal(mixed.reading.estimatedIlr, '1', 'practice at 3 does not lift a Test-like 1');

  const sampleOnly = computeDlptSkillEstimates([result('sample-1', '2026-11-01', 4)], 'es');
  assert.equal(sampleOnly.reading.estimatedIlr, null);
  assert.equal(sampleOnly.reading.basis, null);
});
