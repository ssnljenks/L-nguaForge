import assert from 'node:assert/strict';
import test from 'node:test';
import {DEFAULT_MISSION_CONFIG, SEED_SAMPLE_SESSIONS, SEED_VOCAB} from '../data/seedData.ts';
import {
  BACKUP_FORMAT_ID,
  BACKUP_VERSION,
  createAppBackup,
  formatBackupFilename,
  mergeAppBackupData,
  parseAppBackup,
  type AppBackupData,
} from './appBackup.ts';
import {DEFAULT_VOCAB_REMINDER_PREFS} from './vocabReminders.ts';

function makeSampleBackupData(overrides: Partial<AppBackupData> = {}): AppBackupData {
  return {
    config: {
      ...DEFAULT_MISSION_CONFIG,
      language: 'pt',
      dialect: 'br_bahian',
      workFocusEnabled: true,
    },
    vocabItems: SEED_VOCAB.slice(0, 2),
    sessions: SEED_SAMPLE_SESSIONS,
    history: [
      {
        id: 'hist-1',
        module: 'opi',
        language: 'es',
        dialect: 'neutral_latam',
        domain: 'general_policy',
        completedAt: '2026-11-28T10:00:00.000Z',
        summary: 'OPI Drill',
        scoreLabel: 'ILR 2+',
      },
    ],
    dlptResults: [],
    errorLog: [],
    errorEvents: [],
    chatThreads: [],
    todayPlanCompletion: {
      '2026-11-29:pt': {vocab: true, brief: true},
    },
    vocabReminderPrefs: DEFAULT_VOCAB_REMINDER_PREFS,
    ...overrides,
  };
}

test('createAppBackup and parseAppBackup round-trip full state and migrate legacy vocab to FSRS', async () => {
  const payload = createAppBackup(makeSampleBackupData(), '2026-11-29T18:00:00.000Z');
  assert.equal(payload.format, BACKUP_FORMAT_ID);
  assert.equal(payload.version, BACKUP_VERSION);

  const parsed = await parseAppBackup(JSON.stringify(payload));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  assert.equal(parsed.data.config.language, 'pt');
  assert.equal(parsed.data.config.dialect, 'br_bahian');
  assert.equal(parsed.data.vocabItems.length, 2);
  assert.ok(parsed.data.vocabItems[0].fsrs, 'restored vocab has FSRS state');
  assert.equal(parsed.data.sessions.length, 1);
  assert.equal(parsed.data.history.length, 1);
  assert.deepEqual(parsed.data.todayPlanCompletion, {'2026-11-29:pt': {vocab: true, brief: true}});
  assert.equal(parsed.summary.vocabCount, 2);
  assert.equal(parsed.summary.sessionCount, 1);
  assert.equal(parsed.summary.drillLogCount, 1);
});

test('parseAppBackup rejects invalid JSON and unrelated objects cleanly', async () => {
  const badJson = await parseAppBackup('{not valid');
  assert.equal(badJson.ok, false);

  const unrelated = await parseAppBackup(JSON.stringify({hello: 'world', items: [1, 2, 3]}));
  assert.equal(unrelated.ok, false);
});

test('parseAppBackup also accepts raw linguaforge_* localStorage snapshots', async () => {
  const rawSnapshot = {
    linguaforge_config_v1: {...DEFAULT_MISSION_CONFIG, language: 'es', dialect: 'rioplatense'},
    linguaforge_vocab_v1: [SEED_VOCAB[0]],
    linguaforge_sessions_v1: SEED_SAMPLE_SESSIONS,
  };
  const parsed = await parseAppBackup(JSON.stringify(rawSnapshot));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.data.config.dialect, 'rioplatense');
  assert.equal(parsed.data.vocabItems.length, 1);
  assert.equal(parsed.data.vocabItems[0].term, SEED_VOCAB[0].term);
  assert.equal(parsed.data.sessions.length, 1);
});

test('mergeAppBackupData deduplicates vocab by language+term and merges day completions', async () => {
  const currentParsed = await parseAppBackup(
    JSON.stringify(
      createAppBackup(
        makeSampleBackupData({
          config: {...DEFAULT_MISSION_CONFIG, language: 'es', dialect: 'neutral_latam'},
          vocabItems: [SEED_VOCAB[0]],
          todayPlanCompletion: {'2026-11-29:es': {vocab: true}},
        })
      )
    )
  );
  const incomingParsed = await parseAppBackup(
    JSON.stringify(
      createAppBackup(
        makeSampleBackupData({
          vocabItems: [SEED_VOCAB[0], SEED_VOCAB[1]],
          todayPlanCompletion: {'2026-11-29:es': {brief: true}},
        })
      )
    )
  );
  assert.equal(currentParsed.ok, true);
  assert.equal(incomingParsed.ok, true);
  if (!currentParsed.ok || !incomingParsed.ok) return;

  const merged = mergeAppBackupData(currentParsed.data, incomingParsed.data);
  assert.equal(merged.vocabItems.length, 2);
  assert.equal(merged.config.dialect, 'neutral_latam', 'keeps current active config when app already has data');
  assert.deepEqual(merged.todayPlanCompletion['2026-11-29:es'], {vocab: true, brief: true});
});

test('formatBackupFilename builds a clean dated JSON filename', () => {
  const d = new Date('2026-11-29T12:00:00');
  assert.equal(formatBackupFilename(d), 'linguaforge-ilr-backup-2026-11-29.json');
});
