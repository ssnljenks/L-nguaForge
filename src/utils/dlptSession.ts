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
import {computeNextAdaptiveLevel, ILR_RANK} from './dlptRules.ts';
import {DLPT_LENGTHS, FULL_TEST_MINUTES, FULL_TEST_QUESTIONS, toPracticeLevel} from './dlptSetup.ts';
import {type DlptTabRules, getDlptTabRules, getMaxQuestionsPerPassage} from './dlptTabRules.ts';

/**
 * Questions per passage at a level. The guides say the number "is related to the length and complexity of that
 * passage", capped per language and skill (ES reading 5, listening 3; PT reading 4, listening 2).
 */
export function questionsForLevel(level: BriefIlrLevel, skill: DlptSkill, language: TargetLanguage): number {
  const byLevel: Record<BriefIlrLevel, number> =
    skill === 'reading'
      ? {'1': 1, '1+': 2, '2': 2, '2+': 3, '3': 4, '3+': 5}
      : {'1': 1, '1+': 2, '2': 2, '2+': 3, '3': 3, '3+': 3};
  return Math.max(1, Math.min(byLevel[level], getMaxQuestionsPerPassage(language, skill)));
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

/** The unused pool item closest to `level` (newest first among equals). */
export function pickClosestItem(
  pool: readonly DlptPoolItem[],
  used: ReadonlySet<string>,
  level: BriefIlrLevel
): DlptPoolItem | null {
  let best: DlptPoolItem | null = null;
  for (const item of pool) {
    if (used.has(item.id)) continue;
    if (
      !best ||
      levelDistance(item.ilrLevel, level) < levelDistance(best.ilrLevel, level) ||
      (levelDistance(item.ilrLevel, level) === levelDistance(best.ilrLevel, level) &&
        item.publishedAt > best.publishedAt)
    ) {
      best = item;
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
    planned: rules.adaptive ? Math.min(planned, params.pool.length) : lineupItems.length,
    intended: planned,
    answers: {},
    flagged: {},
    audioDone: {},
    stage: lineupItems.length === 0 ? 'finished' : 'running',
    fromReview: false,
    endedEarly: lineupItems.length === 0 ? 'pool_exhausted' : undefined,
    droppedIds: [],
  };
}

export type DlptSessionAction =
  | {type: 'loaded'; id: string; payload: DlptPassagePayload}
  | {type: 'loadFailed'; id: string; error: string}
  /** Drop the current passage (it can't load or play) and take the next candidate. */
  | {type: 'drop'; id: string}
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

function replacementFor(s: DlptSessionState, level: BriefIlrLevel): DlptPoolItem | null {
  return pickClosestItem(s.pool, usedIds(s), level);
}

function finishOrReview(s: DlptSessionState): DlptSessionState {
  if (s.rules.endReview) return {...s, stage: 'review', fromReview: false};
  return {...s, stage: 'finished'};
}

export function dlptSessionReducer(s: DlptSessionState, a: DlptSessionAction): DlptSessionState {
  switch (a.type) {
    case 'loaded':
      return {
        ...s,
        lineup: s.lineup.map((e) => (e.item.id === a.id ? {...e, payload: a.payload, error: undefined} : e)),
      };
    case 'loadFailed':
      return {...s, lineup: s.lineup.map((e) => (e.item.id === a.id ? {...e, error: a.error} : e))};
    case 'drop': {
      const at = s.lineup.findIndex((e) => e.item.id === a.id);
      if (at < 0 || s.lineup[at].payload?.questions.some((q) => typeof s.answers[q.id] === 'number')) return s;
      const entry = s.lineup[at];
      const droppedIds = [...s.droppedIds, a.id];
      const replacement = replacementFor({...s, droppedIds}, entry.targetLevel);
      if (replacement) {
        const lineup = [...s.lineup];
        lineup[at] = {item: replacement, targetLevel: entry.targetLevel};
        return {...s, lineup, droppedIds};
      }
      const lineup = s.lineup.filter((_, i) => i !== at);
      const planned = Math.max(0, s.planned - 1);
      const next: DlptSessionState = {
        ...s,
        lineup,
        planned,
        droppedIds,
        endedEarly: 'pool_exhausted',
        index: Math.min(s.index, Math.max(0, lineup.length - 1)),
      };
      if (lineup.length === 0) return {...next, stage: 'finished'};
      if (at >= lineup.length) return finishOrReview(next);
      return next;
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
