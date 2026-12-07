import type {
  BriefTopic,
  DlptDrillMode,
  DlptPassagePayload,
  DlptPoolItem,
  DlptSetup,
  DlptSkill,
  TargetLanguage,
} from '../types.ts';
import {isBriefTopic} from './briefLevels.ts';
import type {DlptLineupEntry, DlptSessionState} from './dlptSession.ts';
import {isDlptPracticeLevel, sanitizeDlptSetup} from './dlptSetup.ts';
import {getDlptTabRules} from './dlptTabRules.ts';
import {type StorageWriteTarget, writeStoredValue} from './storageWrite.ts';

/**
 * In-progress DLPT session snapshot (reading or listening, practice or test-like), stored per target language so
 * accidentally tapping another navigation tab (e.g., Vocab) or reloading does not lose your place in a set.
 */
export const DLPT_ACTIVE_DRAFT_STORAGE_KEY = 'linguaforge_dlpt_draft_v1';

/** Automatically expire abandoned drafts after 24 hours so old unfinished sets do not surprise learners days later. */
export const DLPT_DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface DlptDraftPoolMeta {
  practiceFallback: boolean;
  realAudioCount?: number;
  offline?: boolean;
}

export interface DlptSessionDraft {
  version: 1;
  savedAt: string;
  setup: DlptSetup;
  session: DlptSessionState;
  poolMeta: DlptDraftPoolMeta;
  /** Remaining countdown seconds when the timer is on (paused while the learner is away from the DLPT tab). */
  remainingSeconds: number | null;
  /** Completed audio plays per passage id so replay counts survive tab switches. */
  playsDone: Record<string, number>;
  /** Practice-mode highlighted evidence quote for the active passage. */
  lastQuote?: {passageId: string; quote?: string} | null;
}

type DlptDraftStore = Partial<Record<TargetLanguage, DlptSessionDraft>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isTargetLanguage(value: unknown): value is TargetLanguage {
  return value === 'es' || value === 'pt';
}

function isDlptSkill(value: unknown): value is DlptSkill {
  return value === 'reading' || value === 'listening';
}

function isDlptMode(value: unknown): value is DlptDrillMode {
  return value === 'practice' || value === 'test';
}

function isPoolItem(value: unknown): value is DlptPoolItem {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    isTargetLanguage(value.language) &&
    typeof value.title === 'string' &&
    typeof value.sourceName === 'string' &&
    typeof value.publishedAt === 'string'
  );
}

function isPassagePayload(value: unknown): value is DlptPassagePayload {
  if (!isRecord(value)) return false;
  if (!isRecord(value.passage) || !Array.isArray(value.questions)) return false;
  return (
    typeof value.passage.id === 'string' &&
    value.passage.id.length > 0 &&
    typeof value.passage.text === 'string' &&
    isTargetLanguage(value.passage.language)
  );
}

function sanitizeLineup(raw: unknown): DlptLineupEntry[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const entries: DlptLineupEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !isPoolItem(item.item) || !isDlptPracticeLevel(item.targetLevel)) return null;
    const entry: DlptLineupEntry = {
      item: item.item,
      targetLevel: item.targetLevel,
    };
    if (item.payload !== undefined) {
      if (!isPassagePayload(item.payload)) return null;
      entry.payload = item.payload;
    }
    // Intentionally drop transient `error` on restore so returning to the tab retries cleanly.
    entries.push(entry);
  }
  return entries;
}

function sanitizeNumberMap(raw: unknown): Record<string, number> {
  if (!isRecord(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      out[k] = Math.floor(v);
    }
  }
  return out;
}

function sanitizeBooleanMap(raw: unknown): Record<string, boolean> {
  if (!isRecord(raw)) return {};
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === true) out[k] = true;
  }
  return out;
}

function sanitizeLastQuote(raw: unknown): {passageId: string; quote?: string} | null {
  if (!isRecord(raw) || typeof raw.passageId !== 'string' || raw.passageId.length === 0) return null;
  return typeof raw.quote === 'string' ? {passageId: raw.passageId, quote: raw.quote} : {passageId: raw.passageId};
}

