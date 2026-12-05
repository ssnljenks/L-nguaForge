/**
 * Asking the browser to keep the app's data (REVIEW-2026-12-05 H-2).
 *
 * Browsers may clear a site's storage when the device runs low on space, and Safari on iPhone clears it for a site
 * that is not on the Home Screen and has not been opened for 7 days. `navigator.storage.persist()` asks the browser
 * not to. We ask once, when the learner first has something worth keeping (not on first launch), and accept whatever
 * the browser answers: a "no" changes nothing for the learner and is never shown as an error. On iPhone Safari, where
 * the Home Screen is what really protects the data, a one-time tip explains that in plain words.
 */
import {SAMPLE_SESSION_ID_PREFIX} from './errorPatterns.ts';

export const STORAGE_PERSIST_STORAGE_KEY = 'linguaforge_storage_persist_v1';

export type PersistResult = 'granted' | 'denied' | 'unsupported';

export interface StoragePersistState {
  /** When the app asked the browser (once per device). */
  askedAt?: string;
  result?: PersistResult;
  /** When the learner closed the iPhone Home Screen tip; it never shows again after that. */
  iosTipDismissedAt?: string;
}

type Records = readonly {id: string}[];

export interface LearnerDataLists {
  vocabItems: Records;
  sessions: Records;
  history: Records;
  dlptResults: Records;
  chatThreads: Records;
}

const isOwn = (r: {id: string}) => !r.id.startsWith(SAMPLE_SESSION_ID_PREFIX);

/** True when the learner has made something of their own (sample data does not count). */
export function hasRealLearnerData(data: LearnerDataLists): boolean {
  return (
    data.vocabItems.some(isOwn) ||
    data.sessions.some(isOwn) ||
    data.history.some(isOwn) ||
    data.dlptResults.some(isOwn) ||
    data.chatThreads.some(isOwn)
  );
}

export function shouldRequestPersistence(state: StoragePersistState, hasRealData: boolean): boolean {
  return hasRealData && !state.askedAt;
}

export function shouldShowIosHomeScreenTip(input: {
  isIOSSafari: boolean;
  isInstalled: boolean;
  hasRealData: boolean;
  state: StoragePersistState;
}): boolean {
  return input.isIOSSafari && !input.isInstalled && input.hasRealData && !input.state.iosTipDismissedAt;
}

export interface PersistApi {
  persisted?: () => Promise<boolean>;
  persist?: () => Promise<boolean>;
}

/** Asks the browser to keep the data. Never throws: any failure counts as "unsupported". */
export async function askBrowserToKeepData(api: PersistApi | undefined): Promise<PersistResult> {
  if (!api || typeof api.persist !== 'function') return 'unsupported';
  try {
    if (typeof api.persisted === 'function' && (await api.persisted())) return 'granted';
    return (await api.persist()) ? 'granted' : 'denied';
  } catch {
    return 'unsupported';
  }
}

const RESULTS: readonly PersistResult[] = ['granted', 'denied', 'unsupported'];
const isIsoDate = (v: unknown): v is string => typeof v === 'string' && !Number.isNaN(Date.parse(v));

export function sanitizeStoragePersistState(value: unknown): StoragePersistState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  const out: StoragePersistState = {};
  if (isIsoDate(v.askedAt)) out.askedAt = v.askedAt;
  if (RESULTS.includes(v.result as PersistResult)) out.result = v.result as PersistResult;
  if (isIsoDate(v.iosTipDismissedAt)) out.iosTipDismissedAt = v.iosTipDismissedAt;
  return out;
}
