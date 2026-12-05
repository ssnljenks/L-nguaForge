import assert from 'node:assert/strict';
import test from 'node:test';
import {DATA_SAFETY_STORAGE_KEY, DEVICE_PREFERENCE_STORAGE_KEYS, wipeAllAppMemory} from './appWipe.ts';

function createFakeStorage(initial: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
    snapshot() {
      return Object.fromEntries(map.entries());
    },
  };
}

test('wipeAllAppMemory deletes all linguaforge_* keys including legacy and future keys, preserving unrelated keys', () => {
  const storage = createFakeStorage({
    linguaforge_vocab_v2: '[{"id":"1"}]',
    linguaforge_vocab_v1: '[{"id":"legacy"}]',
    linguaforge_sessions_v1: '[{"id":"s1"}]',
    linguaforge_history_v1: '[{"id":"h1"}]',
    linguaforge_dlpt_results_v1: '[{"id":"d1"}]',
    linguaforge_error_events_v1: '[{"id":"e1"}]',
    linguaforge_chat_threads_v2: '[{"id":"t1"}]',
    linguaforge_today_plan_done_v1: '{"es:2026-11-29":{"vocab":true}}',
    linguaforge_vocab_reminders_v1: '{"inAppToastEnabled":true}',
    linguaforge_custom_future_key: '123',
    [DATA_SAFETY_STORAGE_KEY]: 'true',
    unrelated_app_key: 'keep-me',
  });
  const session = createFakeStorage({
    linguaforge_chunk_reload_at: '1700000000',
    unrelated_session: 'ok',
  });

  const result = wipeAllAppMemory({storage, session});

  assert.equal(storage.getItem('linguaforge_vocab_v2'), null);
  assert.equal(storage.getItem('linguaforge_vocab_v1'), null);
  assert.equal(storage.getItem('linguaforge_sessions_v1'), null);
  assert.equal(storage.getItem('linguaforge_custom_future_key'), null);
  assert.equal(storage.getItem(DATA_SAFETY_STORAGE_KEY), null);
  assert.equal(storage.getItem('unrelated_app_key'), 'keep-me');
  assert.equal(session.getItem('linguaforge_chunk_reload_at'), null);
  assert.equal(session.getItem('unrelated_session'), 'ok');
  assert.ok(result.removedStorageKeys.includes('linguaforge_vocab_v2'));
  assert.ok(result.removedStorageKeys.includes('linguaforge_custom_future_key'));
});

test('wipeAllAppMemory respects preserveDataSafetyAck when restarting in-app', () => {
  const storage = createFakeStorage({
    linguaforge_vocab_v2: '[{"id":"1"}]',
    linguaforge_sessions_v1: '[{"id":"s1"}]',
    [DATA_SAFETY_STORAGE_KEY]: 'true',
  });

  wipeAllAppMemory({preserveDataSafetyAck: true, storage, session: null});

  assert.equal(storage.getItem(DATA_SAFETY_STORAGE_KEY), 'true');
  assert.equal(storage.getItem('linguaforge_vocab_v2'), null);
  assert.equal(storage.getItem('linguaforge_sessions_v1'), null);
});

test('a Replace restore keeps device preferences that a backup does not carry; a full wipe clears them', () => {
  const initial = {
    linguaforge_vocab_v2: '[{"id":"1"}]',
    linguaforge_seen_tabs_v2: '["today","talk"]',
    linguaforge_pwa_prompt_dismissed_v1: 'true',
    linguaforge_dlpt_setup_v1: '{"skill":"listening"}',
    linguaforge_interp_prefs_v1: '{"scratchpadMode":"paper","playbackRate":0.85}',
    linguaforge_prep_prefs_v1: '{"thinkTimeEnabled":true,"phaseCuesEnabled":true,"showStarters":true}',
    linguaforge_storage_persist_v1: '{"askedAt":"2026-12-05T10:00:00.000Z","result":"denied"}',
    linguaforge_backup_status_v1: '{"lastBackupAt":"2026-12-01T10:00:00.000Z"}',
    [DATA_SAFETY_STORAGE_KEY]: 'true',
  };
  const restoring = createFakeStorage(initial);
  wipeAllAppMemory({preserveDataSafetyAck: true, preserveDevicePreferences: true, storage: restoring, session: null});
  assert.equal(restoring.getItem('linguaforge_vocab_v2'), null);
  for (const key of DEVICE_PREFERENCE_STORAGE_KEYS)
    assert.equal(restoring.getItem(key), initial[key as keyof typeof initial]);

  const wiping = createFakeStorage(initial);
  wipeAllAppMemory({preserveDataSafetyAck: true, storage: wiping, session: null});
  for (const key of DEVICE_PREFERENCE_STORAGE_KEYS) assert.equal(wiping.getItem(key), null);
});
