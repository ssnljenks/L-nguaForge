import {DEFAULT_MISSION_CONFIG} from '../data/seedData.ts';
import type {
  DlptDrillResult,
  DrillHistoryEntry,
  ErrorEvent,
  ErrorLogEntry,
  FreeChatThread,
  MissionConfig,
  OpiSession,
  TodayPlanCompletionStore,
  VocabItem,
} from '../types.ts';
import {appendErrorEventsToStore} from './errorEventStore.ts';
import {
  sanitizeChatThreads,
  sanitizeDlptResults,
  sanitizeErrorEvents,
  sanitizeErrorLogEntries,
  sanitizeHistory,
  sanitizeMissionConfig,
  sanitizeSessions,
  sanitizeTodayPlanCompletion,
  sanitizeVocabItems,
  storedVocabNeedsFsrsMigration,
} from './storageSchemas.ts';
import {loadLegacyFsrsMigrator} from './vocabFsrsLoader.ts';
import {DEFAULT_VOCAB_REMINDER_PREFS, sanitizeVocabReminderPrefs, type VocabReminderPrefs} from './vocabReminders.ts';

export const BACKUP_FORMAT_ID = 'linguaforge-ilr-backup';
export const BACKUP_VERSION = 1;
/** Backups are a few hundred kB even for heavy users; anything far bigger is not one of ours. */
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
export const BACKUP_TOO_LARGE_MESSAGE = 'That file is too large to be a LinguaForge ILR backup (limit 10 MB).';

export interface AppBackupData {
  config: MissionConfig;
  vocabItems: VocabItem[];
  sessions: OpiSession[];
  history: DrillHistoryEntry[];
  dlptResults: DlptDrillResult[];
  errorLog: ErrorLogEntry[];
  errorEvents: ErrorEvent[];
  chatThreads: FreeChatThread[];
  todayPlanCompletion: TodayPlanCompletionStore;
  vocabReminderPrefs: VocabReminderPrefs;
}

export interface AppBackupFile {
  format: typeof BACKUP_FORMAT_ID;
  version: typeof BACKUP_VERSION;
  exportedAt: string;
  data: AppBackupData;
}

export interface AppBackupSummary {
  exportedAt: string | null;
  vocabCount: number;
  sessionCount: number;
  chatThreadCount: number;
  drillLogCount: number;
  errorCount: number;
}

export type ParseBackupResult = {ok: true; data: AppBackupData; summary: AppBackupSummary} | {ok: false; error: string};

const sanitizeConfig = sanitizeMissionConfig(DEFAULT_MISSION_CONFIG);

export function createAppBackup(data: AppBackupData, nowIso = new Date().toISOString()): AppBackupFile {
  return {
    format: BACKUP_FORMAT_ID,
    version: BACKUP_VERSION,
    exportedAt: nowIso,
    data: {
      config: data.config,
      vocabItems: data.vocabItems,
      sessions: data.sessions,
      history: data.history,
      dlptResults: data.dlptResults,
      errorLog: data.errorLog,
      errorEvents: data.errorEvents,
      chatThreads: data.chatThreads,
      todayPlanCompletion: data.todayPlanCompletion,
      vocabReminderPrefs: data.vocabReminderPrefs,
    },
  };
}

