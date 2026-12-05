import type {
  BriefIlrLevel,
  BriefTopic,
  DlptDrillMode,
  DlptPassagePayload,
  DlptPoolItem,
  DlptPracticeLevel,
  DlptSetLength,
  DlptSkill,
  TargetLanguage,
} from '../types.ts';
import {countParagraphs, countWords} from './dlptPassage.ts';
import {computeNextAdaptiveLevel, ILR_RANK} from './dlptRules.ts';
import {DLPT_LENGTHS, FULL_TEST_MINUTES, FULL_TEST_QUESTIONS, toPracticeLevel} from './dlptSetup.ts';
import {type DlptTabRules, getDlptTabRules, getMaxQuestionsPerPassage} from './dlptTabRules.ts';

/**
 * Target questions per passage at a level. The guides say the number "is related to the length and complexity of that
 * passage", capped per language and skill (ES reading 5, listening 3; PT reading 4, listening 2). In practice, even
 * multi-paragraph Level 3 passages typically carry at most 3 questions (and single-paragraph Level 2 passages at most 2).
 */
export function questionsForLevel(level: BriefIlrLevel, skill: DlptSkill, language: TargetLanguage): number {
  const byLevel: Record<BriefIlrLevel, number> =
    skill === 'reading'
      ? {'1': 1, '1+': 2, '2': 2, '2+': 3, '3': 3, '3+': 3}
      : {'1': 1, '1+': 2, '2': 2, '2+': 2, '3': 3, '3+': 3};
  return Math.max(1, Math.min(byLevel[level], getMaxQuestionsPerPassage(language, skill)));
}

/**
 * Questions to generate for a specific verbatim excerpt, scaling down when a passage is short or single-paragraph:
 * - Very short passages (< 35 words): 1 question max.
 * - Single-paragraph or shorter reading passages (< 2 paragraphs or < 165 words): at most 2 questions.
 * - Multi-paragraph Level 2+/3 reading passages (>= 2 paragraphs and >= 165 words): up to 3 questions (never 4).
 */
export function questionsForPassage(
  level: BriefIlrLevel,
  skill: DlptSkill,
  language: TargetLanguage,
  excerptText: string
): number {
  const levelCap = questionsForLevel(level, skill, language);
  const words = countWords(excerptText);
  if (words < 35) return 1;
  if (skill === 'reading') {
    const paragraphs = countParagraphs(excerptText);
    const lengthCap = paragraphs >= 2 && words >= 165 ? 3 : 2;
    return Math.max(1, Math.min(levelCap, lengthCap));
  }
  const listeningCap = words >= 120 ? 3 : 2;
  return Math.max(1, Math.min(levelCap, listeningCap));
}

/** Passages a set plans for: 3 (short), 8 (mini) or enough to reach the real test's question count (full). */
export function plannedPassageCount(
  length: DlptSetLength,
  level: DlptPracticeLevel,
  skill: DlptSkill,
  language: TargetLanguage
): number {
  const fixed = DLPT_LENGTHS.find((l) => l.id === length)?.passages;
  if (fixed) return fixed;
  return Math.ceil(FULL_TEST_QUESTIONS[language][skill] / questionsForLevel(level, skill, language));
}

/** The set's share of the real 3-hour limit, in seconds (never under 3 minutes). */
export function timeBudgetSeconds(plannedQuestions: number, skill: DlptSkill, language: TargetLanguage): number {
  const share = (FULL_TEST_MINUTES * plannedQuestions) / FULL_TEST_QUESTIONS[language][skill];
  return Math.max(3, Math.round(share)) * 60;
}

const levelDistance = (a: BriefIlrLevel, b: BriefIlrLevel) => Math.abs(ILR_RANK[a] - ILR_RANK[b]);

/** A reviewed library clip can be served only at the levels it has approved questions for. */
function isLibraryClip(item: DlptPoolItem): boolean {
  return item.sourceKind === 'audio_library';
}

function libraryClipReady(item: DlptPoolItem, level: BriefIlrLevel): boolean {
  return isLibraryClip(item) && (item.preparedLevels ?? []).some((l) => l === level);
}

