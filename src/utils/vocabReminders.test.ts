import assert from 'node:assert/strict';
import test from 'node:test';
import type {VocabItem} from '../types.ts';
import {
  BROWSER_NOTIFICATION_COOLDOWN_MS,
  buildBrowserNotificationPayload,
  clearVocabReminderSnooze,
  DEFAULT_VOCAB_REMINDER_PREFS,
  formatOverdueAge,
  getOverdueVocabCards,
  getOverdueVocabSummary,
  isVocabCardOverdue,
  isVocabReminderSnoozed,
  NEW_CARD_OVERDUE_GRACE_MS,
  recordBrowserVocabNotification,
  sanitizeVocabReminderPrefs,
  shouldFireBrowserVocabNotification,
  snoozeVocabReminder,
} from './vocabReminders.ts';

const NOW = Date.parse('2026-11-29T18:00:00.000Z');
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function makeItem(overrides: Partial<VocabItem> = {}): VocabItem {
  return {
    id: 'v-1',
    term: 'no obstante',
    englishConcept: 'nevertheless',
    contextSentence: 'No obstante, seguimos.',
    registerTag: 'Formal',
    category: 'High-Register Connectors',
    language: 'es',
    dialect: 'neutral_latam',
    createdAt: new Date(NOW - 3 * DAY).toISOString(),
    mastery: 'practicing',
    reviewCount: 1,
    fsrs: {
      dueAt: new Date(NOW - 2 * HOUR).toISOString(),
      lastReviewAt: new Date(NOW - DAY).toISOString(),
      stability: 1.5,
      difficulty: 5,
      scheduledDays: 1,
      learningStep: 0,
      reps: 1,
      lapses: 0,
      state: 'review',
    },
    ...overrides,
  };
}

test('isVocabCardOverdue applies immediate check to scheduled cards and 5-minute grace to new cards', () => {
  const freshNew = makeItem({
    id: 'fresh-new',
    mastery: 'new',
    reviewCount: 0,
    fsrs: {
      dueAt: new Date(NOW - 30_000).toISOString(),
      lastReviewAt: null,
      stability: 0,
      difficulty: 0,
      scheduledDays: 0,
      learningStep: 0,
      reps: 0,
      lapses: 0,
      state: 'new',
    },
  });
  assert.equal(isVocabCardOverdue(freshNew, NOW), false);

  const agedNew = makeItem({
    id: 'aged-new',
    mastery: 'new',
    reviewCount: 0,
    fsrs: {
      dueAt: new Date(NOW - NEW_CARD_OVERDUE_GRACE_MS - 1_000).toISOString(),
      lastReviewAt: null,
      stability: 0,
      difficulty: 0,
      scheduledDays: 0,
      learningStep: 0,
      reps: 0,
      lapses: 0,
      state: 'new',
    },
  });
  assert.equal(isVocabCardOverdue(agedNew, NOW), true);

  const scheduledPast = makeItem({id: 'sched-past'});
  assert.equal(isVocabCardOverdue(scheduledPast, NOW), true);

  const scheduledFuture = makeItem({
    id: 'sched-future',
    fsrs: {
      dueAt: new Date(NOW + 30 * MIN).toISOString(),
      lastReviewAt: new Date(NOW - HOUR).toISOString(),
      stability: 2,
      difficulty: 5,
      scheduledDays: 2,
      learningStep: 0,
      reps: 2,
      lapses: 0,
      state: 'review',
    },
  });
  assert.equal(isVocabCardOverdue(scheduledFuture, NOW), false);
});

