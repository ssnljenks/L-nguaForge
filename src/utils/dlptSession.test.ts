import assert from 'node:assert/strict';
import test from 'node:test';
import type {BriefIlrLevel, DlptPassagePayload, DlptPoolItem} from '../types.ts';
import {
  canAdvance,
  canAnswer,
  canGoBack,
  classifyPassageFailure,
  createDlptSession,
  type DlptSessionState,
  dlptSessionReducer,
  loadPassageWithRetry,
  MAX_UNAVAILABLE_STREAK,
  nextAdaptiveLevel,
  nextBackgroundTarget,
  passageFailureResponse,
  pickClosestItem,
  plannedPassageCount,
  predictNextAdaptiveTarget,
  questionsForLevel,
  questionsForPassage,
  selectFixedLineup,
  splitIntoSpeechChunks,
  timeBudgetSeconds,
  unansweredSummary,
} from './dlptSession.ts';

function item(id: string, ilrLevel: BriefIlrLevel, publishedAt = '2026-11-30T10:00:00Z'): DlptPoolItem {
  return {
    id,
    title: `Title ${id}`,
    sourceName: 'Test feed',
    sourceUrl: `https://example.org/${id}`,
    sourceKind: 'feed',
    language: 'es',
    dialectId: 'neutral_latam',
    ilrLevel,
    topic: 'society',
    publishedAt,
    orientationLine: 'This passage is from a news report.',
  };
}

function payload(entryId: string, n: number, level: BriefIlrLevel = '2'): DlptPassagePayload {
  return {
    passage: {
      id: entryId,
      title: 't',
      sourceName: 'Test feed',
      sourceUrl: 'https://example.org',
      sourceKind: 'feed',
      passageSource: 'rss',
      language: 'es',
      dialectId: 'neutral_latam',
      ilrLevel: level,
      targetLevel: level,
      topic: 'society',
      orientationLine: 'o',
      text: 'Texto de prueba.',
      words: 3,
    },
    questions: Array.from({length: n}, (_, i) => ({
      id: `${entryId}-q${i + 1}`,
      question: `Q${i + 1}`,
      options: ['a', 'b', 'c', 'd'],
      correctIndex: 0,
      explanation: 'because',
    })),
  };
}

const POOL = [item('a1', '1'), item('b2', '2'), item('c2', '2'), item('d2p', '2+'), item('e3', '3'), item('f1p', '1+')];

/** Loads every lineup entry with `n` questions. */
function loadAll(s: DlptSessionState, n = 2): DlptSessionState {
  return s.lineup.reduce(
    (acc, e) => dlptSessionReducer(acc, {type: 'loaded', id: e.item.id, payload: payload(e.item.id, n)}),
    s
  );
}

test('questions per passage grow with level, cap Level 3 at 3, and scale with passage length', () => {
  assert.equal(questionsForLevel('1', 'reading', 'es'), 1);
  assert.equal(questionsForLevel('2', 'reading', 'es'), 2);
  assert.equal(questionsForLevel('3', 'reading', 'es'), 3);
  assert.equal(questionsForLevel('3+', 'reading', 'es'), 3);
  assert.equal(questionsForLevel('3', 'reading', 'pt'), 3);
  assert.equal(questionsForLevel('3', 'listening', 'es'), 3);
  assert.equal(questionsForLevel('3', 'listening', 'pt'), 2);

  // Single-paragraph passages are capped at 2 questions even at Level 2+ / 3.
  const onePara = 'palabra '.repeat(140).trim() + '.';
  assert.equal(questionsForPassage('2', 'reading', 'es', onePara), 2);
  assert.equal(questionsForPassage('2+', 'reading', 'es', onePara), 2);
  assert.equal(questionsForPassage('3', 'reading', 'es', onePara), 2);

  // Multi-paragraph Level 3 reading passages get at most 3 questions (never 4).
  const threeParas = [
    'uno '.repeat(80).trim() + '.',
    'dos '.repeat(80).trim() + '.',
    'tres '.repeat(80).trim() + '.',
  ].join('\n\n');
  assert.equal(questionsForPassage('3', 'reading', 'es', threeParas), 3);
  assert.equal(questionsForPassage('3', 'reading', 'pt', threeParas), 3);
  assert.equal(questionsForPassage('1', 'reading', 'es', 'Aviso corto del mercado municipal hoy.'), 1);
});

