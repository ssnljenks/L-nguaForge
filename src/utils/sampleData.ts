import {SEED_SAMPLE_SESSIONS, SEED_VOCAB} from '../data/seedData.ts';
import type {ErrorEvent, OpiSession, VocabItem} from '../types.ts';
import {SAMPLE_SESSION_ID_PREFIX} from './errorPatterns.ts';
import {sanitizeSessions, sanitizeVocabItems, storedVocabNeedsFsrsMigration} from './storageSchemas.ts';
import {loadLegacyFsrsMigrator} from './vocabFsrsLoader.ts';

/**
 * Demo data for Settings › Load sample data. Every record gets the `sample-` ID prefix, which is how the app tells
 * it apart from the learner's own data: sample sessions never count toward the ILR profile (computeSpeakingEstimate
 * and deriveUserSkillProfile skip them), error events tied to them are never stored (so the error log and recurring
 * patterns never see them), and Remove sample data deletes exactly these records.
 */

export const SAMPLE_ID_PREFIX = SAMPLE_SESSION_ID_PREFIX;

export function isSampleId(id: string | undefined): boolean {
  return typeof id === 'string' && id.startsWith(SAMPLE_ID_PREFIX);
}

export interface SampleDataSlice {
  vocabItems: VocabItem[];
  sessions: OpiSession[];
  errorEvents: ErrorEvent[];
}

/** The sample words and sessions, with sample IDs, scheduled like any new deck. */
export async function buildSampleData(nowIso = new Date().toISOString()): Promise<{
  vocabItems: VocabItem[];
  sessions: OpiSession[];
}> {
  const rawVocab = SEED_VOCAB.map((item) => ({
    ...item,
    id: isSampleId(item.id) ? item.id : `${SAMPLE_ID_PREFIX}${item.id}`,
    createdAt: nowIso,
  }));
  if (storedVocabNeedsFsrsMigration(rawVocab)) await loadLegacyFsrsMigrator();
  const vocabItems = sanitizeVocabItems(JSON.parse(JSON.stringify(rawVocab))) ?? [];
  const sessions = (sanitizeSessions(JSON.parse(JSON.stringify(SEED_SAMPLE_SESSIONS))) ?? []).map((s) => ({
    ...s,
    id: isSampleId(s.id) ? s.id : `${SAMPLE_ID_PREFIX}${s.id}`,
  }));
  return {vocabItems, sessions};
}

export function hasSampleData(state: Pick<SampleDataSlice, 'vocabItems' | 'sessions'>): boolean {
  return state.vocabItems.some((v) => isSampleId(v.id)) || state.sessions.some((s) => isSampleId(s.id));
}

/** Adds the sample records the learner doesn't already have; never changes or removes their own data. */
export function addSampleData<T extends SampleDataSlice>(
  current: T,
  sample: {vocabItems: VocabItem[]; sessions: OpiSession[]}
): T {
  const vocabIds = new Set(current.vocabItems.map((v) => v.id));
  const vocabTerms = new Set(current.vocabItems.map((v) => `${v.language}:${v.term.toLowerCase()}`));
  const sessionIds = new Set(current.sessions.map((s) => s.id));
  return {
    ...current,
    vocabItems: [
      ...current.vocabItems,
      ...sample.vocabItems.filter(
        (v) => !vocabIds.has(v.id) && !vocabTerms.has(`${v.language}:${v.term.toLowerCase()}`)
      ),
    ],
    sessions: [...current.sessions, ...sample.sessions.filter((s) => !sessionIds.has(s.id))],
  };
}

/** Removes every sample record (and any error event tied to a sample session); the learner's own data stays. */
export function removeSampleData<T extends SampleDataSlice>(current: T): T {
  return {
    ...current,
    vocabItems: current.vocabItems.filter((v) => !isSampleId(v.id)),
    sessions: current.sessions.filter((s) => !isSampleId(s.id)),
    errorEvents: current.errorEvents.filter((e) => !isSampleId(e.sessionId)),
  };
}

/** Error events from practice on a sample session are dropped before they reach the error log. */
export function withoutSampleErrorEvents<T extends Pick<ErrorEvent, 'sessionId'>>(events: readonly T[]): T[] {
  return events.filter((e) => !isSampleId(e.sessionId));
}
