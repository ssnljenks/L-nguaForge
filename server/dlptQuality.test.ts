import assert from 'node:assert/strict';
import test from 'node:test';
import type {BriefDrillQuestion} from '../src/types.ts';
import {
  DLPT_VERIFY_EMPTY_MESSAGE,
  pickDiverse,
  QUESTION_TYPES_BY_LEVEL,
  qualityProblem,
  verifyAnswers,
} from './dlptQuality.ts';
import type {GenerateStructured} from './gemini.ts';

console.warn = () => {};

const PASSAGE =
  'El ayuntamiento aprobó una nueva medida para reducir el tráfico en el centro. La medida entra en vigor en marzo.';

function q(over: Partial<BriefDrillQuestion> = {}): BriefDrillQuestion {
  return {
    id: 'q1',
    question: 'According to the passage, what did the city council approve?',
    questionType: 'detail',
    options: ['A plan to reduce traffic', 'A new parking garage', 'Higher bus fares', 'A ban on bicycles'],
    correctIndex: 0,
    explanation: 'e',
    targetVocabulary: [{term: 'medida', english: 'measure'}],
    ...over,
  };
}

test('question types fit the level: no inference at 1, tone or purpose from 2, no plain literal detail at 3', () => {
  assert.ok(!QUESTION_TYPES_BY_LEVEL['1'].includes('inference'));
  assert.ok(QUESTION_TYPES_BY_LEVEL['1+'].includes('inference'));
  assert.ok(!QUESTION_TYPES_BY_LEVEL['1+'].includes('speaker_attitude'));
  for (const lvl of ['2', '2+'] as const) assert.equal(QUESTION_TYPES_BY_LEVEL[lvl].length, 5);
  assert.deepEqual([...QUESTION_TYPES_BY_LEVEL['3']], [
    'inference',
    'speaker_attitude',
    'main_idea',
    'vocabulary_in_context',
  ]);
  assert.equal(
    qualityProblem(q({questionType: 'speaker_attitude'}), PASSAGE, '1'),
    'type speaker_attitude does not fit level 1'
  );
  assert.equal(
    qualityProblem(q({questionType: 'detail'}), PASSAGE, '3'),
    'type detail does not fit level 3'
  );
});

test('a good item passes; weak items are rejected with a reason', () => {
  assert.equal(qualityProblem(q(), PASSAGE, '2'), null);
  assert.match(qualityProblem(q({options: ['A plan', 'B', 'C', 'All of the above']}), PASSAGE, '2') ?? '', /catch-all/);
  assert.match(
    qualityProblem(
      q({
        options: [
          'A plan approved by the council to reduce traffic in the city centre from March',
          'Bus',
          'Car',
          'Bike',
        ],
      }),
      PASSAGE,
      '2'
    ) ?? '',
    /length/
  );
  assert.match(
    qualityProblem(
      q({
        options: ['A plan to reduce traffic', 'A plan to reduce the traffic', 'Higher bus fares', 'A ban on bicycles'],
      }),
      PASSAGE,
      '2'
    ) ?? '',
    /repeats the key/
  );
  assert.match(qualityProblem(q({question: '¿Qué aprobó el ayuntamiento?'}), PASSAGE, '2') ?? '', /English/);
});

test('a vocabulary item must quote a word that is in the passage', () => {
  const vocab = (stem: string, term = 'medida') =>
    q({
      question: stem,
      questionType: 'vocabulary_in_context',
      options: ['measure', 'meeting', 'mayor', 'map'],
      targetVocabulary: [{term, english: 'measure'}],
    });
  assert.equal(qualityProblem(vocab('In the passage, "medida" most nearly means'), PASSAGE, '2'), null);
  assert.match(qualityProblem(vocab('What does the key term mean?'), PASSAGE, '2') ?? '', /word from the passage/);
  assert.match(
    qualityProblem(vocab('In the passage, "palabra" most nearly means', 'palabra'), PASSAGE, '2') ?? '',
    /word from the passage/
  );
});

test('the final set covers as many question types as possible, in passage order', () => {
  const qs = [
    q({id: 'a', questionType: 'detail'}),
    q({id: 'b', questionType: 'detail'}),
    q({id: 'c', questionType: 'main_idea'}),
    q({id: 'd', questionType: 'inference'}),
  ];
  assert.deepEqual(
    pickDiverse(qs, 3).map((x) => x.id),
    ['a', 'c', 'd']
  );
  assert.deepEqual(
    pickDiverse(qs, 4).map((x) => x.id),
    ['a', 'b', 'c', 'd']
  );
});

test('the answer check keeps only items whose key a second model picks with no other defensible choice', async () => {
  const qs = [q({id: 'ok'}), q({id: 'wrong-key'}), q({id: 'two-answers'}), q({id: 'unanswered'})];
  const calls: {emptyMessage: string; bestEffort?: boolean; attemptTimeoutMs: number}[] = [];
  const generate: GenerateStructured = async (req) => {
    calls.push({
      emptyMessage: req.emptyMessage,
      bestEffort: req.bestEffort,
      attemptTimeoutMs: req.budget.attemptTimeoutMs,
    });
    return {
      answers: [
        {question: 1, answer: 'A', alsoDefensible: []},
        {question: 2, answer: 'B', alsoDefensible: []},
        {question: 3, answer: 'A', alsoDefensible: ['C']},
      ],
    };
  };
  const res = await verifyAnswers(qs, PASSAGE, generate);
  assert.deepEqual(
    res.kept.map((x) => x.id),
    ['ok']
  );
  assert.equal(res.verified, true);
  assert.equal(typeof res.durationMs, 'number');
  assert.deepEqual(calls, [{emptyMessage: DLPT_VERIFY_EMPTY_MESSAGE, bestEffort: true, attemptTimeoutMs: 9_000}]);

  // An outage of the check keeps the items that passed the other checks, and says so.
  const down = await verifyAnswers(qs, PASSAGE, async () => {
    throw new Error('503');
  });
  assert.equal(down.verified, false);
  assert.equal(down.kept.length, 4);
  assert.equal(typeof down.durationMs, 'number');
});
