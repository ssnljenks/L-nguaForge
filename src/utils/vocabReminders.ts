import type {TargetLanguage, VocabItem} from '../types.ts';
import {getDueVocabCards, isValidVocabFsrsState} from './vocabFsrsCore.ts';

const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/** Unreviewed 'new' cards get a 5-minute grace window so newly saved words don't nag immediately. */
export const NEW_CARD_OVERDUE_GRACE_MS = 5 * MS_PER_MINUTE;

/** Default snooze duration when the user clicks "Snooze 4h" on an overdue toast. */
export const DEFAULT_REMINDER_SNOOZE_MS = 4 * MS_PER_HOUR;

/** Minimum gap before repeating an OS browser notification for the same language unless overdue count grows. */
export const BROWSER_NOTIFICATION_COOLDOWN_MS = 4 * MS_PER_HOUR;

export const VOCAB_REMINDER_STORAGE_KEY = 'linguaforge_vocab_reminders_v1';

export interface VocabReminderPrefs {
  inAppToastEnabled: boolean;
  browserNotificationsEnabled: boolean;
  snoozedUntilByLang: Partial<Record<TargetLanguage, number>>;
  lastBrowserNotifiedAtByLang: Partial<Record<TargetLanguage, number>>;
  lastBrowserNotifiedCountByLang: Partial<Record<TargetLanguage, number>>;
}

export const DEFAULT_VOCAB_REMINDER_PREFS: VocabReminderPrefs = {
  inAppToastEnabled: true,
  browserNotificationsEnabled: false,
  snoozedUntilByLang: {},
  lastBrowserNotifiedAtByLang: {},
  lastBrowserNotifiedCountByLang: {},
};

function sanitizeLangNumberMap(raw: unknown): Partial<Record<TargetLanguage, number>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const rec = raw as Record<string, unknown>;
  const out: Partial<Record<TargetLanguage, number>> = {};
  for (const lang of ['es', 'pt'] as const) {
    const val = rec[lang];
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
      out[lang] = val;
    }
  }
  return out;
}

export function sanitizeVocabReminderPrefs(raw: unknown): VocabReminderPrefs | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  return {
    inAppToastEnabled: typeof rec.inAppToastEnabled === 'boolean' ? rec.inAppToastEnabled : true,
    browserNotificationsEnabled:
      typeof rec.browserNotificationsEnabled === 'boolean' ? rec.browserNotificationsEnabled : false,
    snoozedUntilByLang: sanitizeLangNumberMap(rec.snoozedUntilByLang),
    lastBrowserNotifiedAtByLang: sanitizeLangNumberMap(rec.lastBrowserNotifiedAtByLang),
    lastBrowserNotifiedCountByLang: sanitizeLangNumberMap(rec.lastBrowserNotifiedCountByLang),
  };
}

/**
 * Returns true when an FSRS vocabulary card is overdue for review at `nowMs`.
 * - Scheduled cards (`learning`, `review`, `relearning`) are overdue strictly past `dueAt`.
 * - Unreviewed `new` cards are overdue once `nowMs - dueAt >= NEW_CARD_OVERDUE_GRACE_MS` (5 min),
 *   preventing an immediate alert the instant a learner saves a new word.
 */
export function isVocabCardOverdue(item: VocabItem, nowMs = Date.now()): boolean {
  if (!isValidVocabFsrsState(item.fsrs)) {
    const createdMs = Date.parse(item.createdAt);
    if (!Number.isFinite(createdMs)) return false;
    return nowMs - createdMs >= NEW_CARD_OVERDUE_GRACE_MS;
  }
  const dueMs = Date.parse(item.fsrs.dueAt);
  if (!Number.isFinite(dueMs)) return false;
  if (item.fsrs.state === 'new' && item.fsrs.reps === 0) {
    return dueMs <= nowMs - NEW_CARD_OVERDUE_GRACE_MS;
  }
  return dueMs < nowMs;
}

/**
 * Returns all overdue FSRS vocabulary items for `language`, sorted oldest-overdue first.
 */
export function getOverdueVocabCards(
  items: readonly VocabItem[],
  language: TargetLanguage,
  nowMs = Date.now()
): VocabItem[] {
  return items
    .filter((item) => item.language === language && isVocabCardOverdue(item, nowMs))
    .sort((a, b) => {
      const dueA = isValidVocabFsrsState(a.fsrs) ? Date.parse(a.fsrs.dueAt) : Date.parse(a.createdAt);
      const dueB = isValidVocabFsrsState(b.fsrs) ? Date.parse(b.fsrs.dueAt) : Date.parse(b.createdAt);
      return dueA - dueB;
    });
}

export function formatOverdueAge(ageMs: number): string {
  const safeMs = Math.max(0, ageMs);
  const minutes = Math.floor(safeMs / MS_PER_MINUTE);
  if (minutes < 1) return 'Due now';
  if (minutes < 60) return `${minutes}m overdue`;
  const hours = Math.floor(safeMs / MS_PER_HOUR);
  if (hours < 24) return `${hours}h overdue`;
  const days = Math.floor(safeMs / MS_PER_DAY);
  return `${days}d overdue`;
}

