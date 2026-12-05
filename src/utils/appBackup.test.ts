import assert from 'node:assert/strict';
import test from 'node:test';
import {DEFAULT_MISSION_CONFIG, SEED_SAMPLE_SESSIONS, SEED_VOCAB} from '../data/seedData.ts';
import {
  BACKUP_FORMAT_ID,
  BACKUP_VERSION,
  createAppBackup,
  formatBackupFilename,
  MAX_BACKUP_BYTES,
  mergeAppBackupData,
  parseAppBackup,
  type AppBackupData,
} from './appBackup.ts';
import {wipeAllAppMemory} from './appWipe.ts';
import {
  sanitizeChatThreads,
  sanitizeDlptResults,
  sanitizeErrorEvents,
  sanitizeErrorLogEntries,
  sanitizeHistory,
  sanitizeSessions,
  sanitizeVocabItems,
} from './storageSchemas.ts';
import {DEFAULT_VOCAB_REMINDER_PREFS} from './vocabReminders.ts';
import type {ErrorEvent} from '../types.ts';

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

/** A realistic dataset, normalized exactly as the app holds it after loading from localStorage. */
function realisticAppData(): AppBackupData {
  const viaStorage = <T>(value: T): unknown => JSON.parse(JSON.stringify(value));
  const must = <T>(value: T | undefined, label: string): T => {
    assert.ok(value && (!Array.isArray(value) || value.length > 0), `${label} fixture is valid`);
    return value as T;
  };
  return {
    config: {
      ...DEFAULT_MISSION_CONFIG,
      language: 'es',
      dialect: 'rioplatense',
      workFocusEnabled: true,
      domain: 'c2_comms',
    },
    vocabItems: must(sanitizeVocabItems(viaStorage(SEED_VOCAB)), 'vocab'),
    sessions: must(sanitizeSessions(viaStorage(SEED_SAMPLE_SESSIONS)), 'sessions'),
    history: must(
      sanitizeHistory([
        {
          id: 'hist-1',
          module: 'opi',
          language: 'es',
          dialect: 'rioplatense',
          domain: 'general_policy',
          completedAt: '2026-11-28T10:00:00.000Z',
          summary: 'OPI Drill',
          scoreLabel: 'ILR 2+',
        },
      ]),
      'history'
    ),
    dlptResults: must(
      sanitizeDlptResults([
        {
          id: 'dlpt-1',
          completedAt: '2026-11-24T10:00:00.000Z',
          language: 'es',
          dialect: 'rioplatense',
          skill: 'listening',
          mode: 'practice',
          profileId: 'dlpt5_ca',
          passageIds: ['es-seed-maritime-01'],
          passageLevels: ['2+'],
          totalQuestions: 2,
          correctCount: 1,
          outcomes: [
            {
              questionId: 'q1',
              briefId: 'es-seed-maritime-01',
              ilrLevel: '2+',
              questionType: 'main_idea',
              correct: true,
              answered: true,
            },
            {
              questionId: 'q2',
              briefId: 'es-seed-maritime-01',
              ilrLevel: '2+',
              questionType: 'inference',
              correct: false,
              answered: true,
              trapType: 'over_inference',
            },
          ],
          trapsMissed: {over_inference: 1},
        },
      ]),
      'dlpt'
    ),
    errorLog: must(
      sanitizeErrorLogEntries([
        {
          id: 'err-1',
          createdAt: '2026-11-27T09:00:00.000Z',
          source: 'gist',
          category: 'omission',
          severity: 'high',
          language: 'es',
          dialect: 'rioplatense',
          summary: 'Left out the date of the summit.',
          briefId: 'es-seed-maritime-01',
        },
      ]),
      'error log'
    ),
    errorEvents: must(
      sanitizeErrorEvents([
        {
          id: 'ev-1',
          key: 'ser_estar',
          source: 'opi',
          sessionId: 'sess-1',
          wrong: 'es cansado',
          fix: 'está cansado',
          language: 'es',
          at: '2026-11-27T09:05:00.000Z',
          quote: 'Mi jefe es cansado hoy.',
        },
      ]),
      'error events'
    ),
    chatThreads: must(
      sanitizeChatThreads([
        {
          id: 'talk-1',
          title: 'Café with Mateo',
          language: 'es',
          dialect: 'rioplatense',
          tutorId: 'es-ba-mateo',
          sceneId: 'asado',
          workTalk: false,
          slangLevel: 3,
          correctionMode: 'recast',
          pickedUp: [{term: 'laburo', meaning: 'work / job', regionTag: 'Rioplatense', kind: 'word'}],
          recastNotes: ['He recast you: porteños say laburo for trabajo.'],
          messages: [
            {
              id: 'm1',
              role: 'assistant',
              text: '¿Cómo estuvo el laburo hoy, che?',
              timestamp: '2026-11-23T14:30:00.000Z',
            },
          ],
          savedTerms: ['laburo'],
        },
      ]),
      'chat threads'
    ),
    todayPlanCompletion: {'2026-11-29:es': {vocab: true, brief: true}, '2026-11-30:es': {speaking: true}},
    vocabReminderPrefs: {
      ...DEFAULT_VOCAB_REMINDER_PREFS,
      inAppToastEnabled: false,
      snoozedUntilByLang: {es: 1_800_000_000_000},
    },
  };
}

