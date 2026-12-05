/**
 * Writes the learner's data to localStorage without ever failing silently.
 *
 * A write can fail when the device's storage is full (QuotaExceededError) or blocked (some private modes). Before
 * this module, `useLocalStorage` swallowed the error: the change stayed on screen but was gone after a reload. Now a
 * failed write first frees space by dropping caches that can be rebuilt (AI lookup caches, saved DLPT passages) and
 * tries once more; if it still fails, it announces STORAGE_WRITE_FAILED_EVENT so the app can tell the learner to
 * download a backup.
 */
import {DLPT_PASSAGE_CACHE_KEY} from './dlptPassageCache.ts';
import {clearWordCacheOnly, dispatchBrowserEvent, LAB_CACHE_KEY} from './lookupCacheStore.ts';

export const STORAGE_WRITE_FAILED_EVENT = 'linguaforge-storage-write-failed';

/** Caches that are safe to drop to make room for the learner's own data: everything in them can be fetched again. */
export const REBUILDABLE_CACHE_KEYS = [LAB_CACHE_KEY, DLPT_PASSAGE_CACHE_KEY] as const;

export type StorageWriteTarget = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface WriteStoredValueOptions {
  storage?: StorageWriteTarget | null;
  /** Frees rebuildable caches; defaults to dropping the lookup caches and saved DLPT passages. */
  freeSpace?: (storage: StorageWriteTarget) => void;
  /** Called when the write still fails after freeing space (defaults to a window event). */
  onFailed?: (key: string) => void;
}

function defaultStorage(): StorageWriteTarget | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function freeRebuildableCaches(storage: StorageWriteTarget): void {
  clearWordCacheOnly();
  for (const key of REBUILDABLE_CACHE_KEYS) {
    try {
      storage.removeItem(key);
    } catch {
      // Nothing more to free.
    }
  }
}

function tryWrite(storage: StorageWriteTarget, key: string, serialized: string): boolean {
  try {
    storage.setItem(key, serialized);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stores `value` as JSON under `key`. Returns true when it is safely stored (or already was), false when the
 * learner's change could not be saved and STORAGE_WRITE_FAILED_EVENT was announced.
 */
export function writeStoredValue(key: string, value: unknown, options: WriteStoredValueOptions = {}): boolean {
  const storage = options.storage !== undefined ? options.storage : defaultStorage();
  const onFailed = options.onFailed ?? ((k: string) => dispatchBrowserEvent(STORAGE_WRITE_FAILED_EVENT, {key: k}));
  if (!storage) return false;
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    onFailed(key);
    return false;
  }
  if (tryWrite(storage, key, serialized)) return true;
  (options.freeSpace ?? freeRebuildableCaches)(storage);
  if (tryWrite(storage, key, serialized)) return true;
  onFailed(key);
  return false;
}