/**
 * The unused pool item closest to `level`. Reviewed real-audio library clips prepared for this level come first; a
 * library clip without approved questions at this level is never picked. Then: closest level, authentic audio, newest.
 */
export function pickClosestItem(
  pool: readonly DlptPoolItem[],
  used: ReadonlySet<string>,
  level: BriefIlrLevel
): DlptPoolItem | null {
  let best: DlptPoolItem | null = null;
  for (const item of pool) {
    if (used.has(item.id)) continue;
    if (isLibraryClip(item) && !libraryClipReady(item, level)) continue;
    if (!best) {
      best = item;
      continue;
    }
    const itemLib = libraryClipReady(item, level) ? 1 : 0;
    const bestLib = libraryClipReady(best, level) ? 1 : 0;
    if (itemLib !== bestLib) {
      if (itemLib > bestLib) best = item;
      continue;
    }
    const dist = levelDistance(item.ilrLevel, level);
    const bestDist = levelDistance(best.ilrLevel, level);
    if (dist < bestDist) {
      best = item;
      continue;
    }
    if (dist === bestDist) {
      const itemReal = item.hasRealAudio ? 1 : 0;
      const bestReal = best.hasRealAudio ? 1 : 0;
      if (itemReal > bestReal || (itemReal === bestReal && item.publishedAt > best.publishedAt)) {
        best = item;
      }
    }
  }
  return best;
}

/** A fixed lineup: the `count` items closest to the level, easiest first (Lower-Range order). */
export function selectFixedLineup(pool: readonly DlptPoolItem[], level: BriefIlrLevel, count: number): DlptPoolItem[] {
  const used = new Set<string>();
  const picked: DlptPoolItem[] = [];
  while (picked.length < count) {
    const next = pickClosestItem(pool, used, level);
    if (!next) break;
    used.add(next.id);
    picked.push(next);
  }
  return picked
    .map((item, i) => ({item, i}))
    .sort((a, b) => ILR_RANK[a.item.ilrLevel] - ILR_RANK[b.item.ilrLevel] || a.i - b.i)
    .map(({item}) => item);
}

/** Adaptive step (DLPT5-CA), kept within the levels the tab offers (1 to 3). */
export function nextAdaptiveLevel(current: BriefIlrLevel, pageCorrect: number, pageTotal: number): DlptPracticeLevel {
  return toPracticeLevel(computeNextAdaptiveLevel(current, pageCorrect, pageTotal));
}

/** Splits text into whole sentences of at most `maxChars` (a longer sentence is split at a space). */
export function splitIntoSpeechChunks(text: string, maxChars = 1100): string[] {
  const sentences = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?…»"”])\s+(?=[A-ZÁÉÍÓÚÑÂÊÔÃÕÇ¿¡«"“0-9])/u)
    .filter(Boolean);
  const chunks: string[] = [];
  let current = '';
  const push = () => {
    if (current) chunks.push(current);
    current = '';
  };
  for (let sentence of sentences) {
    while (sentence.length > maxChars) {
      const cut = sentence.lastIndexOf(' ', maxChars);
      const at = cut > maxChars / 2 ? cut : maxChars;
      push();
      chunks.push(sentence.slice(0, at).trim());
      sentence = sentence.slice(at).trim();
    }
    if (current && current.length + 1 + sentence.length > maxChars) push();
    current = current ? `${current} ${sentence}` : sentence;
  }
  push();
  return chunks;
}

// ---------------------------------------------------------------------------
// Session state
// ---------------------------------------------------------------------------

export interface DlptLineupEntry {
  item: DlptPoolItem;
  /** The level this passage is cut and questioned for. */
  targetLevel: DlptPracticeLevel;
  payload?: DlptPassagePayload;
  error?: string;
}

export type DlptStage = 'running' | 'review' | 'finished';

