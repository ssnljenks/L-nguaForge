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

/** Extracts raw section values from either a versioned backup file or a raw localStorage snapshot. */
function extractRawBackupSections(parsed: unknown): {
  exportedAt: string | null;
  sections: Record<string, unknown>;
} | null {
  if (!isPlainObject(parsed)) return null;

  if (parsed.format === BACKUP_FORMAT_ID && isPlainObject(parsed.data)) {
    const exportedAt =
      typeof parsed.exportedAt === 'string' && !Number.isNaN(Date.parse(parsed.exportedAt)) ? parsed.exportedAt : null;
    return {exportedAt, sections: parsed.data};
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
    return {
      exportedAt: null,
      sections: {
        config: parsed.linguaforge_config_v1,
        vocabItems: parsed.linguaforge_vocab_v2 ?? parsed.linguaforge_vocab_v1,
        sessions: parsed.linguaforge_sessions_v1,
        history: parsed.linguaforge_history_v1,
        dlptResults: parsed.linguaforge_dlpt_results_v1,
        errorLog: parsed.linguaforge_error_log_v1,
        errorEvents: parsed.linguaforge_error_events_v1,
        chatThreads: parsed.linguaforge_chat_threads_v2 ?? parsed.linguaforge_chat_threads_v1,
        todayPlanCompletion: parsed.linguaforge_today_plan_done_v1,
        vocabReminderPrefs: parsed.linguaforge_vocab_reminders_v1,
      },
    };
  }

  return null;
}

export function validateParsedBackupObject(parsed: unknown): ParseBackupResult {
  const extracted = extractRawBackupSections(parsed);
  if (!extracted) {
    return {ok: false, error: "This file doesn't look like a valid LinguaForge ILR backup."};
  }

  const {exportedAt, sections} = extracted;
  const config = sanitizeConfig(sections.config) ?? DEFAULT_MISSION_CONFIG;
  const vocabItems = sanitizeVocabItems(sections.vocabItems) ?? [];
  const sessions = sanitizeSessions(sections.sessions) ?? [];
  const history = sanitizeHistory(sections.history) ?? [];
  const dlptResults = sanitizeDlptResults(sections.dlptResults) ?? [];
  const errorLog = sanitizeErrorLogEntries(sections.errorLog) ?? [];
  const errorEvents = sanitizeErrorEvents(sections.errorEvents) ?? [];
  const chatThreads = sanitizeChatThreads(sections.chatThreads) ?? [];
  const todayPlanCompletion = sanitizeTodayPlanCompletion(sections.todayPlanCompletion) ?? {};
  const vocabReminderPrefs = sanitizeVocabReminderPrefs(sections.vocabReminderPrefs) ?? DEFAULT_VOCAB_REMINDER_PREFS;

  const data: AppBackupData = {
    config,
    vocabItems,
    sessions,
    history,
    dlptResults,
    errorLog,
    errorEvents,
    chatThreads,
    todayPlanCompletion,
    vocabReminderPrefs,
  };

  return {
    ok: true,
    data,
    summary: {
      exportedAt,
      vocabCount: vocabItems.length,
      sessionCount: sessions.length,
      chatThreadCount: chatThreads.length,
      drillLogCount: history.length + dlptResults.length,
      errorCount: errorEvents.length,
    },
  };
}

export async function parseAppBackup(rawJson: string): Promise<ParseBackupResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {ok: false, error: 'Could not read that file — make sure it is a valid JSON backup file.'};
  }

  const extracted = extractRawBackupSections(parsed);
  if (!extracted) {
    return {ok: false, error: "This file doesn't look like a valid LinguaForge ILR backup."};
  }

  if (storedVocabNeedsFsrsMigration(extracted.sections.vocabItems)) {
    await loadLegacyFsrsMigrator();
  }

  return validateParsedBackupObject(parsed);
}

function dedupeById<T extends {id: string}>(primary: readonly T[], secondary: readonly T[], cap?: number): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of [...primary, ...secondary]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
    if (cap && out.length >= cap) break;
  }
  return out;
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

  const mergedSessions = dedupeById(current.sessions, incoming.sessions, 25);
  const mergedHistory = dedupeById(current.history, incoming.history, 60);
  const mergedDlpt = dedupeById(current.dlptResults, incoming.dlptResults, 60);
  const mergedErrorLog = dedupeById(current.errorLog, incoming.errorLog, 200);
  const mergedErrorEvents = appendErrorEventsToStore(current.errorEvents, incoming.errorEvents);
  const mergedThreads = dedupeById(current.chatThreads, incoming.chatThreads);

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