test('set length: short 3, mini 8, full length reaches the real question count', () => {
  assert.equal(plannedPassageCount('short', '2', 'reading', 'es'), 3);
  assert.equal(plannedPassageCount('mini', '2', 'reading', 'es'), 8);
  assert.equal(plannedPassageCount('full', '2', 'reading', 'es'), 18); // 35 questions, 2 per passage
  assert.equal(plannedPassageCount('full', '3', 'listening', 'pt'), 30); // 60 questions, 2 per passage
});

test('the timer is the set’s share of the 3-hour limit', () => {
  assert.equal(timeBudgetSeconds(60, 'reading', 'pt'), 180 * 60);
  assert.equal(timeBudgetSeconds(6, 'reading', 'pt'), 18 * 60);
  assert.equal(timeBudgetSeconds(1, 'listening', 'pt'), 3 * 60); // floor of 3 minutes
});

test('passages closest to the level are picked; fixed lineups run easiest first', () => {
  assert.equal(pickClosestItem(POOL, new Set(), '2+')?.id, 'd2p');
  assert.equal(pickClosestItem(POOL, new Set(['d2p']), '2+')?.id, 'b2');
  assert.equal(pickClosestItem([], new Set(), '2'), null);
  const lineup = selectFixedLineup(POOL, '2', 4);
  assert.deepEqual(
    lineup.map((i) => i.id),
    ['f1p', 'b2', 'c2', 'd2p']
  );
});

test('adaptive steps stay within levels 1 to 3', () => {
  assert.equal(nextAdaptiveLevel('3', 3, 3), '3');
  assert.equal(nextAdaptiveLevel('2', 2, 2), '2+');
  assert.equal(nextAdaptiveLevel('1', 0, 2), '1');
  assert.equal(nextAdaptiveLevel('2', 0, 2), '1+');
});

test('speech chunks keep whole sentences under the size limit', () => {
  const text = 'Primera frase corta. Segunda frase un poco más larga que la primera. ¿Tercera? Sí.';
  assert.deepEqual(splitIntoSpeechChunks(text, 1100), [text]);
  const chunks = splitIntoSpeechChunks(text, 40);
  assert.ok(chunks.length >= 3);
  for (const c of chunks) assert.ok(c.length <= 40, c);
  assert.equal(chunks.join(' '), text);
  const long = 'palabra '.repeat(300).trim() + '.';
  for (const c of splitIntoSpeechChunks(long, 200)) assert.ok(c.length <= 200);
});

test('Spanish Test-like (CA): adaptive, Next only when every question is answered, never Back', () => {
  let s = createDlptSession({
    language: 'es',
    skill: 'reading',
    mode: 'test',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL,
  });
  assert.equal(s.lineup.length, 1, 'adaptive sets choose one passage at a time');
  assert.equal(s.lineup[0].item.ilrLevel, '2');
  s = loadAll(s, 2);
  assert.equal(canAdvance(s), false);
  s = dlptSessionReducer(s, {type: 'answer', questionId: `${s.lineup[0].item.id}-q1`, choice: 0});
  assert.equal(canAdvance(s), false);
  s = dlptSessionReducer(s, {type: 'answer', questionId: `${s.lineup[0].item.id}-q2`, choice: 0});
  assert.equal(canAdvance(s), true);
  // Answers can still be changed on the current page, as on the real screen.
  assert.equal(canAnswer(s, `${s.lineup[0].item.id}-q1`), true);
  s = dlptSessionReducer(s, {type: 'next'});
  assert.equal(s.index, 1);
  assert.equal(s.lineup[1].targetLevel, '2+', 'all correct steps up');
  assert.equal(canGoBack(s), false);
  assert.equal(dlptSessionReducer(s, {type: 'back'}), s);
  assert.equal(dlptSessionReducer(s, {type: 'review'}), s, 'no review on the CA');
  // Previous answers are locked.
  assert.equal(canAnswer(s, `${s.lineup[0].item.id}-q1`), false);
});