export interface DlptSessionState {
  language: TargetLanguage;
  skill: DlptSkill;
  mode: DlptDrillMode;
  level: DlptPracticeLevel;
  topic: 'all' | BriefTopic;
  rules: DlptTabRules;
  pool: DlptPoolItem[];
  lineup: DlptLineupEntry[];
  index: number;
  /** Passages this set aims for (fewer when the pool runs short). */
  planned: number;
  /** Passages the chosen length asked for. */
  intended: number;
  answers: Record<string, number>;
  flagged: Record<string, boolean>;
  /** Listening: the passage's audio has finished all its plays (or Practice audio played once). */
  audioDone: Record<string, boolean>;
  stage: DlptStage;
  /** Came to this passage from the review screen (Lower-Range): Next returns to the review. */
  fromReview: boolean;
  endedEarly?: 'pool_exhausted' | 'time_up';
  /** Passages dropped because they could not be loaded or played (never picked again). */
  droppedIds: string[];
  /** Consecutive service/AI load failures (stops looping with "Try again" once it reaches 2). */
  consecutiveOutageFailures: number;
  /** Paused background preloading after an outage or rate limit until a foreground load succeeds or retries. */
  backgroundPrepPaused?: boolean;
}

export function createDlptSession(params: {
  language: TargetLanguage;
  skill: DlptSkill;
  mode: DlptDrillMode;
  level: DlptPracticeLevel;
  length: DlptSetLength;
  topic: 'all' | BriefTopic;
  pool: DlptPoolItem[];
}): DlptSessionState {
  const rules = getDlptTabRules(params.language, params.skill, params.mode);
  const planned = plannedPassageCount(params.length, params.level, params.skill, params.language);
  const lineupItems = rules.adaptive
    ? [pickClosestItem(params.pool, new Set(), params.level)].filter((x): x is DlptPoolItem => x !== null)
    : selectFixedLineup(params.pool, params.level, planned);
  const actualPlanned = rules.adaptive ? Math.min(planned, params.pool.length) : lineupItems.length;
  return {
    language: params.language,
    skill: params.skill,
    mode: params.mode,
    level: params.level,
    topic: params.topic,
    rules,
    pool: params.pool,
    lineup: lineupItems.map((item) => ({item, targetLevel: params.level})),
    index: 0,
    planned: actualPlanned,
    intended: planned,
    answers: {},
    flagged: {},
    audioDone: {},
    stage: lineupItems.length === 0 ? 'finished' : 'running',
    fromReview: false,
    endedEarly: actualPlanned < planned ? 'pool_exhausted' : undefined,
    droppedIds: [],
    consecutiveOutageFailures: 0,
    backgroundPrepPaused: false,
  };
}

export type DlptSessionAction =
  | {type: 'loaded'; id: string; payload: DlptPassagePayload}
  | {type: 'loadFailed'; id: string; error: string}
  /** Record a service/AI outage failure: swaps once on the 1st failure, stops with Try again on the 2nd in a row. */
  | {type: 'outageFailure'; id: string; error: string; isCurrent: boolean}
  /** Clear an error on a lineup entry so it can be retried. */
  | {type: 'retry'; id: string}
  /**
   * Drop a passage in the lineup (it can't load or play) and silently take the next candidate.
   * When `force` is true (explicit user skip on broken audio), any partial answers, flag, and audioDone
   * state for this passage are cleared so they are excluded from scoring.
   */
  | {type: 'drop'; id: string; force?: boolean}
  /** Discard a pool candidate that failed during adaptive background preparation before entering the lineup. */
  | {type: 'discardCandidate'; id: string}
  | {type: 'answer'; questionId: string; choice: number}
  | {type: 'flag'; id: string; flagged: boolean}
  | {type: 'audioDone'; id: string}
  | {type: 'next'}
  | {type: 'back'}
  | {type: 'review'}
  | {type: 'jump'; index: number}
  | {type: 'submit'}
  | {type: 'timeUp'};

export const currentEntry = (s: DlptSessionState): DlptLineupEntry | undefined => s.lineup[s.index];

function questionIds(entry: DlptLineupEntry | undefined): string[] {
  return entry?.payload?.questions.map((q) => q.id) ?? [];
}

