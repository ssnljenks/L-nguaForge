/**
 * Data-safety tests on a heavy learner's full dataset (REVIEW-2026-12-05, Part C): every list at the app's own
 * cap, every optional field filled. Backup, restore and merge must give back exactly what went in, and data from
 * an older app version must load without loss.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {DEFAULT_MISSION_CONFIG, SEED_SAMPLE_SESSIONS} from '../data/seedData.ts';
import type {AppBackupData} from './appBackup.ts';
import {createAppBackup, MAX_BACKUP_BYTES, mergeAppBackupData, parseAppBackup} from './appBackup.ts';
import {
  sanitizeChatThreads,
  sanitizeDlptResults,
  sanitizeErrorEvents,
  sanitizeErrorLogEntries,
  sanitizeHistory,
  sanitizeSessions,
  sanitizeVocabItems,
} from './storageSchemas.ts';
import {createInitialVocabFsrs} from './vocabFsrsCore.ts';
import {DEFAULT_VOCAB_REMINDER_PREFS} from './vocabReminders.ts';

const DAY = 86_400_000;
const NOW = Date.now();
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const viaStorage = (value: unknown): unknown => JSON.parse(JSON.stringify(value));
function must<T>(value: T | undefined, label: string): T {
  assert.ok(value !== undefined, `${label} is valid`);
  return value;
}

/** Everything a heavy user can have, newest first, at each cap the app enforces (App.tsx, FreeChatModule). */
function heavyUser(): AppBackupData {
  const langs = ['es', 'pt'] as const;
  const dialect = (i: number) => (i % 2 === 0 ? 'rioplatense' : 'br_bahian');
  const vocabItems = must(
    sanitizeVocabItems(
      viaStorage(
        Array.from({length: 400}, (_, i) => ({
          id: `v-${i}`,
          term: `término ${i} — “ç ã ñ”`,
          englishConcept: `concept ${i}`,
          contextSentence: `Frase de contexto número ${i}, con acentos: áéíóú.`,
          registerTag: 'Formal / Diplomatic',
          category: 'High-Register Connectors',
          language: langs[i % 2],
          dialect: dialect(i),
          domain: 'c2_comms',
          source: 'talk',
          regionTag: 'Rioplatense',
          kind: 'word',
          createdAt: iso(i * 3_600_000),
          mastery: 'practicing',
          reviewCount: i % 7,
          fsrs: createInitialVocabFsrs(NOW - i * 60_000),
        }))
      )
    ),
    'vocab'
  );
  const sessions = must(
    sanitizeSessions(
      viaStorage(
        Array.from({length: 25}, (_, i) => ({...SEED_SAMPLE_SESSIONS[0], id: `opi-${i}`, startedAt: iso(i * DAY)}))
      )
    ),
    'sessions'
  );
  const history = must(
    sanitizeHistory(
      Array.from({length: 60}, (_, i) => ({
        id: `hist-${i}`,
        module: 'vocab_recall',
        language: langs[i % 2],
        dialect: dialect(i),
        domain: 'general_policy',
        completedAt: iso(i * 7_200_000),
        summary: `Recall ${i}`,
        scoreLabel: `${i % 10}/10`,
      }))
    ),
    'history'
  );
  const dlptResults = must(
    sanitizeDlptResults(
      Array.from({length: 60}, (_, i) => ({
        id: `dlpt-${i}`,
        completedAt: iso(i * 7_200_000),
        language: langs[i % 2],
        dialect: dialect(i),
        skill: i % 3 === 0 ? 'reading' : 'listening',
        mode: i % 2 ? 'test' : 'practice',
        profileId: langs[i % 2] === 'es' ? 'dlpt5_ca' : 'dlpt5_lower_range',
        passageIds: [`p-${i}`],
        passageLevels: ['2+'],
        totalQuestions: 2,
        correctCount: 1,
        outcomes: [
          {
            questionId: `q-${i}-1`,
            briefId: `p-${i}`,
            ilrLevel: '2+',
            questionType: 'main_idea',
            correct: true,
            answered: true,
          },
          {
            questionId: `q-${i}-2`,
            briefId: `p-${i}`,
            ilrLevel: '2+',
            questionType: 'inference',
            correct: false,
            answered: true,
            trapType: 'over_inference',
          },
        ],
        trapsMissed: {over_inference: 1},
        origin: 'dlpt_tab',
        targetLevel: '2+',
        setLength: 'short',
      }))
    ),
    'dlpt'
  );
  const errorLog = must(
    sanitizeErrorLogEntries(
      Array.from({length: 200}, (_, i) => ({
        id: `errlog-${i}`,
        createdAt: iso(i * 3_600_000),
        source: 'dlpt',
        category: 'dlpt_trap',
        severity: 'medium',
        language: langs[i % 2],
        dialect: dialect(i),
        summary: `Missed detail ${i}`,
        briefId: `p-${i}`,
      }))
    ),
    'error log'
  );
  // Error events are kept oldest first (append-only log, last 500).
  const errorEvents = must(
    sanitizeErrorEvents(
      Array.from({length: 500}, (_, i) => ({
        id: `ev-${i}`,
        key: 'ser_estar',
        source: 'opi',
        sessionId: `opi-${i % 25}`,
        wrong: 'es cansado',
        fix: 'está cansado',
        language: 'es',
        at: iso((500 - i) * 3_600_000),
        quote: `Mi jefe es cansado (${i}).`,
      }))
    ),
    'error events'
  );
  const chatThreads = must(
    sanitizeChatThreads(
      Array.from({length: 20}, (_, t) => ({
        id: `talk-${t}`,
        title: `Chat ${t}`,
        language: 'es',
        dialect: 'rioplatense',
        registerMode: 'professional',
        updatedAt: iso(t * DAY),
        tutorId: 'es-ba-mateo',
        sceneId: 'asado',
        workTalk: false,
        slangLevel: 2,
        correctionMode: 'recast',
        pickedUp: [{term: 'laburo', meaning: 'work', regionTag: 'Rioplatense', kind: 'word'}],
        recastNotes: ['porteños say laburo'],
        messages: Array.from({length: 40}, (_msg, m) => ({
          id: `talk-${t}-m${m}`,
          role: m % 2 ? 'user' : 'assistant',
          text: `Mensaje ${m} del chat ${t}: ¿qué tal el laburo?`,
          timestamp: iso(t * DAY + (40 - m) * 60_000),
        })),
        savedTerms: ['laburo'],
      }))
    ),
    'chat threads'
  );
  const todayPlanCompletion: AppBackupData['todayPlanCompletion'] = {};
  for (let d = 0; d < 30; d += 1) {
    const key = new Date(NOW - d * DAY).toISOString().slice(0, 10);
    todayPlanCompletion[`${key}:es`] = {vocab: true, brief: true, speaking: true};
    todayPlanCompletion[`${key}:pt`] = {vocab: true};
  }
  return {
    config: {
      ...DEFAULT_MISSION_CONFIG,
      language: 'pt',
      dialect: 'eu_portuguese',
      workFocusEnabled: true,
      domain: 'c2_comms',
      speechRate: 1.1,
      liveVoice: 'Charon',
      liveInputMode: 'push_to_talk',
      ilrGoals: {listening: '2+', reading: '3', speaking: '2+'},
      testDate: '2027-03-15',
    },
    vocabItems,
    sessions,
    history,
    dlptResults,
    errorLog,
    errorEvents,
    chatThreads,
    todayPlanCompletion,
    vocabReminderPrefs: {...DEFAULT_VOCAB_REMINDER_PREFS, inAppToastEnabled: false},
  };
}