test('Portuguese Test-like (Lower-Range): skip, flag, Back in reading, end review, jump and return', () => {
  let s = createDlptSession({
    language: 'pt',
    skill: 'reading',
    mode: 'test',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL,
  });
  s = loadAll(s, 2);
  assert.equal(s.lineup.length, 3);
  assert.equal(canAdvance(s), true, 'Lower-Range allows moving on with blanks');
  s = dlptSessionReducer(s, {type: 'flag', id: s.lineup[0].item.id, flagged: true});
  assert.equal(s.flagged[s.lineup[0].item.id], true);
  s = dlptSessionReducer(s, {type: 'next'});
  assert.equal(canGoBack(s), true);
  s = dlptSessionReducer(s, {type: 'next'});
  s = dlptSessionReducer(s, {type: 'next'});
  assert.equal(s.stage, 'review');
  assert.equal(unansweredSummary(s).total, 6);
  s = dlptSessionReducer(s, {type: 'jump', index: 0});
  assert.equal(s.stage, 'running');
  assert.equal(s.index, 0);
  s = dlptSessionReducer(s, {type: 'answer', questionId: `${s.lineup[0].item.id}-q1`, choice: 2});
  s = dlptSessionReducer(s, {type: 'next'});
  assert.equal(s.stage, 'review', 'Next from a jumped-to passage returns to the review');
  assert.equal(unansweredSummary(s).total, 5);
  s = dlptSessionReducer(s, {type: 'submit'});
  assert.equal(s.stage, 'finished');
});

test('Portuguese listening Test-like: no Back during the set, Next waits for both plays', () => {
  let s = createDlptSession({
    language: 'pt',
    skill: 'listening',
    mode: 'test',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL,
  });
  s = loadAll(s, 2);
  assert.equal(canAdvance(s), false, 'audio has not played');
  s = dlptSessionReducer(s, {type: 'audioDone', id: s.lineup[0].item.id});
  assert.equal(canAdvance(s), true);
  s = dlptSessionReducer(s, {type: 'next'});
  assert.equal(canGoBack(s), false);
});

test('Practice: an answer is locked once checked; Back allowed; time-up does not end the set', () => {
  let s = createDlptSession({
    language: 'es',
    skill: 'reading',
    mode: 'practice',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL,
  });
  s = loadAll(s, 2);
  const q1 = `${s.lineup[0].item.id}-q1`;
  s = dlptSessionReducer(s, {type: 'answer', questionId: q1, choice: 1});
  assert.equal(dlptSessionReducer(s, {type: 'answer', questionId: q1, choice: 0}).answers[q1], 1);
  s = dlptSessionReducer(s, {type: 'next'});
  assert.equal(canGoBack(s), true);
  assert.equal(dlptSessionReducer(s, {type: 'timeUp'}).stage, 'running');
});

test('Test-like time-up ends the set; a passage that fails is replaced, or the set shortens', () => {
  let s = createDlptSession({
    language: 'pt',
    skill: 'reading',
    mode: 'test',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL.slice(0, 4),
  });
  assert.equal(dlptSessionReducer(s, {type: 'timeUp'}).endedEarly, 'time_up');
  const first = s.lineup[0].item.id;
  s = dlptSessionReducer(s, {type: 'drop', id: first});
  assert.notEqual(s.lineup[0].item.id, first);
  assert.equal(s.lineup.length, 3);
  s = dlptSessionReducer(s, {type: 'drop', id: s.lineup[0].item.id});
  assert.equal(s.lineup.length, 2, 'no replacement left: the set gets shorter');
  assert.equal(s.endedEarly, 'pool_exhausted');
});

test('an empty pool finishes at once and says why', () => {
  const s = createDlptSession({
    language: 'es',
    skill: 'reading',
    mode: 'practice',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: [],
  });
  assert.equal(s.stage, 'finished');
  assert.equal(s.endedEarly, 'pool_exhausted');
});

