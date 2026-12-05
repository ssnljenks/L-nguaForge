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
  nextAdaptiveLevel,
  nextBackgroundTarget,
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

test('drop protects answered passages by default, while force: true clears partial answers and swaps a fresh passage', () => {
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
  const p0 = s.lineup[0].item.id;
  const p1 = s.lineup[1].item.id;
  // Complete passage 0 and move to passage 1.
  s = dlptSessionReducer(s, {type: 'answer', questionId: `${p0}-q1`, choice: 0});
  s = dlptSessionReducer(s, {type: 'audioDone', id: p0});
  s = dlptSessionReducer(s, {type: 'next'});
  assert.equal(s.index, 1);

  // Answer Q1 and flag passage 1 before audio fails mid-passage.
  s = dlptSessionReducer(s, {type: 'answer', questionId: `${p1}-q1`, choice: 2});
  s = dlptSessionReducer(s, {type: 'flag', id: p1, flagged: true});

  // Automatic (non-forced) drop refuses to discard an answered passage.
  assert.equal(dlptSessionReducer(s, {type: 'drop', id: p1}), s);

  // Explicit user skip (force: true) clears passage 1's partial answer and flag, keeps passage 0's answer, and swaps.
  const skipped = dlptSessionReducer(s, {type: 'drop', id: p1, force: true});
  assert.notEqual(skipped.lineup[1].item.id, p1);
  assert.equal(skipped.lineup.length, 3);
  assert.ok(skipped.droppedIds.includes(p1));
  assert.equal(skipped.answers[`${p1}-q1`], undefined);
  assert.equal(skipped.flagged[p1], undefined);
  assert.equal(skipped.audioDone[p1], undefined);
  assert.equal(skipped.answers[`${p0}-q1`], 0, 'earlier passage answers stay intact');
  assert.equal(skipped.audioDone[p0], true);
});

test('forced skip with no unused replacement left clears partial answers and finishes/reviews cleanly when on the last passage', () => {
  let s = createDlptSession({
    language: 'es',
    skill: 'listening',
    mode: 'test',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL.slice(0, 2),
  });
  // Adaptive Spanish starts with 1 passage in lineup and 1 unused in pool.
  const p0 = s.lineup[0].item.id;
  s = dlptSessionReducer(s, {type: 'loaded', id: p0, payload: payload(p0, 2)});
  s = dlptSessionReducer(s, {type: 'answer', questionId: `${p0}-q1`, choice: 0});
  s = dlptSessionReducer(s, {type: 'answer', questionId: `${p0}-q2`, choice: 0});
  s = dlptSessionReducer(s, {type: 'audioDone', id: p0});
  s = dlptSessionReducer(s, {type: 'next'});
  assert.equal(s.index, 1);

  // Now on passage 2 of 2 with no unused passages left in pool; answer Q1 then force-skip.
  const p1 = s.lineup[1].item.id;
  s = dlptSessionReducer(s, {type: 'loaded', id: p1, payload: payload(p1, 2)});
  s = dlptSessionReducer(s, {type: 'answer', questionId: `${p1}-q1`, choice: 1});
  const afterSkip = dlptSessionReducer(s, {type: 'drop', id: p1, force: true});
  assert.equal(afterSkip.stage, 'finished');
  assert.equal(afterSkip.endedEarly, 'pool_exhausted');
  assert.equal(afterSkip.lineup.length, 1);
  assert.equal(afterSkip.answers[`${p1}-q1`], undefined);
  assert.equal(afterSkip.answers[`${p0}-q1`], 0);
  assert.equal(afterSkip.answers[`${p0}-q2`], 0);
});