test('export, wipe and restore round-trips a realistic dataset with no data loss', async () => {
  const before = realisticAppData();
  const file = JSON.stringify(createAppBackup(before, '2026-11-30T12:00:00.000Z'), null, 2);

  // Wipe everything the app stores, as Settings > Wipe does.
  const store = new Map<string, string>([
    ['linguaforge_vocab_v2', JSON.stringify(before.vocabItems)],
    ['linguaforge_sessions_v1', JSON.stringify(before.sessions)],
    ['linguaforge_config_v1', JSON.stringify(before.config)],
    ['linguaforge_data_safety_v1', 'true'],
    ['unrelated_key', 'keep'],
  ]);
  const storage = {
    get length() {
      return store.size;
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    removeItem: (k: string) => void store.delete(k),
  };
  wipeAllAppMemory({preserveDataSafetyAck: true, storage, session: null});
  assert.deepEqual([...store.keys()].sort(), ['linguaforge_data_safety_v1', 'unrelated_key']);

  const restored = await parseAppBackup(file);
  assert.equal(restored.ok, true, restored.ok ? '' : restored.error);
  if (!restored.ok) return;
  assert.deepEqual(restored.data, before);
  assert.equal(restored.summary.vocabCount, SEED_VOCAB.length);
  assert.equal(restored.summary.drillLogCount, 2);

  // Restoring into the now-empty app ("merge" into nothing) gives the same data back.
  const empty: AppBackupData = {
    ...before,
    config: DEFAULT_MISSION_CONFIG,
    vocabItems: [],
    sessions: [],
    history: [],
    dlptResults: [],
    errorLog: [],
    errorEvents: [],
    chatThreads: [],
    todayPlanCompletion: {},
    vocabReminderPrefs: DEFAULT_VOCAB_REMINDER_PREFS,
  };
  assert.deepEqual(mergeAppBackupData(empty, restored.data), before);
});

test('backups from a newer or unknown format version are rejected with a clear message', async () => {
  const payload = createAppBackup(makeSampleBackupData());
  const newer = await parseAppBackup(JSON.stringify({...payload, version: 2}));
  assert.equal(newer.ok, false);
  if (!newer.ok) assert.match(newer.error, /newer version of LinguaForge ILR/);

  for (const version of [undefined, 0, '1', null]) {
    const unknown = await parseAppBackup(JSON.stringify({...payload, version}));
    assert.equal(unknown.ok, false, `version ${String(version)}`);
    if (!unknown.ok) assert.match(unknown.error, /unknown format version|newer version/);
  }
});

test('a damaged section rejects the whole file, so "Replace" can never erase good data with nothing', async () => {
  const payload = createAppBackup(makeSampleBackupData());
  const cases: Array<[string, Record<string, unknown>]> = [
    ['vocab not a list', {vocabItems: 'oops'}],
    ['vocab with no readable item', {vocabItems: [{nope: true}, 42]}],
    ['sessions not a list', {sessions: {a: 1}}],
    ['config not an object', {config: ['es']}],
    ['chats unreadable', {chatThreads: [{title: 'no id'}]}],
  ];
  for (const [label, override] of cases) {
    const parsed = await parseAppBackup(JSON.stringify({...payload, data: {...payload.data, ...override}}));
    assert.equal(parsed.ok, false, label);
    if (!parsed.ok) assert.match(parsed.error, /could not be read.*Nothing was changed/, label);
  }

  // Sections an older backup does not have at all are fine: they restore as empty.
  const {dlptResults: _d, errorEvents: _e, ...olderData} = payload.data;
  const older = await parseAppBackup(JSON.stringify({...payload, data: olderData}));
  assert.equal(older.ok, true);
});

test('oversized files are refused before parsing', async () => {
  const huge = `{"format":"linguaforge-ilr-backup","version":1,"data":{},"pad":"${'x'.repeat(MAX_BACKUP_BYTES)}"}`;
  const parsed = await parseAppBackup(huge);
  assert.equal(parsed.ok, false);
  if (!parsed.ok) assert.match(parsed.error, /too large/);
});

test('raw localStorage snapshots with JSON-string values are decoded, not dropped', async () => {
  const parsed = await parseAppBackup(
    JSON.stringify({
      linguaforge_vocab_v2: JSON.stringify([SEED_VOCAB[0]]),
      linguaforge_config_v1: JSON.stringify({...DEFAULT_MISSION_CONFIG, language: 'pt', dialect: 'br_bahian'}),
    })
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.data.vocabItems[0].term, SEED_VOCAB[0].term);
  assert.equal(parsed.data.config.dialect, 'br_bahian');
});

/** n OPI sessions, one per day ending on `lastDay`, newest first like the app stores them. */
function sessionsEndingOn(prefix: string, n: number, lastDay: string) {
  const end = Date.parse(`${lastDay}T12:00:00.000Z`);
  return Array.from({length: n}, (_, i) => ({
    ...SEED_SAMPLE_SESSIONS[0],
    id: `${prefix}-${i}`,
    startedAt: new Date(end - i * 86_400_000).toISOString(),
  }));
}

test('merge keeps the newest records when a cap is reached, even when they come from the backup', () => {
  // This phone: 25 older sessions (the app's cap). The backup (another phone): 5 sessions from this week.
  const current = makeSampleBackupData({sessions: sessionsEndingOn('old', 25, '2026-10-31')});
  const incoming = makeSampleBackupData({sessions: sessionsEndingOn('new', 5, '2026-12-04')});
  const merged = mergeAppBackupData(current, incoming);
  assert.equal(merged.sessions.length, 25);
  const ids = merged.sessions.map((s) => s.id);
  for (let i = 0; i < 5; i += 1) assert.ok(ids.includes(`new-${i}`), `backup session new-${i} kept`);
  // Newest first, as the app shows and caps them; the 5 oldest from this phone made room.
  assert.equal(ids[0], 'new-0');
  assert.deepEqual(
    merged.sessions.map((s) => s.startedAt),
    [...merged.sessions.map((s) => s.startedAt)].sort().reverse()
  );
  assert.ok(!ids.includes('old-24') && !ids.includes('old-20'));
});

test('merge puts the newest Talk threads first, so the 20-thread cap drops the oldest', () => {
  const thread = (id: string, updatedAt: string) => ({
    id,
    title: id,
    language: 'es' as const,
    dialect: 'neutral_latam',
    registerMode: 'professional' as const,
    updatedAt,
    messages: [],
    savedTerms: [],
  });
  const current = makeSampleBackupData({
    chatThreads: Array.from({length: 20}, (_, i) =>
      thread(`old-${i}`, `2026-10-${String(30 - i).padStart(2, '0')}T10:00:00.000Z`)
    ),
  });
  const incoming = makeSampleBackupData({chatThreads: [thread('new-0', '2026-12-04T10:00:00.000Z')]});
  const merged = mergeAppBackupData(current, incoming);
  assert.equal(merged.chatThreads.length, 21, 'merge itself drops nothing');
  assert.equal(merged.chatThreads[0].id, 'new-0');
  // What Talk keeps when the next thread starts: the newest 19 plus the new one.
  assert.ok(merged.chatThreads.slice(0, 19).some((t) => t.id === 'new-0'));
});

test('merging the same backup twice never duplicates error events (Patterns counts stay true)', () => {
  const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const events: ErrorEvent[] = [
    {
      id: 'ev-1',
      key: 'ser_estar',
      source: 'opi' as const,
      sessionId: 's1',
      wrong: 'es cansado',
      fix: 'está cansado',
      language: 'es' as const,
      at,
    },
    {
      id: 'ev-2',
      key: 'por_para',
      source: 'talk' as const,
      sessionId: 's2',
      wrong: 'por ti',
      fix: 'para ti',
      language: 'es' as const,
      at,
    },
  ];
  const backup = makeSampleBackupData({errorEvents: events});
  const once = mergeAppBackupData(makeSampleBackupData({errorEvents: events}), backup);
  const twice = mergeAppBackupData(once, backup);
  assert.deepEqual(
    twice.errorEvents.map((e) => e.id),
    ['ev-1', 'ev-2']
  );
  // A new event in the backup is still added.
  const withNew = mergeAppBackupData(
    twice,
    makeSampleBackupData({errorEvents: [...events, {...events[0], id: 'ev-3'}]})
  );
  assert.deepEqual(
    withNew.errorEvents.map((e) => e.id),
    ['ev-1', 'ev-2', 'ev-3']
  );
});

test('a backup with a speaking goal of 3+ restores it as 3, with every other goal kept (REVIEW-2026-12-05 M-5)', async () => {
  const file = JSON.stringify(
    createAppBackup({
      config: DEFAULT_MISSION_CONFIG,
      vocabItems: SEED_VOCAB,
      sessions: [],
      history: [],
      dlptResults: [],
      errorLog: [],
      errorEvents: [],
      chatThreads: [],
      todayPlanCompletion: {},
      vocabReminderPrefs: DEFAULT_VOCAB_REMINDER_PREFS,
    })
  ).replace(/"ilrGoals":\{[^}]*\}/, '"ilrGoals":{"listening":"3+","reading":"2+","speaking":"3+"}');
  const parsed = await parseAppBackup(file);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.data.config.ilrGoals, {listening: '3+', reading: '2+', speaking: '3'});
  assert.equal(parsed.data.vocabItems.length, SEED_VOCAB.length);
});