test('a pool smaller than the chosen set length starts shortened without blocking', () => {
  const s = createDlptSession({
    language: 'es',
    skill: 'reading',
    mode: 'practice',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL.slice(0, 2),
  });
  assert.equal(s.stage, 'running');
  assert.equal(s.intended, 3);
  assert.equal(s.planned, 2);
  assert.equal(s.endedEarly, 'pool_exhausted');
});

test('dropping a background next passage with no replacement shortens the set without interrupting the current passage', () => {
  let s = createDlptSession({
    language: 'es',
    skill: 'reading',
    mode: 'practice',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL.slice(0, 2),
  });
  s = dlptSessionReducer(s, {type: 'loaded', id: s.lineup[0].item.id, payload: payload(s.lineup[0].item.id, 2)});
  // Learner is still on passage 0; passage 1 fails in the background and has no replacement left.
  s = dlptSessionReducer(s, {type: 'drop', id: s.lineup[1].item.id});
  assert.equal(s.stage, 'running', 'must not yank learner off passage 1');
  assert.equal(s.index, 0);
  assert.equal(s.planned, 1);
  assert.equal(s.lineup.length, 1);
  assert.equal(s.endedEarly, 'pool_exhausted');
});

test('background preparation targets the next lineup passage in fixed sets and predicts the next adaptive passage once answered', () => {
  // Fixed lineup: waits until current passage loads, then targets index + 1.
  let fixed = createDlptSession({
    language: 'es',
    skill: 'reading',
    mode: 'practice',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL,
  });
  assert.equal(nextBackgroundTarget(fixed), null, 'does not compete while current passage is still loading');
  fixed = dlptSessionReducer(fixed, {
    type: 'loaded',
    id: fixed.lineup[0].item.id,
    payload: payload(fixed.lineup[0].item.id, 2),
  });
  const bgFixed = nextBackgroundTarget(fixed);
  assert.ok(bgFixed && bgFixed.kind === 'lineup' && bgFixed.index === 1);
  assert.equal(bgFixed.item.id, fixed.lineup[1].item.id);

  // Adaptive lineup (Spanish Test-like): predicts exact next item once all questions on current passage are answered.
  let adaptive = createDlptSession({
    language: 'es',
    skill: 'reading',
    mode: 'test',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL,
  });
  adaptive = dlptSessionReducer(adaptive, {
    type: 'loaded',
    id: adaptive.lineup[0].item.id,
    payload: payload(adaptive.lineup[0].item.id, 2),
  });
  assert.equal(predictNextAdaptiveTarget(adaptive), null, 'waits until current passage questions are answered');
  adaptive = dlptSessionReducer(adaptive, {type: 'answer', questionId: `${adaptive.lineup[0].item.id}-q1`, choice: 0});
  adaptive = dlptSessionReducer(adaptive, {type: 'answer', questionId: `${adaptive.lineup[0].item.id}-q2`, choice: 0});
  const bgAdaptive = nextBackgroundTarget(adaptive);
  assert.ok(bgAdaptive && bgAdaptive.kind === 'adaptive');
  assert.equal(bgAdaptive.targetLevel, '2+');
  assert.equal(bgAdaptive.item.id, 'd2p');

  // Discarding a failed background adaptive candidate moves to the next closest unused item cleanly.
  adaptive = dlptSessionReducer(adaptive, {type: 'discardCandidate', id: 'd2p'});
  const afterDiscard = nextBackgroundTarget(adaptive);
  assert.ok(afterDiscard && afterDiscard.kind === 'adaptive');
  assert.notEqual(afterDiscard.item.id, 'd2p');
});

