import {clearLocalLookupCaches, getStorage} from './lookupCacheStore.ts';
import {clearLastOpiAudio} from './opiAudioStore.ts';

export const DATA_SAFETY_STORAGE_KEY = 'linguaforge_data_safety_v1';

/** Known current and legacy localStorage keys managed by LinguaForge ILR. */
export const LINGUAFORGE_KNOWN_STORAGE_KEYS = [
  'linguaforge_active_tab_v3',
  DATA_SAFETY_STORAGE_KEY,
  'linguaforge_pwa_prompt_dismissed_v1',
  'linguaforge_seen_tabs_v2',
  'linguaforge_seen_tabs_v1',
  'linguaforge_config_v1',
  'linguaforge_vocab_v2',
  'linguaforge_vocab_v1',
  'linguaforge_sessions_v1',
  'linguaforge_history_v1',
  'linguaforge_dlpt_results_v1',
  'linguaforge_dlpt_draft_v1',
  'linguaforge_error_log_v1',
  'linguaforge_error_events_v1',
  'linguaforge_chat_threads_v2',
  'linguaforge_chat_threads_v1',
  'linguaforge_today_plan_done_v1',
  'linguaforge_vocab_reminders_v1',
  'linguaforge_word_cache_v2',
  'linguaforge_word_cache_v1',
  'linguaforge_tot_cache_v1',
  'linguaforge_lab_cache_v1',
  'linguaforge_api_saved_count_v1',
  'linguaforge_interp_prefs_v1',
  'linguaforge_prep_prefs_v1',
] as const;

/**
 * This device's own UI choices and records: which tab tips were seen, the dismissed install prompt, the DLPT
 * start-screen choices, Lab drill preferences, whether this browser was already asked to keep the data (and the iPhone
 * tip closed), and when a backup was last downloaded here. A backup does not carry them, so a Replace restore keeps them; only a full wipe
 * clears them.
 */
export const DEVICE_PREFERENCE_STORAGE_KEYS: readonly string[] = [
  'linguaforge_seen_tabs_v2',
  'linguaforge_pwa_prompt_dismissed_v1',
  'linguaforge_dlpt_setup_v1',
  'linguaforge_interp_prefs_v1',
  'linguaforge_prep_prefs_v1',
  'linguaforge_storage_persist_v1',
  'linguaforge_backup_status_v1',
];

export interface WipeAppMemoryOptions {
  preserveDataSafetyAck?: boolean;
  /** Keep DEVICE_PREFERENCE_STORAGE_KEYS (Replace restore). */
  preserveDevicePreferences?: boolean;
  storage?: Pick<Storage, 'length' | 'key' | 'removeItem'> | null;
  session?: Pick<Storage, 'removeItem'> | null;
}

export interface WipeAppMemoryResult {
  removedStorageKeys: string[];
}

function getSessionStorageSafe(): Pick<Storage, 'removeItem'> | null {
  try {
    if (typeof globalThis !== 'undefined' && 'sessionStorage' in globalThis && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Wipes all locally stored user data, saved words, sessions, history, logs, and cached lookups,
 * plus any recorded OPI audio in IndexedDB so the app returns to an empty, clean state.
 */
export function wipeAllAppMemory(options: WipeAppMemoryOptions = {}): WipeAppMemoryResult {
  const {preserveDataSafetyAck = false, preserveDevicePreferences = false} = options;
  const storage = options.storage !== undefined ? options.storage : getStorage();
  const session = options.session !== undefined ? options.session : getSessionStorageSafe();

  clearLocalLookupCaches();

  const removedSet = new Set<string>();
  const keysToRemove = new Set<string>(LINGUAFORGE_KNOWN_STORAGE_KEYS);

  if (storage) {
    try {
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith('linguaforge_')) {
          keysToRemove.add(key);
        }
      }
    } catch {
      // Ignore storage iteration failures and still clear known keys.
    }

    for (const key of keysToRemove) {
      if (preserveDataSafetyAck && key === DATA_SAFETY_STORAGE_KEY) continue;
      if (preserveDevicePreferences && DEVICE_PREFERENCE_STORAGE_KEYS.includes(key)) continue;
      try {
        storage.removeItem(key);
        removedSet.add(key);
      } catch {
        // Ignore individual remove errors.
      }
    }
  }

  if (session) {
    try {
      session.removeItem('linguaforge_chunk_reload_at');
    } catch {
      // Ignore sessionStorage errors.
    }
  }

  void clearLastOpiAudio();

  return {removedStorageKeys: Array.from(removedSet)};
}