/** True when the learner may answer the current passage's questions right now. */
export function canAnswer(s: DlptSessionState, questionId: string): boolean {
  if (s.stage !== 'running') return false;
  // Practice locks an answer once it is checked (feedback is shown at once).
  if (s.rules.instantFeedback && typeof s.answers[questionId] === 'number') return false;
  return questionIds(currentEntry(s)).includes(questionId);
}

/** Whether Next is shown for the current passage. */
export function canAdvance(s: DlptSessionState): boolean {
  if (s.stage !== 'running') return false;
  const entry = currentEntry(s);
  if (!entry?.payload) return false;
  if (s.rules.nextWaitsForAudio && s.skill === 'listening' && !s.audioDone[entry.item.id]) return false;
  if (s.rules.mustAnswerAllBeforeNext) {
    return questionIds(entry).every((id) => typeof s.answers[id] === 'number');
  }
  return true;
}

export function canGoBack(s: DlptSessionState): boolean {
  return s.stage === 'running' && s.rules.allowBack && s.index > 0 && !s.fromReview;
}

export function isLastPassage(s: DlptSessionState): boolean {
  return s.index + 1 >= s.planned;
}

/** Replacement for a passage that failed: closest unused item to its level, or null. */
function usedIds(s: DlptSessionState): Set<string> {
  return new Set([...s.lineup.map((e) => e.item.id), ...s.droppedIds]);
}

function unusedCount(s: DlptSessionState): number {
  const used = usedIds(s);
  let count = 0;
  for (const item of s.pool) {
    if (!used.has(item.id)) count += 1;
  }
  return count;
}

function replacementFor(s: DlptSessionState, level: BriefIlrLevel): DlptPoolItem | null {
  return pickClosestItem(s.pool, usedIds(s), level);
}

function finishOrReview(s: DlptSessionState): DlptSessionState {
  if (s.rules.endReview) return {...s, stage: 'review', fromReview: false};
  return {...s, stage: 'finished'};
}

function clearEntryState(
  s: DlptSessionState,
  entry: DlptLineupEntry
): Pick<DlptSessionState, 'answers' | 'flagged' | 'audioDone'> {
  const qIds = questionIds(entry);
  let answers = s.answers;
  if (qIds.some((id) => id in s.answers)) {
    answers = {...s.answers};
    for (const id of qIds) delete answers[id];
  }
  let flagged = s.flagged;
  if (entry.item.id in s.flagged) {
    flagged = {...s.flagged};
    delete flagged[entry.item.id];
  }
  let audioDone = s.audioDone;
  if (entry.item.id in s.audioDone) {
    audioDone = {...s.audioDone};
    delete audioDone[entry.item.id];
  }
  return {answers, flagged, audioDone};
}

