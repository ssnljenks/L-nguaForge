import {useEffect, useRef, useState} from 'react';
import type {Sanitizer} from '../utils/storageSchemas';
import {writeStoredValue} from '../utils/storageWrite';

const NOT_USABLE = Symbol('not-usable');

/**
 * Reads a value another tab just wrote (a `storage` event's newValue). Returns NOT_USABLE for anything that does
 * not parse or validate, so a damaged write in one tab never replaces good data in another.
 */
export function parseSyncedValue<T>(raw: string, sanitize?: Sanitizer<T>): T | typeof NOT_USABLE {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!sanitize) return parsed as T;
    const sanitized = sanitize(parsed);
    return sanitized === undefined ? NOT_USABLE : sanitized;
  } catch {
    return NOT_USABLE;
  }
}

/** Reads and validates a stored JSON value (falling back across optional legacyKeys); returns `fallback` when missing, unparsable or invalid. */
export function readStoredValue<T>(
  key: string,
  fallback: T,
  sanitize?: Sanitizer<T>,
  legacyKeys: readonly string[] = []
): T {
  if (typeof window === 'undefined') return fallback;
  const candidateKeys = [key, ...legacyKeys];
  for (const candidateKey of candidateKeys) {
    try {
      const raw = window.localStorage.getItem(candidateKey);
      if (raw === null) continue;
      const parsed: unknown = JSON.parse(raw);
      if (!sanitize) return parsed as T;
      const sanitized = sanitize(parsed);
      if (sanitized === undefined) {
        console.warn(`[storage] Ignoring invalid data in "${candidateKey}"; using defaults.`);
        continue;
      }
      return sanitized;
    } catch {
      console.warn(`[storage] Could not parse "${candidateKey}"; using defaults.`);
    }
  }
  return fallback;
}

/**
 * useState persisted to localStorage. Pass a sanitizer so corrupted or outdated stored data is
 * repaired (or replaced by `initialValue`) instead of crashing the component that reads it.
 * Optional `legacyKeys` are consulted on initial mount so versioned keys migrate without data loss.
 *
 * Two tabs (or a browser tab and the installed app) share one localStorage. Each keeps the latest value written by
 * the other, so a change made in one is never overwritten by stale state from the other. A failed write (storage
 * full or blocked) is reported through STORAGE_WRITE_FAILED_EVENT instead of being ignored.
 */
export function useLocalStorage<T>(
  key: string,
  initialValue: T | (() => T),
  sanitize?: Sanitizer<T>,
  legacyKeys: readonly string[] = [],
  /**
   * Follow writes from other tabs (default). Turn off for screen state such as the open tab or a start screen's
   * choices, where following another tab would change what this one shows mid-task; the last write still wins.
   */
  options: {syncAcrossTabs?: boolean} = {}
): [T, React.Dispatch<React.SetStateAction<T>>] {
  const syncAcrossTabs = options.syncAcrossTabs ?? true;
  const [state, setState] = useState<T>(() => {
    const missing = Symbol('missing');
    const stored = readStoredValue<T | typeof missing>(key, missing, sanitize, legacyKeys);
    if (stored !== missing) return stored;
    return initialValue instanceof Function ? initialValue() : initialValue;
  });

  // State that just arrived from another tab is already stored: writing it back could overwrite a newer value.
  const syncedFromOtherTabRef = useRef<{value: T} | null>(null);
  const sanitizeRef = useRef(sanitize);
  const initialValueRef = useRef(initialValue);
  useEffect(() => {
    sanitizeRef.current = sanitize;
    initialValueRef.current = initialValue;
  });

  useEffect(() => {
    const synced = syncedFromOtherTabRef.current;
    syncedFromOtherTabRef.current = null;
    if (synced && Object.is(synced.value, state)) return;
    writeStoredValue(key, state);
  }, [key, state]);

  useEffect(() => {
    if (!syncAcrossTabs) return;
    const handleStorage = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage) return;
      // key null: the other tab cleared all of localStorage.
      if (event.key !== null && event.key !== key) return;
      if (event.key === null || event.newValue === null) {
        // Removed in the other tab (Settings › Wipe, or a Replace restore that is about to write new data).
        const initial = initialValueRef.current;
        const reset = initial instanceof Function ? initial() : initial;
        syncedFromOtherTabRef.current = {value: reset};
        setState(reset);
        return;
      }
      const next = parseSyncedValue(event.newValue, sanitizeRef.current);
      if (next === NOT_USABLE) return;
      syncedFromOtherTabRef.current = {value: next};
      setState(next);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [key, syncAcrossTabs]);

  return [state, setState];
}