export function formatBackupFilename(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `linguaforge-ilr-backup-${y}-${m}-${d}.json`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** localStorage snapshots hold JSON strings; versioned backups hold the values themselves. */
function decodeSnapshotValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

type ExtractResult =
  {ok: true; exportedAt: string | null; sections: Record<string, unknown>} | {ok: false; error: string};

const NOT_A_BACKUP = "This file doesn't look like a valid LinguaForge ILR backup.";

/** Extracts raw section values from either a versioned backup file or a raw localStorage snapshot. */
function extractRawBackupSections(parsed: unknown): ExtractResult {
  if (!isPlainObject(parsed)) return {ok: false, error: NOT_A_BACKUP};

  if (parsed.format === BACKUP_FORMAT_ID) {
    if (parsed.version !== BACKUP_VERSION) {
      const version =
        typeof parsed.version === 'number' || typeof parsed.version === 'string' ? String(parsed.version) : 'unknown';
      return {
        ok: false,
        error:
          typeof parsed.version === 'number' && parsed.version > BACKUP_VERSION
            ? `This backup was made by a newer version of LinguaForge ILR (backup format ${version}). Update the app, then restore it. Nothing was changed.`
            : `This backup uses an unknown format version (${version}), so it can't be restored. Nothing was changed.`,
      };
    }
    if (!isPlainObject(parsed.data)) return {ok: false, error: NOT_A_BACKUP};
    const exportedAt =
      typeof parsed.exportedAt === 'string' && !Number.isNaN(Date.parse(parsed.exportedAt)) ? parsed.exportedAt : null;
    return {ok: true, exportedAt, sections: parsed.data};
  }

  // Also accept raw localStorage snapshots exported with linguaforge_* keys.
  const hasRawKeys =
    'linguaforge_vocab_v2' in parsed ||
    'linguaforge_vocab_v1' in parsed ||
    'linguaforge_sessions_v1' in parsed ||
    'linguaforge_config_v1' in parsed ||
    'linguaforge_chat_threads_v2' in parsed ||
    'linguaforge_chat_threads_v1' in parsed;

  if (hasRawKeys) {
    const pick = (...keys: string[]) => {
      for (const key of keys) if (key in parsed) return decodeSnapshotValue(parsed[key]);
      return undefined;
    };
    return {
      ok: true,
      exportedAt: null,
      sections: {
        config: pick('linguaforge_config_v1'),
        vocabItems: pick('linguaforge_vocab_v2', 'linguaforge_vocab_v1'),
        sessions: pick('linguaforge_sessions_v1'),
        history: pick('linguaforge_history_v1'),
        dlptResults: pick('linguaforge_dlpt_results_v1'),
        errorLog: pick('linguaforge_error_log_v1'),
        errorEvents: pick('linguaforge_error_events_v1'),
        chatThreads: pick('linguaforge_chat_threads_v2', 'linguaforge_chat_threads_v1'),
        todayPlanCompletion: pick('linguaforge_today_plan_done_v1'),
        vocabReminderPrefs: pick('linguaforge_vocab_reminders_v1'),
      },
    };
  }

  return {ok: false, error: NOT_A_BACKUP};
}

const SECTION_LABELS: Record<keyof AppBackupData, string> = {
  config: 'settings',
  vocabItems: 'saved words',
  sessions: 'OPI and role-play sessions',
  history: 'drill history',
  dlptResults: 'DLPT results',
  errorLog: 'error log',
  errorEvents: 'error patterns',
  chatThreads: 'Talk chats',
  todayPlanCompletion: 'daily plan progress',
  vocabReminderPrefs: 'reminder settings',
};

class DamagedSectionError extends Error {}

/**
 * Validates one section. Missing sections fall back to empty defaults (older backups lack newer sections), but a
 * section that is present and unreadable, or a non-empty list where no record survives validation, rejects the whole
 * file: in "Replace" mode it would otherwise silently erase the user's current data for that section.
 */
function readSection<T>(
  sections: Record<string, unknown>,
  key: keyof AppBackupData,
  sanitize: (raw: unknown) => T | undefined,
  fallback: T
): T {
  const raw = sections[key];
  if (raw === undefined || raw === null) return fallback;
  const value = sanitize(raw);
  if (value === undefined) throw new DamagedSectionError(key);
  if (Array.isArray(raw) && raw.length > 0 && Array.isArray(value) && value.length === 0) {
    throw new DamagedSectionError(key);
  }
  return value;
}

export function validateParsedBackupObject(parsed: unknown): ParseBackupResult {
  const extracted = extractRawBackupSections(parsed);
  if (!extracted.ok) return extracted;

  const {exportedAt, sections} = extracted;
  let data: AppBackupData;
  try {
    data = {
      config: readSection(sections, 'config', sanitizeConfig, DEFAULT_MISSION_CONFIG),
      vocabItems: readSection(sections, 'vocabItems', sanitizeVocabItems, []),
      sessions: readSection(sections, 'sessions', sanitizeSessions, []),
      history: readSection(sections, 'history', sanitizeHistory, []),
      dlptResults: readSection(sections, 'dlptResults', sanitizeDlptResults, []),
      errorLog: readSection(sections, 'errorLog', sanitizeErrorLogEntries, []),
      errorEvents: readSection(sections, 'errorEvents', sanitizeErrorEvents, []),
      chatThreads: readSection(sections, 'chatThreads', sanitizeChatThreads, []),
      todayPlanCompletion: readSection(sections, 'todayPlanCompletion', sanitizeTodayPlanCompletion, {}),
      vocabReminderPrefs: readSection(
        sections,
        'vocabReminderPrefs',
        sanitizeVocabReminderPrefs,
        DEFAULT_VOCAB_REMINDER_PREFS
      ),
    };
  } catch (err) {
    if (err instanceof DamagedSectionError) {
      const label = SECTION_LABELS[err.message as keyof AppBackupData] ?? err.message;
      return {
        ok: false,
        error: `This backup's ${label} could not be read (the file may be damaged or edited). Nothing was changed.`,
      };
    }
    throw err;
  }

  return {
    ok: true,
    data,
    summary: {
      exportedAt,
      vocabCount: data.vocabItems.length,
      sessionCount: data.sessions.length,
      chatThreadCount: data.chatThreads.length,
      drillLogCount: data.history.length + data.dlptResults.length,
      errorCount: data.errorEvents.length,
    },
  };
}

export async function parseAppBackup(rawJson: string): Promise<ParseBackupResult> {
  // Size first, before parsing: JSON.parse of a huge file can freeze a phone. Nothing is ever evaluated.
  if (rawJson.length > MAX_BACKUP_BYTES) return {ok: false, error: BACKUP_TOO_LARGE_MESSAGE};
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {ok: false, error: 'Could not read that file — make sure it is a valid JSON backup file.'};
  }

  const extracted = extractRawBackupSections(parsed);
  if (!extracted.ok) return extracted;

  if (storedVocabNeedsFsrsMigration(extracted.sections.vocabItems)) {
    await loadLegacyFsrsMigrator();
  }

  return validateParsedBackupObject(parsed);
}