export function dlptSessionReducer(s: DlptSessionState, a: DlptSessionAction): DlptSessionState {
  switch (a.type) {
    case 'loaded':
      return {
        ...s,
        consecutiveOutageFailures: 0,
        backgroundPrepPaused: false,
        lineup: s.lineup.map((e) => (e.item.id === a.id ? {...e, payload: a.payload, error: undefined} : e)),
      };
    case 'loadFailed':
      return {
        ...s,
        backgroundPrepPaused: true,
        lineup: s.lineup.map((e) => (e.item.id === a.id ? {...e, error: a.error} : e)),
      };
    case 'outageFailure': {
      if (!a.isCurrent) {
        return {
          ...s,
          consecutiveOutageFailures: s.consecutiveOutageFailures + 1,
          backgroundPrepPaused: true,
          lineup: s.lineup.map((e) => (e.item.id === a.id && !e.payload ? {...e, error: a.error} : e)),
        };
      }
      const nextCount = s.consecutiveOutageFailures + 1;
      const at = s.lineup.findIndex((e) => e.item.id === a.id);
      if (at < 0 || s.lineup[at].payload?.questions.some((q) => typeof s.answers[q.id] === 'number')) return s;
      const entry = s.lineup[at];
      const droppedIds = s.droppedIds.includes(a.id) ? s.droppedIds : [...s.droppedIds, a.id];
      const replacement = nextCount < 2 ? replacementFor({...s, droppedIds}, entry.targetLevel) : null;
      if (replacement) {
        const lineup = [...s.lineup];
        lineup[at] = {item: replacement, targetLevel: entry.targetLevel};
        const updated: DlptSessionState = {
          ...s,
          lineup,
          droppedIds,
          consecutiveOutageFailures: nextCount,
        };
        if (s.rules.adaptive) {
          const maxPossible = lineup.length + unusedCount(updated);
          const planned = Math.min(s.planned, maxPossible);
          return {
            ...updated,
            planned,
            endedEarly: planned < s.intended ? 'pool_exhausted' : s.endedEarly,
          };
        }
        return updated;
      }
      // Second failed passage in a row (or no unused replacement left): stop looping and show Try again.
      return {
        ...s,
        consecutiveOutageFailures: nextCount,
        backgroundPrepPaused: true,
        lineup: s.lineup.map((e, i) => (i === at ? {...e, error: a.error} : e)),
      };
    }
    case 'retry':
      return {
        ...s,
        consecutiveOutageFailures: 0,
        backgroundPrepPaused: false,
        lineup: s.lineup.map((e) => (e.item.id === a.id ? {...e, error: undefined} : e)),
      };
    case 'drop': {
      const at = s.lineup.findIndex((e) => e.item.id === a.id);
      if (at < 0) return s;
      const entry = s.lineup[at];
      const hasAnswers = entry.payload?.questions.some((q) => typeof s.answers[q.id] === 'number') ?? false;
      if (hasAnswers && !a.force) return s;
      const cleared = clearEntryState(s, entry);
      const droppedIds = s.droppedIds.includes(a.id) ? s.droppedIds : [...s.droppedIds, a.id];
      const replacement = replacementFor({...s, droppedIds}, entry.targetLevel);
      if (replacement) {
        const lineup = [...s.lineup];
        lineup[at] = {item: replacement, targetLevel: entry.targetLevel};
        const updated: DlptSessionState = {...s, ...cleared, lineup, droppedIds};
        if (s.rules.adaptive) {
          const maxPossible = lineup.length + unusedCount(updated);
          const planned = Math.min(s.planned, maxPossible);
          return {
            ...updated,
            planned,
            endedEarly: planned < s.intended ? 'pool_exhausted' : s.endedEarly,
          };
        }
        return updated;
      }
      const lineup = s.lineup.filter((_, i) => i !== at);
      const planned = s.rules.adaptive
        ? Math.min(Math.max(0, s.planned - 1), lineup.length + unusedCount({...s, lineup, droppedIds}))
        : lineup.length;
      const adjustedIndex = at < s.index ? Math.max(0, s.index - 1) : Math.min(s.index, Math.max(0, lineup.length - 1));
      const next: DlptSessionState = {
        ...s,
        ...cleared,
        lineup,
        planned,
        droppedIds,
        endedEarly: 'pool_exhausted',
        index: adjustedIndex,
      };
      if (lineup.length === 0) return {...next, stage: 'finished'};
      // Only finish/review if the learner was standing on the removed last passage; never interrupt an earlier passage
      // when a future background passage is dropped.
      if (s.index >= lineup.length) return finishOrReview(next);
      return next;
    }
    case 'discardCandidate': {
      if (s.droppedIds.includes(a.id) || s.lineup.some((e) => e.item.id === a.id)) return s;
      const droppedIds = [...s.droppedIds, a.id];
      const updated: DlptSessionState = {...s, droppedIds};
      if (!s.rules.adaptive) return updated;
      const maxPossible = s.lineup.length + unusedCount(updated);
      const planned = Math.min(s.planned, maxPossible);
      return {
        ...updated,
        planned,
        endedEarly: planned < s.intended ? 'pool_exhausted' : s.endedEarly,
      };
    }
    case 'answer':
      if (!canAnswer(s, a.questionId) || a.choice < 0 || a.choice > 3) return s;
      return {...s, answers: {...s.answers, [a.questionId]: a.choice}};
    case 'flag':
      if (!s.rules.allowFlag) return s;
      return {...s, flagged: {...s.flagged, [a.id]: a.flagged}};
    case 'audioDone':
      return {...s, audioDone: {...s.audioDone, [a.id]: true}};
    case 'next': {
      if (!canAdvance(s)) return s;
      if (s.fromReview) return {...s, stage: 'review', fromReview: false};
      if (s.index + 1 < s.lineup.length) return {...s, index: s.index + 1};
      if (s.rules.adaptive && s.lineup.length < s.planned) {
        const entry = currentEntry(s);
        const qs = entry?.payload?.questions ?? [];
        const correct = qs.filter((q) => s.answers[q.id] === q.correctIndex).length;
        const level = nextAdaptiveLevel(entry?.targetLevel ?? s.level, correct, qs.length);
        const item = pickClosestItem(s.pool, usedIds(s), level);
        if (item) {
          return {...s, lineup: [...s.lineup, {item, targetLevel: level}], index: s.index + 1};
        }
        return finishOrReview({...s, planned: s.lineup.length, endedEarly: 'pool_exhausted'});
      }
      return finishOrReview(s);
    }
    case 'back':
      if (!canGoBack(s)) return s;
      return {...s, index: s.index - 1};
    case 'review':
      if (!s.rules.endReview || s.stage === 'finished') return s;
      return {...s, stage: 'review', fromReview: false};
    case 'jump':
      if (s.stage !== 'review' || a.index < 0 || a.index >= s.lineup.length) return s;
      return {...s, stage: 'running', index: a.index, fromReview: true};
    case 'submit':
      return s.stage === 'finished' ? s : {...s, stage: 'finished'};
    case 'timeUp':
      // Test-like: time is up, the set ends as it stands. Practice keeps going.
      return s.mode === 'test' && s.stage !== 'finished' ? {...s, stage: 'finished', endedEarly: 'time_up'} : s;
    default:
      return s;
  }
}

