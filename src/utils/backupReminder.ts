/**
 * "Last backup" date and a gentle backup reminder (REVIEW-2026-12-05 H-2, P-3).
 *
 * The app keeps everything on this device only, so a backup file is the one thing that survives a lost phone or a
 * cleared browser. Settings shows when a backup was last downloaded here. On Today, a small, dismissible reminder
 * appears about once a month, only when the learner has had their own data for at least a week and has no backup
 * from the last 30 days. Sample data never triggers it. Closing it hides it for another 30 days.
 */
import {SAMPLE_SESSION_ID_PREFIX} from './errorPatterns.ts';

export const BACKUP_STATUS_STORAGE_KEY = 'linguaforge_backup_status_v1';

const DAY_MS = 86_400_000;
/** No reminder while the most recent backup is newer than this. */
export const BACKUP_REMINDER_INTERVAL_DAYS = 30;
/** A learner's own data must be at least this old before the first reminder (no nagging after one saved word). */
export const BACKUP_REMINDER_MIN_DATA_AGE_DAYS = 7;

export interface BackupStatus {
  /** When a backup file was last downloaded on this device. */
  lastBackupAt?: string;
  /** The reminder stays hidden until then after the learner closes it. */
  reminderSnoozedUntil?: string;
}

interface Dated {
  id: string;
}
export interface DatedLearnerData {
  vocabItems: readonly (Dated & {createdAt: string})[];
  sessions: readonly (Dated & {startedAt: string})[];
  history: readonly (Dated & {completedAt: string})[];
  dlptResults: readonly (Dated & {completedAt: string})[];
  chatThreads: readonly (Dated & {updatedAt: string})[];
}

/** The time of the learner's oldest record of their own (sample data excluded), or null if there is none. */
export function oldestOwnRecordAt(data: DatedLearnerData): number | null {
  let oldest: number | null = null;
  const consider = (id: string, when: string) => {
    if (id.startsWith(SAMPLE_SESSION_ID_PREFIX)) return;
    const t = Date.parse(when);
    if (Number.isFinite(t) && (oldest === null || t < oldest)) oldest = t;
  };
  for (const v of data.vocabItems) consider(v.id, v.createdAt);
  for (const s of data.sessions) consider(s.id, s.startedAt);
  for (const h of data.history) consider(h.id, h.completedAt);
  for (const r of data.dlptResults) consider(r.id, r.completedAt);
  for (const c of data.chatThreads) consider(c.id, c.updatedAt);
  return oldest;
}

export function shouldShowBackupReminder(input: {
  nowMs: number;
  status: BackupStatus;
  oldestOwnDataAt: number | null;
}): boolean {
  const {nowMs, status, oldestOwnDataAt} = input;
  if (oldestOwnDataAt === null) return false;
  if (nowMs - oldestOwnDataAt < BACKUP_REMINDER_MIN_DATA_AGE_DAYS * DAY_MS) return false;
  const snoozedUntil = status.reminderSnoozedUntil ? Date.parse(status.reminderSnoozedUntil) : NaN;
  if (Number.isFinite(snoozedUntil) && nowMs < snoozedUntil) return false;
  const last = status.lastBackupAt ? Date.parse(status.lastBackupAt) : NaN;
  return !Number.isFinite(last) || nowMs - last >= BACKUP_REMINDER_INTERVAL_DAYS * DAY_MS;
}

export function snoozeBackupReminder(status: BackupStatus, nowMs: number): BackupStatus {
  return {...status, reminderSnoozedUntil: new Date(nowMs + BACKUP_REMINDER_INTERVAL_DAYS * DAY_MS).toISOString()};
}

export function recordBackupDownloaded(status: BackupStatus, nowMs: number): BackupStatus {
  return {...status, lastBackupAt: new Date(nowMs).toISOString()};
}

const startOfDay = (ms: number) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

/** "today", "yesterday", "5 days ago" or, past two weeks, the date ("3 Nov 2026"). */
export function formatLastBackup(lastBackupAt: string | undefined, nowMs: number): string | null {
  const t = lastBackupAt ? Date.parse(lastBackupAt) : NaN;
  if (!Number.isFinite(t)) return null;
  const days = Math.round((startOfDay(nowMs) - startOfDay(t)) / DAY_MS);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  return new Date(t).toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric'});
}

const isIsoDate = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

export function sanitizeBackupStatus(value: unknown): BackupStatus | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const out: BackupStatus = {};
  if (isIsoDate(v.lastBackupAt)) out.lastBackupAt = v.lastBackupAt;
  if (isIsoDate(v.reminderSnoozedUntil)) out.reminderSnoozedUntil = v.reminderSnoozedUntil;
  return out;
}