/** Validates and normalizes a stored DLPT draft, returning `null` if malformed, finished, or expired. */
export function sanitizeDlptDraft(raw: unknown, nowMs = Date.now()): DlptSessionDraft | null {
  if (!isRecord(raw) || raw.version !== 1) return null;
  if (typeof raw.savedAt !== 'string') return null;
  const savedMs = Date.parse(raw.savedAt);
  if (!Number.isFinite(savedMs) || nowMs - savedMs > DLPT_DRAFT_MAX_AGE_MS) return null;

  const setup = sanitizeDlptSetup(raw.setup);
  if (!setup) return null;

  const s = raw.session;
  if (!isRecord(s)) return null;
  if (!isTargetLanguage(s.language) || !isDlptSkill(s.skill) || !isDlptMode(s.mode)) return null;
  if (!isDlptPracticeLevel(s.level)) return null;
  if (s.stage !== 'running' && s.stage !== 'review') return null;

  const lineup = sanitizeLineup(s.lineup);
  if (!lineup) return null;

  const rawPool = Array.isArray(s.pool) ? s.pool.filter(isPoolItem) : [];
  const pool = rawPool.length > 0 ? rawPool : lineup.map((e) => e.item);

  const rawIndex = typeof s.index === 'number' && Number.isFinite(s.index) ? Math.floor(s.index) : 0;
  const index = Math.max(0, Math.min(rawIndex, lineup.length - 1));
  const rawPlanned = typeof s.planned === 'number' && Number.isFinite(s.planned) ? Math.floor(s.planned) : lineup.length;
  const planned = Math.max(lineup.length, rawPlanned);
  const rawIntended = typeof s.intended === 'number' && Number.isFinite(s.intended) ? Math.floor(s.intended) : planned;
  const intended = Math.max(planned, rawIntended);
  const topic: 'all' | BriefTopic = s.topic === 'all' || isBriefTopic(s.topic) ? s.topic : 'all';
  const droppedIds = Array.isArray(s.droppedIds) ? s.droppedIds.filter((id): id is string => typeof id === 'string') : [];
  const endedEarly = s.endedEarly === 'pool_exhausted' || s.endedEarly === 'time_up' ? s.endedEarly : undefined;

  const session: DlptSessionState = {
    language: s.language,
    skill: s.skill,
    mode: s.mode,
    level: s.level,
    topic,
    rules: getDlptTabRules(s.language, s.skill, s.mode),
    pool,
    lineup,
    index,
    planned,
    intended,
    answers: sanitizeNumberMap(s.answers),
    flagged: sanitizeBooleanMap(s.flagged),
    audioDone: sanitizeBooleanMap(s.audioDone),
    stage: s.stage,
    fromReview: s.fromReview === true,
    ...(endedEarly ? {endedEarly} : {}),
    droppedIds,
    consecutiveOutageFailures: 0,
    backgroundPrepPaused: false,
  };

  const pm = isRecord(raw.poolMeta) ? raw.poolMeta : {};
  const poolMeta: DlptDraftPoolMeta = {
    practiceFallback: pm.practiceFallback === true,
    ...(typeof pm.realAudioCount === 'number' && Number.isFinite(pm.realAudioCount)
      ? {realAudioCount: Math.max(0, Math.floor(pm.realAudioCount))}
      : {}),
    ...(pm.offline === true ? {offline: true} : {}),
  };

  const remainingSeconds =
    typeof raw.remainingSeconds === 'number' && Number.isFinite(raw.remainingSeconds)
      ? Math.max(0, Math.round(raw.remainingSeconds))
      : null;

  return {
    version: 1,
    savedAt: raw.savedAt,
    setup,
    session,
    poolMeta,
    remainingSeconds,
    playsDone: sanitizeNumberMap(raw.playsDone),
    lastQuote: sanitizeLastQuote(raw.lastQuote),
  };
}

function defaultStorage(): StorageWriteTarget | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readRawStore(storage: Pick<Storage, 'getItem'> | null, nowMs: number): DlptDraftStore {
  if (!storage) return {};
  let raw: string | null = null;
  try {
    raw = storage.getItem(DLPT_ACTIVE_DRAFT_STORAGE_KEY);
  } catch {
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const out: DlptDraftStore = {};
  for (const lang of ['es', 'pt'] as const) {
    const draft = sanitizeDlptDraft(parsed[lang], nowMs);
    if (draft && draft.session.language === lang) {
      out[lang] = draft;
    }
  }
  return out;
}

/** Loads the active in-progress DLPT draft for `language`, or `null` if none exists or it has expired. */
export function loadDlptDraft(
  language: TargetLanguage,
  options: {storage?: Pick<Storage, 'getItem'> | null; nowMs?: number} = {}
): DlptSessionDraft | null {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  const nowMs = options.nowMs ?? Date.now();
  const store = readRawStore(storage, nowMs);
  return store[language] ?? null;
}

/** Persists an in-progress DLPT draft for its language without disturbing another language's active draft. */
export function saveDlptDraft(
  draft: DlptSessionDraft,
  options: {storage?: StorageWriteTarget | null; nowMs?: number} = {}
): boolean {
  if (draft.session.stage === 'finished') return false;
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage) return false;
  const nowMs = options.nowMs ?? Date.now();
  const store = readRawStore(storage, nowMs);
  store[draft.session.language] = draft;
  return writeStoredValue(DLPT_ACTIVE_DRAFT_STORAGE_KEY, store, {
    storage,
    onFailed: () => {
      // Saving an ephemeral mid-session draft should never interrupt the learner with a permanent-data alarm.
    },
  });
}

/** Clears the active DLPT draft for one language, or all languages when omitted. */
export function clearDlptDraft(
  language?: TargetLanguage,
  options: {storage?: StorageWriteTarget | null; nowMs?: number} = {}
): void {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  if (!storage) return;
  if (!language) {
    try {
      storage.removeItem(DLPT_ACTIVE_DRAFT_STORAGE_KEY);
    } catch {
      // Ignore storage removal errors.
    }
    return;
  }
  const nowMs = options.nowMs ?? Date.now();
  const store = readRawStore(storage, nowMs);
  delete store[language];
  if (Object.keys(store).length === 0) {
    try {
      storage.removeItem(DLPT_ACTIVE_DRAFT_STORAGE_KEY);
    } catch {
      // Ignore storage removal errors.
    }
    return;
  }
  writeStoredValue(DLPT_ACTIVE_DRAFT_STORAGE_KEY, store, {
    storage,
    onFailed: () => {},
  });
}