test('failure classification and loadPassageWithRetry: retry once on transient errors, replace immediately on 422/slow timeout', async () => {
  assert.equal(classifyPassageFailure({status: 429}), 'rate_limited');
  assert.equal(classifyPassageFailure({status: 422, code: 'passage_too_short'}), 'replace_immediately');
  assert.equal(classifyPassageFailure({status: 404}), 'replace_immediately');
  assert.equal(classifyPassageFailure({status: 504}, 25_000), 'replace_immediately');
  assert.equal(classifyPassageFailure({status: 504}, 1_000), 'retry_then_replace');
  assert.equal(classifyPassageFailure(new Error('network blip'), 200), 'retry_then_replace');

  const noSleep = async () => {};

  // Transient error recovers on the single automatic retry.
  let calls = 0;
  const recovered = await loadPassageWithRetry(
    async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('The AI took too long to respond.'), {status: 504});
      return payload('p1', 2);
    },
    {retryDelayMs: 0, sleep: noSleep}
  );
  assert.equal(recovered.ok, true);
  assert.equal(recovered.attempts, 2);

  // Two transient errors fall back to silent replacement.
  let failCalls = 0;
  const exhausted = await loadPassageWithRetry(
    async () => {
      failCalls += 1;
      throw Object.assign(new Error('The AI took too long to respond.'), {status: 504});
    },
    {retryDelayMs: 0, sleep: noSleep}
  );
  assert.equal(exhausted.ok, false);
  if (!exhausted.ok) assert.equal(exhausted.kind, 'replace');
  assert.equal(exhausted.attempts, 2);
  assert.equal(failCalls, 2);

  // 422 too short does not waste a retry; it immediately requests replacement.
  let shortCalls = 0;
  const shortRes = await loadPassageWithRetry(
    async () => {
      shortCalls += 1;
      throw Object.assign(new Error('Too short'), {status: 422, code: 'passage_too_short'});
    },
    {retryDelayMs: 0, sleep: noSleep}
  );
  assert.equal(shortRes.ok, false);
  if (!shortRes.ok) assert.equal(shortRes.kind, 'replace');
  assert.equal(shortCalls, 1);

  // 429 rate limit stops immediately without burning through the pool.
  const limited = await loadPassageWithRetry(
    async () => {
      throw Object.assign(new Error('Rate limit'), {status: 429});
    },
    {retryDelayMs: 0, sleep: noSleep}
  );
  assert.equal(limited.ok, false);
  if (!limited.ok) assert.equal(limited.kind, 'rate_limited');
});

test('an outage stops after MAX_UNAVAILABLE_STREAK passages instead of walking the whole pool; too-short passages still swap', async () => {
  const noSleep = async () => {};
  const outage = await loadPassageWithRetry(
    async () => {
      throw Object.assign(new Error('The AI took too long to respond.'), {status: 504});
    },
    {retryDelayMs: 0, sleep: noSleep}
  );
  const offline = await loadPassageWithRetry(
    async () => {
      throw new Error('You are offline.');
    },
    {retryDelayMs: 0, sleep: noSleep}
  );
  const tooShort = await loadPassageWithRetry(
    async () => {
      throw Object.assign(new Error('Too short'), {status: 422, code: 'passage_too_short'});
    },
    {retryDelayMs: 0, sleep: noSleep}
  );
  assert.ok(!outage.ok && !offline.ok && !tooShort.ok);
  if (outage.ok || offline.ok || tooShort.ok) return;
  assert.equal(outage.permanent, false);
  assert.equal(offline.permanent, false);
  assert.equal(tooShort.permanent, true);

  // Walk a 40-passage pool through an outage: only MAX_UNAVAILABLE_STREAK passages are tried before stopping.
  let streak = 0;
  let replaced = 0;
  let stopped = false;
  for (let i = 0; i < 40 && !stopped; i++) {
    const r = passageFailureResponse(i % 2 ? offline : outage, streak);
    streak = r.streak;
    if (r.action === 'replace') replaced += 1;
    else stopped = true;
  }
  assert.equal(stopped, true);
  assert.equal(replaced + 1, MAX_UNAVAILABLE_STREAK);

  // Too-short passages never count toward the streak: a long run of them is still swapped silently.
  streak = 0;
  for (let i = 0; i < 10; i++) {
    const r = passageFailureResponse(tooShort, streak);
    assert.equal(r.action, 'replace');
    streak = r.streak;
  }
  assert.equal(streak, 0);

  // Rate limits never swap passages.
  assert.equal(passageFailureResponse({...outage, kind: 'rate_limited'}, 0).action, 'stop');
});
