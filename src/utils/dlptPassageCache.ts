import type {
  BriefDrillQuestion,
  DlptPassagePayload,
  DlptPoolItem,
  DlptPracticeLevel,
  DlptSkill,
  TargetLanguage,
} from '../types.ts';
import {isBriefIlrLevel} from './briefLevels.ts';

/**
 * Passages saved on this device so a set still works offline. Only what a set showed is kept: the passage excerpt
 * (never a full article), its source and link, and its questions. Entries expire after 7 days; at most 30 are kept.
 * Cleared by Settings › Reset all data like every other linguaforge_ key.
 */
export const DLPT_PASSAGE_CACHE_KEY = 'linguaforge_dlpt_passages_v1';
export const DLPT_PASSAGE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DLPT_PASSAGE_CACHE_MAX = 30;

export interface CachedDlptPassage {
  skill: DlptSkill;
  level: DlptPracticeLevel;
  savedAt: number;
  payload: DlptPassagePayload;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function isQuestion(raw: unknown): raw is BriefDrillQuestion {
  const q = raw as BriefDrillQuestion;
  return (
    Boolean(q) &&
    typeof q.id === 'string' &&
    typeof q.question === 'string' &&
    Array.isArray(q.options) &&
    q.options.length === 4 &&
    q.options.every((o) => typeof o === 'string') &&
    Number.isInteger(q.correctIndex) &&
    q.correctIndex >= 0 &&
    q.correctIndex <= 3
  );
}

function isEntry(raw: unknown): raw is CachedDlptPassage {
  const e = raw as CachedDlptPassage;
  const p = e?.payload?.passage;
  return (
    Boolean(e) &&
    (e.skill === 'reading' || e.skill === 'listening') &&
    isBriefIlrLevel(e.level) &&
    typeof e.savedAt === 'number' &&
    Boolean(p) &&
    typeof p.id === 'string' &&
    typeof p.text === 'string' &&
    p.text.length > 0 &&
    typeof p.sourceName === 'string' &&
    (p.language === 'es' || p.language === 'pt') &&
    Array.isArray(e.payload.questions) &&
    e.payload.questions.length > 0 &&
    e.payload.questions.every(isQuestion)
  );
}

export function readPassageCache(now = Date.now(), store: StorageLike | null = storage()): CachedDlptPassage[] {
  if (!store) return [];
  try {
    const parsed: unknown = JSON.parse(store.getItem(DLPT_PASSAGE_CACHE_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isEntry).filter((e) => now - e.savedAt < DLPT_PASSAGE_CACHE_TTL_MS);
  } catch {
    return [];
  }
}

export function savePassage(
  payload: DlptPassagePayload,
  skill: DlptSkill,
  level: DlptPracticeLevel,
  now = Date.now(),
  store: StorageLike | null = storage()
): void {
  if (!store) return;
  const others = readPassageCache(now, store).filter(
    (e) => !(e.payload.passage.id === payload.passage.id && e.skill === skill && e.level === level)
  );
  const next = [{skill, level, savedAt: now, payload}, ...others].slice(0, DLPT_PASSAGE_CACHE_MAX);
  try {
    store.setItem(DLPT_PASSAGE_CACHE_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: the set still works online.
  }
}

/** A saved passage for this item and skill, preferring the requested level. */
export function findCachedPassage(
  id: string,
  skill: DlptSkill,
  level: DlptPracticeLevel,
  now = Date.now(),
  store: StorageLike | null = storage()
): DlptPassagePayload | null {
  const matches = readPassageCache(now, store).filter((e) => e.payload.passage.id === id && e.skill === skill);
  return (matches.find((e) => e.level === level) ?? matches[0])?.payload ?? null;
}

/** Offline pool: saved passages for this language and skill, rated at the level they were cut for. */
export function cachedPool(
  language: TargetLanguage,
  skill: DlptSkill,
  now = Date.now(),
  store: StorageLike | null = storage()
): DlptPoolItem[] {
  const seen = new Set<string>();
  const items: DlptPoolItem[] = [];
  for (const e of readPassageCache(now, store)) {
    const p = e.payload.passage;
    if (p.language !== language || e.skill !== skill || seen.has(p.id)) continue;
    seen.add(p.id);
    items.push({
      id: p.id,
      title: p.title,
      sourceName: p.sourceName,
      sourceUrl: p.sourceUrl,
      ...(p.author ? {author: p.author} : {}),
      ...(p.licenseName ? {licenseName: p.licenseName} : {}),
      ...(p.licenseUrl ? {licenseUrl: p.licenseUrl} : {}),
      sourceKind: p.sourceKind,
      ...(p.attribution ? {attribution: p.attribution} : {}),
      // A saved library clip can be replayed offline only at the level its saved questions were approved for.
      ...(p.sourceKind === 'audio_library' ? {preparedLevels: [e.level]} : {}),
      language: p.language,
      dialectId: p.dialectId,
      ilrLevel: e.level,
      topic: p.topic,
      publishedAt: new Date(e.savedAt).toISOString(),
      orientationLine: p.orientationLine,
    });
  }
  return items;
}