// ---------------------------------------------------------------------------
// Background preparation & resilient loading helpers
// ---------------------------------------------------------------------------

export type BackgroundPrepTarget =
  | {kind: 'lineup'; index: number; item: DlptPoolItem; targetLevel: DlptPracticeLevel}
  | {kind: 'adaptive'; item: DlptPoolItem; targetLevel: DlptPracticeLevel};

/**
 * Predicts the next adaptive passage once the learner has answered every question on the current passage, so it can
 * be prepared in the background before Next is tapped (and during listening playback).
 */
export function predictNextAdaptiveTarget(
  s: DlptSessionState
): {item: DlptPoolItem; targetLevel: DlptPracticeLevel} | null {
  if (!s.rules.adaptive || s.stage !== 'running' || s.index !== s.lineup.length - 1 || s.lineup.length >= s.planned) {
    return null;
  }
  const entry = currentEntry(s);
  const qs = entry?.payload?.questions ?? [];
  if (qs.length === 0) return null;
  if (!qs.every((q) => typeof s.answers[q.id] === 'number')) return null;
  const correct = qs.filter((q) => s.answers[q.id] === q.correctIndex).length;
  const targetLevel = nextAdaptiveLevel(entry?.targetLevel ?? s.level, correct, qs.length);
  const item = pickClosestItem(s.pool, usedIds(s), targetLevel);
  return item ? {item, targetLevel} : null;
}

/**
 * Chooses the next passage to prepare in the background while the learner works on the current passage.
 * Waits until the current passage has loaded so background work never competes with the passage on screen.
 */
export function nextBackgroundTarget(s: DlptSessionState): BackgroundPrepTarget | null {
  if (s.stage !== 'running' || s.backgroundPrepPaused) return null;
  const current = currentEntry(s);
  if (!current?.payload) return null;
  // Adaptive sets (Spanish Test-like) pick the next passage from the final answers when Next is tapped;
  // preloading before then would fire speculative Gemini calls whenever the learner changes an answer.
  if (s.rules.adaptive) return null;
  const nextIdx = s.index + 1;
  const next = s.lineup[nextIdx];
  if (!next || next.payload || next.error) return null;
  return {kind: 'lineup', index: nextIdx, item: next.item, targetLevel: next.targetLevel};
}