test('Spanish Test-like listening: marking audioDone (Continue without audio) still requires all answers before Next', () => {
  let s = createDlptSession({
    language: 'es',
    skill: 'listening',
    mode: 'test',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL,
  });
  const p0 = s.lineup[0].item.id;
  s = dlptSessionReducer(s, {type: 'loaded', id: p0, payload: payload(p0, 2)});
  s = dlptSessionReducer(s, {type: 'answer', questionId: `${p0}-q1`, choice: 0});
  assert.equal(canAdvance(s), false);
  // Continue without audio marks audioDone, but CA still requires Q2 to be answered.
  s = dlptSessionReducer(s, {type: 'audioDone', id: p0});
  assert.equal(canAdvance(s), false);
  s = dlptSessionReducer(s, {type: 'answer', questionId: `${p0}-q2`, choice: 0});
  assert.equal(canAdvance(s), true);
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

test('background preparation targets the next lineup passage in fixed sets and stays off for Spanish adaptive sets', () => {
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

  // Adaptive lineup (Spanish Test-like): never preloads before Next is tapped, so changing an answer cannot fire speculative calls.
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
  assert.ok(predictNextAdaptiveTarget(adaptive));
  assert.equal(nextBackgroundTarget(adaptive), null);

  // Changing an answer in Spanish Test-like also stays free of background preloading.
  adaptive = dlptSessionReducer(adaptive, {type: 'answer', questionId: `${adaptive.lineup[0].item.id}-q2`, choice: 1});
  assert.equal(nextBackgroundTarget(adaptive), null);
});

test('outage loop protection: stops after 2 failed passages in a row with Try again, resets on Retry/Loaded, and still swaps 422 silently', () => {
  let s = createDlptSession({
    language: 'es',
    skill: 'reading',
    mode: 'practice',
    level: '2',
    length: 'short',
    topic: 'all',
    pool: POOL,
  });
  const firstId = s.lineup[0].item.id;
  // Too-short (422) swaps silently without tripping the outage counter.
  s = dlptSessionReducer(s, {type: 'drop', id: firstId});
  assert.notEqual(s.lineup[0].item.id, firstId);
  assert.equal(s.consecutiveOutageFailures, 0);

  // 1st outage failure swaps once to another passage in the pool.
  const secondId = s.lineup[0].item.id;
  s = dlptSessionReducer(s, {type: 'outageFailure', id: secondId, error: 'AI service down', isCurrent: true});
  const thirdId = s.lineup[0].item.id;
  assert.notEqual(thirdId, secondId);
  assert.equal(s.consecutiveOutageFailures, 1);
  assert.equal(s.lineup[0].error, undefined);

  // 2nd consecutive outage failure stops swapping, keeps the entry, pauses background prep, and shows Try again.
  s = dlptSessionReducer(s, {type: 'outageFailure', id: thirdId, error: 'AI service down', isCurrent: true});
  assert.equal(s.lineup[0].item.id, thirdId);
  assert.equal(s.consecutiveOutageFailures, 2);
  assert.equal(s.backgroundPrepPaused, true);
  assert.equal(s.lineup[0].error, 'AI service down');
  assert.equal(s.stage, 'running');

  // Clicking Try again resets the counter and allows background prep after recovery.
  s = dlptSessionReducer(s, {type: 'retry', id: thirdId});
  assert.equal(s.consecutiveOutageFailures, 0);
  assert.equal(s.backgroundPrepPaused, false);
  assert.equal(s.lineup[0].error, undefined);

  // Successful load clears any prior single outage failure count.
  s = dlptSessionReducer(s, {type: 'outageFailure', id: thirdId, error: 'blip', isCurrent: true});
  assert.equal(s.consecutiveOutageFailures, 1);
  const fourthId = s.lineup[0].item.id;
  s = dlptSessionReducer(s, {type: 'loaded', id: fourthId, payload: payload(fourthId, 2)});
  assert.equal(s.consecutiveOutageFailures, 0);
  assert.equal(s.backgroundPrepPaused, false);

  // Background (!isCurrent) outage pauses further background prep without discarding pool candidates.
  const bgTarget = nextBackgroundTarget(s);
  assert.ok(bgTarget && bgTarget.kind === 'lineup');
  const bgId = bgTarget.item.id;
  s = dlptSessionReducer(s, {type: 'outageFailure', id: bgId, error: 'AI busy', isCurrent: false});
  assert.equal(s.backgroundPrepPaused, true);
  assert.equal(nextBackgroundTarget(s), null);
  assert.equal(s.lineup[bgTarget.index].error, 'AI busy');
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

  // Two transient errors fall back to silent replacement flagged as an outage.
  let failCalls = 0;
  const exhausted = await loadPassageWithRetry(
    async () => {
      failCalls += 1;
      throw Object.assign(new Error('The AI took too long to respond.'), {status: 504});
    },
    {retryDelayMs: 0, sleep: noSleep}
  );
  assert.equal(exhausted.ok, false);
  if (!exhausted.ok) {
    assert.equal(exhausted.kind, 'replace');
    assert.equal(exhausted.isOutage, true);
  }
  assert.equal(exhausted.attempts, 2);
  assert.equal(failCalls, 2);

  // Slow >= 20s 504 skips the extra retry AND still reports isOutage: true so the outage counter advances.
  const slowTicks = [0, 25_000];
  let slowCalls = 0;
  const slowOutage = await loadPassageWithRetry(
    async () => {
      slowCalls += 1;
      throw Object.assign(new Error('Timed out'), {status: 504});
    },
    {retryDelayMs: 0, sleep: noSleep, now: () => slowTicks.shift() ?? 25_000}
  );
  assert.equal(slowOutage.ok, false);
  assert.equal(slowCalls, 1);
  if (!slowOutage.ok) assert.equal(slowOutage.isOutage, true);

  // 422 too short does not waste a retry; it immediately requests silent replacement with isOutage: false.
  let shortCalls = 0;
  const shortRes = await loadPassageWithRetry(
    async () => {
      shortCalls += 1;
      throw Object.assign(new Error('Too short'), {status: 422, code: 'passage_too_short'});
    },
    {retryDelayMs: 0, sleep: noSleep}
  );
  assert.equal(shortRes.ok, false);
  if (!shortRes.ok) {
    assert.equal(shortRes.kind, 'replace');
    assert.equal(shortRes.isOutage, false);
  }
  assert.equal(shortCalls, 1);

  // 429 rate limit stops immediately without burning through the pool.
  const limited = await loadPassageWithRetry(
    async () => {
      throw Object.assign(new Error('Rate limit'), {status: 429});
    },
    {retryDelayMs: 0, sleep: noSleep}
  );
  assert.equal(limited.ok, false);
  if (!limited.ok) {
    assert.equal(limited.kind, 'rate_limited');
    assert.equal(limited.isOutage, true);
  }
});

test('pickClosestItem: reviewed library clips prepared for the level come first; unprepared ones are never picked', () => {
  const lib = (id: string, preparedLevels: DlptPoolItem['preparedLevels']): DlptPoolItem => ({
    ...item(id, '3', '2026-01-01T00:00:00Z'),
    sourceKind: 'audio_library',
    hasRealAudio: true,
    audioOrigin: 'library_audio',
    preparedLevels,
  });
  const pool = [item('feed-2', '2'), lib('lib-3', ['3']), lib('lib-2', ['2'])];
  // At level 2 the clip with approved level-2 questions beats an exact-level feed passage.
  assert.equal(pickClosestItem(pool, new Set(), '2')?.id, 'lib-2');
  // The level-3 clip has no level-2 questions, so it is skipped even when nothing else is left.
  assert.equal(pickClosestItem(pool, new Set(['lib-2']), '2')?.id, 'feed-2');
  assert.equal(pickClosestItem(pool, new Set(['lib-2', 'feed-2']), '2'), null);
  assert.equal(pickClosestItem(pool, new Set(), '3')?.id, 'lib-3');
  // A library clip saved offline keeps the level its saved questions were approved for.
  assert.equal(pickClosestItem([lib('lib-x', undefined)], new Set(), '3'), null);
});