test('a heavy user at every cap: backup and restore give back exactly the same data', async () => {
  const before = heavyUser();
  assert.equal(before.vocabItems.length, 400);
  assert.equal(before.errorEvents.length, 500);
  const file = JSON.stringify(createAppBackup(before), null, 2);
  assert.ok(file.length < MAX_BACKUP_BYTES / 4, `backup is ${file.length} chars, far under the 10 MB restore limit`);

  const restored = await parseAppBackup(file);
  assert.equal(restored.ok, true, restored.ok ? '' : restored.error);
  if (!restored.ok) return;
  assert.deepEqual(restored.data, before);
  assert.deepEqual(restored.summary, {
    exportedAt: restored.summary.exportedAt,
    vocabCount: 400,
    sessionCount: 25,
    chatThreadCount: 20,
    drillLogCount: 120,
    errorCount: 500,
  });
});

test('merging a backup into the same data changes nothing, and merging into an empty app restores it all', async () => {
  const before = heavyUser();
  const parsed = await parseAppBackup(JSON.stringify(createAppBackup(before)));
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  assert.deepEqual(mergeAppBackupData(before, parsed.data), before);

  const empty: AppBackupData = {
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
  assert.deepEqual(mergeAppBackupData(empty, parsed.data), before);
});

test('data saved by an old app version (raw localStorage, pre-FSRS vocab, v1 keys) restores without loss', async () => {
  const snapshot = JSON.parse(
    fs.readFileSync(new URL('./__fixtures__/pre-883e95d-storage.json', import.meta.url), 'utf8')
  ) as Record<string, unknown[]>;
  const parsed = await parseAppBackup(JSON.stringify(snapshot));
  assert.equal(parsed.ok, true, parsed.ok ? '' : parsed.error);
  if (!parsed.ok) return;
  const oldVocab = snapshot.linguaforge_vocab_v1 as {term: string}[];
  assert.deepEqual(parsed.data.vocabItems.map((v) => v.term).sort(), oldVocab.map((v) => v.term).sort());
  assert.ok(
    parsed.data.vocabItems.every((v) => Boolean(v.fsrs?.dueAt)),
    'every old word gets an FSRS schedule'
  );
  assert.equal(parsed.data.sessions.length, snapshot.linguaforge_sessions_v1.length);
  assert.equal(parsed.data.history.length, snapshot.linguaforge_history_v1.length);
  assert.equal(parsed.data.chatThreads.length, snapshot.linguaforge_chat_threads_v1.length);
  assert.equal(parsed.data.config.dialect, 'rioplatense');
  assert.equal(parsed.data.config.workFocusEnabled, false, 'Work focus stays off for old data');
});