export type PassageFailureKind = 'rate_limited' | 'replace_immediately' | 'retry_then_replace';

/** True when a failure belongs strictly to one passage (e.g. too short, missing, invalid), not a service outage. */
export function isPassageSpecificFailure(err: unknown): boolean {
  const rec = err && typeof err === 'object' ? (err as {status?: unknown; code?: unknown}) : null;
  const status = typeof rec?.status === 'number' ? rec.status : undefined;
  const code = typeof rec?.code === 'string' ? rec.code : undefined;
  return status === 422 || status === 404 || status === 400 || code === 'passage_too_short';
}

/**
 * Decides how the DLPT session should recover from a failed passage load:
 * - 429 rate limits stop and inform the learner instead of burning through the pool.
 * - 422 (too short), 404 (gone) and 400 are permanent for this passage: silently switch to another passage at once.
 * - Transient/service failures (500/502/503/504/network/timeout) retry once automatically unless the server already
 *   spent >= 20 s timing out on its own retries.
 */
export function classifyPassageFailure(err: unknown, elapsedMs = 0): PassageFailureKind {
  const rec = err && typeof err === 'object' ? (err as {status?: unknown}) : null;
  const status = typeof rec?.status === 'number' ? rec.status : undefined;
  if (status === 429) return 'rate_limited';
  if (isPassageSpecificFailure(err)) {
    return 'replace_immediately';
  }
  if (elapsedMs >= 20_000) return 'replace_immediately';
  return 'retry_then_replace';
}

export type PassageLoadResult =
  | {ok: true; payload: DlptPassagePayload; attempts: number}
  | {ok: false; kind: 'rate_limited' | 'replace'; error: string; attempts: number; isOutage?: boolean};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Loads one passage with at most one automatic retry for transient failures. Permanent per-passage failures (such as
 * a short snippet) return `kind: 'replace'` immediately with `isOutage: false` so they swap silently.
 */
export async function loadPassageWithRetry(
  loader: () => Promise<DlptPassagePayload>,
  options: {retryDelayMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void>} = {}
): Promise<PassageLoadResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const retryDelayMs = options.retryDelayMs ?? 350;

  const firstStart = now();
  try {
    const payload = await loader();
    return {ok: true, payload, attempts: 1};
  } catch (firstErr) {
    const firstKind = classifyPassageFailure(firstErr, now() - firstStart);
    const firstMsg = firstErr instanceof Error ? firstErr.message : 'This passage could not be prepared.';
    if (firstKind === 'rate_limited') {
      return {ok: false, kind: 'rate_limited', isOutage: true, error: firstMsg, attempts: 1};
    }
    if (firstKind === 'replace_immediately') {
      return {
        ok: false,
        kind: 'replace',
        isOutage: !isPassageSpecificFailure(firstErr),
        error: firstMsg,
        attempts: 1,
      };
    }
    if (retryDelayMs > 0) await sleep(retryDelayMs);
    try {
      const payload = await loader();
      return {ok: true, payload, attempts: 2};
    } catch (secondErr) {
      const secondKind = classifyPassageFailure(secondErr, 0);
      const secondMsg = secondErr instanceof Error ? secondErr.message : firstMsg;
      return {
        ok: false,
        kind: secondKind === 'rate_limited' ? 'rate_limited' : 'replace',
        isOutage: secondKind === 'rate_limited' || !isPassageSpecificFailure(secondErr),
        error: secondMsg,
        attempts: 2,
      };
    }
  }
}

export interface DlptUnanswered {
  total: number;
  /** Passage indexes with at least one blank. */
  passages: number[];
}

export function unansweredSummary(s: DlptSessionState): DlptUnanswered {
  let total = 0;
  const passages: number[] = [];
  s.lineup.forEach((entry, i) => {
    const blanks = questionIds(entry).filter((id) => typeof s.answers[id] !== 'number').length;
    total += blanks;
    if (blanks > 0) passages.push(i);
  });
  return {total, passages};
}
