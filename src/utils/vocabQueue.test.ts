import assert from 'node:assert/strict';
import test from 'node:test';
import type {VocabItem} from '../types.ts';
import {reviewVocabCardWithFsrs} from './vocabFsrs.ts';
import {
  advanceCustomStudyQueue,
  buildCustomStudyDeck,
  computeStudyProgressPct,
  formatCardContextMeta,
  getDueQueueItems,
  getNextScheduledDue,
  nextCardFlipState,
  orderDueQueueWithDeferred,
  shouldFlipOnCardClick,
  shouldShowRecallMatch,
} from './vocabQueue.ts';

const NOW_MS = Date.parse('2026-12-01T14:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

function makeItem(overrides: Partial<VocabItem> & {id: string; term: string}): VocabItem {
  return {
    englishConcept: 'concept',
    contextSentence: 'Context sentence.',
    registerTag: 'Formal',
    category: 'High-Register Connectors',
    language: 'es',
    dialect: 'neutral_latam',
    createdAt: '2026-11-20T12:00:00.000Z',
    mastery: 'new',
    reviewCount: 0,
    ...overrides,
  };
}

test('getDueQueueItems excludes future-scheduled cards and orders due cards earliest first', () => {
  const overdue = makeItem({
    id: 'v-overdue',
    term: 'sin embargo',
    fsrs: {
      dueAt: new Date(NOW_MS - 2 * DAY_MS).toISOString(),
      stability: 3,
      difficulty: 5,
      scheduledDays: 2,
      learningStep: 0,
      reps: 1,
      lapses: 0,
      lastReviewAt: '2026-11-28T12:00:00.000Z',
      state: 'review',
    },
  });
  const dueSoon = makeItem({
    id: 'v-due-soon',
    term: 'no obstante',
    fsrs: {
      dueAt: new Date(NOW_MS + 10 * 60 * 1000).toISOString(),
      stability: 1,
      difficulty: 5,
      scheduledDays: 0,
      learningStep: 1,
      reps: 1,
      lapses: 0,
      lastReviewAt: '2026-11-28T12:00:00.000Z',
      state: 'learning',
    },
  });
  const futureCard = makeItem({
    id: 'v-future',
    term: 'por consiguiente',
    fsrs: {
      dueAt: new Date(NOW_MS + 3 * DAY_MS).toISOString(),
      stability: 5,
      difficulty: 4,
      scheduledDays: 3,
      learningStep: 0,
      reps: 2,
      lapses: 0,
      lastReviewAt: '2026-11-28T12:00:00.000Z',
      state: 'review',
    },
  });
  const ptItem = makeItem({
    id: 'v-pt',
    term: 'contudo',
    language: 'pt',
    dialect: 'br_standard',
  });

  const due = getDueQueueItems([futureCard, dueSoon, overdue, ptItem], 'es', 'all', '', NOW_MS);
  assert.deepEqual(
    due.map((i) => i.id),
    ['v-overdue', 'v-due-soon']
  );
});

test('grading a card Easy with FSRS immediately removes it from getDueQueueItems', () => {
  const card = makeItem({id: 'v-1', term: 'en la medida en que'});
  assert.equal(getDueQueueItems([card], 'es', 'all', '', NOW_MS).length, 1);

  const graded = reviewVocabCardWithFsrs(card, 'easy', NOW_MS);
  assert.equal(getDueQueueItems([graded], 'es', 'all', '', NOW_MS).length, 0);

  const next = getNextScheduledDue([graded], 'es', NOW_MS);
  assert.ok(next, 'expected a scheduled future review');
  assert.equal(next.item.id, 'v-1');
  assert.ok(next.daysAhead >= 1);
  assert.match(next.label, /^(tomorrow|in \d+ days)$/);
});

test('orderDueQueueWithDeferred moves recently graded same-day cards to the back', () => {
  const a = makeItem({id: 'a', term: 'uno'});
  const b = makeItem({id: 'b', term: 'dos'});
  const c = makeItem({id: 'c', term: 'tres'});

  assert.deepEqual(
    orderDueQueueWithDeferred([a, b, c], ['a']).map((i) => i.id),
    ['b', 'c', 'a']
  );
  assert.deepEqual(
    orderDueQueueWithDeferred([a, b, c], ['b', 'a']).map((i) => i.id),
    ['c', 'b', 'a']
  );
  // Single remaining card stays available.
  assert.deepEqual(
    orderDueQueueWithDeferred([a], ['a']).map((i) => i.id),
    ['a']
  );
});

test('getNextScheduledDue reports tomorrow, in N days, or null when nothing is scheduled ahead', () => {
  const dueNow = makeItem({id: 'due', term: 'ahora'});
  assert.equal(getNextScheduledDue([dueNow], 'es', NOW_MS), null);

  const inThreeDays = makeItem({
    id: 'three',
    term: 'tres',
    fsrs: {
      dueAt: new Date(NOW_MS + 3 * DAY_MS).toISOString(),
      stability: 3,
      difficulty: 5,
      scheduledDays: 3,
      learningStep: 0,
      reps: 1,
      lapses: 0,
      lastReviewAt: '2026-11-28T12:00:00.000Z',
      state: 'review',
    },
  });
  const tomorrow = makeItem({
    id: 'one',
    term: 'mañana',
    fsrs: {
      dueAt: new Date(NOW_MS + 1 * DAY_MS).toISOString(),
      stability: 1,
      difficulty: 5,
      scheduledDays: 1,
      learningStep: 0,
      reps: 1,
      lapses: 0,
      lastReviewAt: '2026-11-28T12:00:00.000Z',
      state: 'review',
    },
  });

  const soonest = getNextScheduledDue([dueNow, inThreeDays, tomorrow], 'es', NOW_MS);
  assert.ok(soonest);
  assert.equal(soonest.item.id, 'one');
  assert.equal(soonest.label, 'tomorrow');

  const later = getNextScheduledDue([dueNow, inThreeDays], 'es', NOW_MS);
  assert.ok(later);
  assert.equal(later.item.id, 'three');
  assert.equal(later.label, 'in 3 days');
});

test('buildCustomStudyDeck supports category filtering with limit, workFocus gating, and manual selection', () => {
  const items: VocabItem[] = [
    makeItem({id: '1', term: 'uno', category: 'High-Register Connectors'}),
    makeItem({id: '2', term: 'dos', category: 'Regional Idioms'}),
    makeItem({id: '3', term: 'tres', category: 'Operational/Military Terms'}),
    makeItem({id: '4', term: 'cuatro', category: 'False Friends'}),
    makeItem({id: '5', term: 'cinco', language: 'pt', dialect: 'br_standard'}),
  ];

  // Category mode with workFocus=false ignores Operational/Military Terms filter and falls back to all ES items.
  const allFallback = buildCustomStudyDeck(
    items,
    'es',
    {source: 'categories', categories: ['Operational/Military Terms'], workFocus: false},
    NOW_MS
  );
  assert.equal(allFallback.length, 4);

  // Category mode with workFocus=true filters cleanly to military terms.
  const milOnly = buildCustomStudyDeck(
    items,
    'es',
    {source: 'categories', categories: ['Operational/Military Terms'], workFocus: true},
    NOW_MS
  );
  assert.deepEqual(
    milOnly.map((i) => i.id),
    ['3']
  );

  // Limit trims the deck size.
  const limited = buildCustomStudyDeck(
    items,
    'es',
    {source: 'categories', categories: [], limit: 2, workFocus: false},
    NOW_MS
  );
  assert.equal(limited.length, 2);

  // Manual pick includes only the chosen Spanish IDs.
  const manual = buildCustomStudyDeck(
    items,
    'es',
    {source: 'manual', selectedIds: ['2', '4', '5'], workFocus: false},
    NOW_MS
  );
  assert.deepEqual(manual.map((i) => i.id).sort(), ['2', '4']);
});

test('advanceCustomStudyQueue finishes finite decks on Hard/Good/Easy and repeats on Again', () => {
  const queue = ['a', 'b', 'c'];
  assert.deepEqual(advanceCustomStudyQueue(queue, 'again'), ['b', 'c', 'a']);
  assert.deepEqual(advanceCustomStudyQueue(queue, 'hard'), ['b', 'c']);
  assert.deepEqual(advanceCustomStudyQueue(queue, 'good'), ['b', 'c']);
  assert.deepEqual(advanceCustomStudyQueue(queue, 'easy'), ['b', 'c']);
  assert.deepEqual(advanceCustomStudyQueue(['only'], 'good'), []);
  assert.deepEqual(advanceCustomStudyQueue(['only'], 'again'), ['only']);
  assert.deepEqual(advanceCustomStudyQueue([], 'good'), []);
});

test('computeStudyProgressPct calculates smooth session progress and completes at 100%', () => {
  assert.equal(computeStudyProgressPct(0, 4), 0);
  assert.equal(computeStudyProgressPct(1, 3), 25);
  assert.equal(computeStudyProgressPct(2, 2), 50);
  assert.equal(computeStudyProgressPct(4, 0), 100);
  assert.equal(computeStudyProgressPct(0, 0), 100);
});

test('formatCardContextMeta joins non-empty unique metadata parts without redundant prefixes', () => {
  assert.equal(
    formatCardContextMeta({category: 'Regional Idioms', registerTag: 'Casual Local', regionTag: 'Rioplatense'}),
    'Regional Idioms · Casual Local · Rioplatense'
  );
  assert.equal(
    formatCardContextMeta({category: 'High-Register Connectors', registerTag: 'Formal', regionTag: ''}),
    'High-Register Connectors · Formal'
  );
  assert.equal(
    formatCardContextMeta({category: 'Regional Idioms', registerTag: 'regional idioms', regionTag: undefined}),
    'Regional Idioms'
  );
});

test('shouldShowRecallMatch hides score on classic flip and shows it only after typed or spoken recall', () => {
  assert.equal(shouldShowRecallMatch('', 0), false);
  assert.equal(shouldShowRecallMatch('   ', 0), false);
  assert.equal(shouldShowRecallMatch('re copado', null), false);
  assert.equal(shouldShowRecallMatch('re copado', 100), true);
  assert.equal(shouldShowRecallMatch('copado', 67), true);
});

test('nextCardFlipState rotates cleanly between front and back while preserving revealed status', () => {
  const initial = {isFlipped: false, hasRevealedOnce: false};
  const revealedByButton = nextCardFlipState(initial, 'reveal');
  assert.deepEqual(revealedByButton, {isFlipped: true, hasRevealedOnce: true});

  const flippedByTap = nextCardFlipState(initial, 'toggle');
  assert.deepEqual(flippedByTap, {isFlipped: true, hasRevealedOnce: true});

  const peekedFront = nextCardFlipState(flippedByTap, 'toggle');
  assert.deepEqual(peekedFront, {isFlipped: false, hasRevealedOnce: true});

  const flippedBackToAnswer = nextCardFlipState(peekedFront, 'toggle');
  assert.deepEqual(flippedBackToAnswer, {isFlipped: true, hasRevealedOnce: true});
});

test('shouldFlipOnCardClick blocks flips when interacting with buttons/inputs or selecting text', () => {
  assert.equal(shouldFlipOnCardClick({blockedByInteractive: false, hasTextSelection: false}), true);
  assert.equal(shouldFlipOnCardClick({blockedByInteractive: true, hasTextSelection: false}), false);
  assert.equal(shouldFlipOnCardClick({blockedByInteractive: false, hasTextSelection: true}), false);
  assert.equal(shouldFlipOnCardClick({blockedByInteractive: true, hasTextSelection: true}), false);
});