function timeOf(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Combines two lists without duplicate ids (the current copy of a record wins), newest first, then applies the
 * same cap the app uses. Sorting before the cap matters: the app keeps the newest records, so a merge must drop
 * the oldest ones, wherever they came from, never the backup's newer ones.
 */
function dedupeById<T extends {id: string}>(
  primary: readonly T[],
  secondary: readonly T[],
  dateOf: (item: T) => string,
  cap?: number
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of [...primary, ...secondary]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  // Array.prototype.sort is stable: records with the same date keep their order.
  out.sort((a, b) => timeOf(dateOf(b)) - timeOf(dateOf(a)));
  return cap ? out.slice(0, cap) : out;
}

/**
 * Merges a validated backup into the current in-memory state without duplicating existing records.
 */
export function mergeAppBackupData(current: AppBackupData, incoming: AppBackupData): AppBackupData {
  // Vocab: preserve existing items and append backup items whose (language, term) aren't already present
  const existingVocabKeys = new Set(current.vocabItems.map((v) => `${v.language}:${v.term.toLowerCase()}`));
  const mergedVocab = [...current.vocabItems];
  for (const item of incoming.vocabItems) {
    const key = `${item.language}:${item.term.toLowerCase()}`;
    if (!existingVocabKeys.has(key)) {
      existingVocabKeys.add(key);
      mergedVocab.push(item);
    }
  }

  // Caps match the app's own: 25 sessions, 60 drill logs, 60 DLPT results, 200 error-log entries (App.tsx).
  const mergedSessions = dedupeById(current.sessions, incoming.sessions, (s) => s.startedAt, 25);
  const mergedHistory = dedupeById(current.history, incoming.history, (h) => h.completedAt, 60);
  const mergedDlpt = dedupeById(current.dlptResults, incoming.dlptResults, (r) => r.completedAt, 60);
  const mergedErrorLog = dedupeById(current.errorLog, incoming.errorLog, (e) => e.createdAt, 200);
  // Error events count toward Patterns: an event already here (same id) must not be added again, or merging the
  // same backup twice would double every recurring error.
  const currentEventIds = new Set(current.errorEvents.map((ev) => ev.id));
  const mergedErrorEvents = appendErrorEventsToStore(
    current.errorEvents,
    incoming.errorEvents.filter((ev) => !currentEventIds.has(ev.id))
  );
  // Talk keeps the 20 most recent threads (FreeChatModule): newest first so the next new thread drops the oldest.
  const mergedThreads = dedupeById(current.chatThreads, incoming.chatThreads, (t) => t.updatedAt);

  const mergedCompletion: TodayPlanCompletionStore = {...incoming.todayPlanCompletion};
  for (const [key, day] of Object.entries(current.todayPlanCompletion)) {
    const prev = mergedCompletion[key] ?? {};
    mergedCompletion[key] = {
      ...(prev.vocab || day.vocab ? {vocab: true} : {}),
      ...(prev.brief || day.brief ? {brief: true} : {}),
      ...(prev.speaking || day.speaking ? {speaking: true} : {}),
    };
  }

  const isCurrentEmpty =
    current.vocabItems.length === 0 &&
    current.sessions.length === 0 &&
    current.history.length === 0 &&
    current.chatThreads.length === 0;

  return {
    config: isCurrentEmpty ? incoming.config : current.config,
    vocabItems: mergedVocab,
    sessions: mergedSessions,
    history: mergedHistory,
    dlptResults: mergedDlpt,
    errorLog: mergedErrorLog,
    errorEvents: mergedErrorEvents,
    chatThreads: mergedThreads,
    todayPlanCompletion: mergedCompletion,
    vocabReminderPrefs: isCurrentEmpty ? incoming.vocabReminderPrefs : current.vocabReminderPrefs,
  };
}