export interface VocabOverdueSummary {
  language: TargetLanguage;
  overdueCount: number;
  scheduledOverdueCount: number;
  newUnreviewedCount: number;
  dueTodayCount: number;
  mostOverdueItem: VocabItem | null;
  oldestOverdueAgeMs: number;
  oldestOverdueLabel: string;
}

export function getOverdueVocabSummary(
  items: readonly VocabItem[],
  language: TargetLanguage,
  nowMs = Date.now()
): VocabOverdueSummary {
  const overdue = getOverdueVocabCards(items, language, nowMs);
  const dueTodayCount = getDueVocabCards(items, language, nowMs).length;

  let scheduledOverdueCount = 0;
  let newUnreviewedCount = 0;
  for (const item of overdue) {
    if (isValidVocabFsrsState(item.fsrs) && (item.fsrs.state !== 'new' || item.fsrs.reps > 0)) {
      scheduledOverdueCount += 1;
    } else {
      newUnreviewedCount += 1;
    }
  }

  const mostOverdueItem = overdue[0] ?? null;
  const oldestDueMs = mostOverdueItem
    ? isValidVocabFsrsState(mostOverdueItem.fsrs)
      ? Date.parse(mostOverdueItem.fsrs.dueAt)
      : Date.parse(mostOverdueItem.createdAt)
    : nowMs;
  const oldestOverdueAgeMs = mostOverdueItem && Number.isFinite(oldestDueMs) ? Math.max(0, nowMs - oldestDueMs) : 0;

  return {
    language,
    overdueCount: overdue.length,
    scheduledOverdueCount,
    newUnreviewedCount,
    dueTodayCount,
    mostOverdueItem,
    oldestOverdueAgeMs,
    oldestOverdueLabel: mostOverdueItem ? formatOverdueAge(oldestOverdueAgeMs) : '',
  };
}

export function isVocabReminderSnoozed(
  prefs: VocabReminderPrefs,
  language: TargetLanguage,
  nowMs = Date.now()
): boolean {
  const until = prefs.snoozedUntilByLang[language];
  return typeof until === 'number' && Number.isFinite(until) && until > nowMs;
}

export function snoozeVocabReminder(
  prefs: VocabReminderPrefs,
  language: TargetLanguage,
  durationMs = DEFAULT_REMINDER_SNOOZE_MS,
  nowMs = Date.now()
): VocabReminderPrefs {
  return {
    ...prefs,
    snoozedUntilByLang: {
      ...prefs.snoozedUntilByLang,
      [language]: nowMs + Math.max(MS_PER_MINUTE, durationMs),
    },
  };
}

export function clearVocabReminderSnooze(prefs: VocabReminderPrefs, language: TargetLanguage): VocabReminderPrefs {
  const next = {...prefs.snoozedUntilByLang};
  delete next[language];
  return {
    ...prefs,
    snoozedUntilByLang: next,
  };
}

export function shouldFireBrowserVocabNotification(
  prefs: VocabReminderPrefs,
  summary: VocabOverdueSummary,
  nowMs = Date.now()
): boolean {
  if (!prefs.browserNotificationsEnabled) return false;
  if (summary.overdueCount <= 0) return false;
  if (isVocabReminderSnoozed(prefs, summary.language, nowMs)) return false;

  const lastAt = prefs.lastBrowserNotifiedAtByLang[summary.language] ?? 0;
  const lastCount = prefs.lastBrowserNotifiedCountByLang[summary.language] ?? 0;

  // Fire if cooldown elapsed OR if newly overdue items pushed count higher than last notified
  if (nowMs - lastAt >= BROWSER_NOTIFICATION_COOLDOWN_MS) return true;
  return summary.overdueCount > lastCount;
}

export function recordBrowserVocabNotification(
  prefs: VocabReminderPrefs,
  summary: VocabOverdueSummary,
  nowMs = Date.now()
): VocabReminderPrefs {
  return {
    ...prefs,
    lastBrowserNotifiedAtByLang: {
      ...prefs.lastBrowserNotifiedAtByLang,
      [summary.language]: nowMs,
    },
    lastBrowserNotifiedCountByLang: {
      ...prefs.lastBrowserNotifiedCountByLang,
      [summary.language]: summary.overdueCount,
    },
  };
}

export function buildBrowserNotificationPayload(
  summary: VocabOverdueSummary,
  languageLabel: string
): {title: string; body: string; tag: string} {
  const cardNoun = summary.overdueCount === 1 ? 'card' : 'cards';
  const title = `${summary.overdueCount} ${languageLabel} ${cardNoun} overdue for review`;
  const termHint = summary.mostOverdueItem ? ` · Next: "${summary.mostOverdueItem.term}"` : '';
  const body = `FSRS recall due (${summary.oldestOverdueLabel})${termHint}. Open Vocab to review.`;
  return {
    title,
    body,
    tag: `linguaforge-fsrs-overdue-${summary.language}`,
  };
}