test('getOverdueVocabCards filters by language and sorts oldest-overdue first', () => {
  const older = makeItem({
    id: 'es-old',
    term: 'sin embargo',
    fsrs: {
      dueAt: new Date(NOW - 3 * DAY).toISOString(),
      lastReviewAt: null,
      stability: 2,
      difficulty: 5,
      scheduledDays: 2,
      learningStep: 0,
      reps: 2,
      lapses: 0,
      state: 'review',
    },
  });
  const newer = makeItem({
    id: 'es-new',
    term: 'pese a ello',
    fsrs: {
      dueAt: new Date(NOW - 30 * MIN).toISOString(),
      lastReviewAt: null,
      stability: 1,
      difficulty: 5,
      scheduledDays: 1,
      learningStep: 0,
      reps: 1,
      lapses: 0,
      state: 'learning',
    },
  });
  const portuguese = makeItem({id: 'pt-1', language: 'pt'});

  const overdue = getOverdueVocabCards([newer, portuguese, older], 'es', NOW);
  assert.deepEqual(
    overdue.map((c) => c.id),
    ['es-old', 'es-new']
  );

  const summary = getOverdueVocabSummary([newer, portuguese, older], 'es', NOW);
  assert.equal(summary.overdueCount, 2);
  assert.equal(summary.scheduledOverdueCount, 2);
  assert.equal(summary.newUnreviewedCount, 0);
  assert.equal(summary.mostOverdueItem?.id, 'es-old');
  assert.equal(summary.oldestOverdueLabel, '3d overdue');
});

test('formatOverdueAge produces clear human-readable durations', () => {
  assert.equal(formatOverdueAge(15_000), 'Due now');
  assert.equal(formatOverdueAge(45 * MIN), '45m overdue');
  assert.equal(formatOverdueAge(5 * HOUR), '5h overdue');
  assert.equal(formatOverdueAge(4 * DAY), '4d overdue');
});

test('snooze and browser notification cooldown prevent duplicate spam while surfacing new overdue items', () => {
  const snoozed = snoozeVocabReminder(DEFAULT_VOCAB_REMINDER_PREFS, 'es', 4 * HOUR, NOW);
  assert.equal(isVocabReminderSnoozed(snoozed, 'es', NOW + HOUR), true);
  assert.equal(isVocabReminderSnoozed(snoozed, 'es', NOW + 4 * HOUR + 1), false);
  assert.equal(isVocabReminderSnoozed(snoozed, 'pt', NOW + HOUR), false);

  const cleared = clearVocabReminderSnooze(snoozed, 'es');
  assert.equal(isVocabReminderSnoozed(cleared, 'es', NOW + HOUR), false);

  const summary2 = getOverdueVocabSummary([makeItem({id: 'a'}), makeItem({id: 'b'})], 'es', NOW);
  const enabled = {...DEFAULT_VOCAB_REMINDER_PREFS, browserNotificationsEnabled: true};
  assert.equal(shouldFireBrowserVocabNotification(enabled, summary2, NOW), true);

  const recorded = recordBrowserVocabNotification(enabled, summary2, NOW);
  assert.equal(shouldFireBrowserVocabNotification(recorded, summary2, NOW + HOUR), false);

  const summary3 = getOverdueVocabSummary(
    [makeItem({id: 'a'}), makeItem({id: 'b'}), makeItem({id: 'c'})],
    'es',
    NOW + HOUR
  );
  assert.equal(shouldFireBrowserVocabNotification(recorded, summary3, NOW + HOUR), true);
  assert.equal(
    shouldFireBrowserVocabNotification(recorded, summary2, NOW + BROWSER_NOTIFICATION_COOLDOWN_MS + 1),
    true
  );

  const payload = buildBrowserNotificationPayload(summary2, 'Spanish');
  assert.match(payload.title, /2 Spanish cards overdue/);
  assert.match(payload.body, /no obstante/);
});

test('sanitizeVocabReminderPrefs rejects malformed values safely', () => {
  assert.equal(sanitizeVocabReminderPrefs(null), undefined);
  const clean = sanitizeVocabReminderPrefs({
    inAppToastEnabled: false,
    browserNotificationsEnabled: true,
    snoozedUntilByLang: {es: 12345, pt: -5, fr: 999},
    lastBrowserNotifiedAtByLang: {es: 'bad', pt: 456},
  });
  assert.deepEqual(clean, {
    inAppToastEnabled: false,
    browserNotificationsEnabled: true,
    snoozedUntilByLang: {es: 12345},
    lastBrowserNotifiedAtByLang: {pt: 456},
    lastBrowserNotifiedCountByLang: {},
  });
});
