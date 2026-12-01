import type {
  BriefIlrLevel,
  DlptDrillMode,
  DlptPracticeLevel,
  DlptSetLength,
  DlptSetup,
  DlptSkill,
  TargetLanguage,
} from '../types.ts';
import {isBriefTopic} from './briefLevels.ts';

/** Start-screen choices for the DLPT tab, remembered in localStorage (cleared by "Reset all data"). */
export const DLPT_SETUP_STORAGE_KEY = 'linguaforge_dlpt_setup_v1';

export const DLPT_PRACTICE_LEVELS: readonly DlptPracticeLevel[] = ['1', '1+', '2', '2+', '3'];

export const DEFAULT_DLPT_SETUP: DlptSetup = {
  skill: 'reading',
  level: '2',
  length: 'short',
  mode: 'practice',
  topic: 'all',
  workFocus: false,
  timer: false,
};

export function isDlptPracticeLevel(val: unknown): val is DlptPracticeLevel {
  return typeof val === 'string' && (DLPT_PRACTICE_LEVELS as readonly string[]).includes(val);
}

/** Clamps any passage level (including legacy 3+) to a level the start screen offers. */
export function toPracticeLevel(level: BriefIlrLevel): DlptPracticeLevel {
  return level === '3+' ? '3' : level;
}

/** Keeps only valid stored choices; anything missing or invalid falls back to the default. */
export function sanitizeDlptSetup(raw: unknown): DlptSetup | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const skill: DlptSkill = r.skill === 'listening' || r.skill === 'reading' ? r.skill : DEFAULT_DLPT_SETUP.skill;
  const length: DlptSetLength =
    r.length === 'short' || r.length === 'mini' || r.length === 'full' ? r.length : DEFAULT_DLPT_SETUP.length;
  const mode: DlptDrillMode = r.mode === 'practice' || r.mode === 'test' ? r.mode : DEFAULT_DLPT_SETUP.mode;
  return {
    skill,
    level: isDlptPracticeLevel(r.level) ? r.level : DEFAULT_DLPT_SETUP.level,
    length,
    mode,
    topic: r.topic === 'all' || isBriefTopic(r.topic) ? r.topic : 'all',
    workFocus: r.workFocus === true,
    timer: r.timer === true,
  };
}

export interface DlptLengthInfo {
  id: DlptSetLength;
  label: string;
  /** Passages in the set; `null` = as many as the real test's question count needs. */
  passages: number | null;
}

export const DLPT_LENGTHS: readonly DlptLengthInfo[] = [
  {id: 'short', label: 'Short', passages: 3},
  {id: 'mini', label: 'Mini test', passages: 8},
  {id: 'full', label: 'Full length', passages: null},
];

/**
 * Question counts of the real tests (familiarization guides): Spanish DLPT5-CA has at least 35 reading and 30
 * listening questions; Portuguese Lower-Range has about 60 of each. Both allow 3 hours per skill.
 */
export const FULL_TEST_QUESTIONS: Record<TargetLanguage, Record<DlptSkill, number>> = {
  es: {reading: 35, listening: 30},
  pt: {reading: 60, listening: 60},
};

export const FULL_TEST_MINUTES = 180;

export function describeLength(length: DlptSetLength, language: TargetLanguage, skill: DlptSkill): string {
  if (length === 'full') {
    return `${FULL_TEST_QUESTIONS[language][skill]} questions, 3 hours`;
  }
  const info = DLPT_LENGTHS.find((l) => l.id === length);
  return `${info?.passages ?? 3} passages`;
}

export const DLPT_MODE_INFO: Record<DlptDrillMode, {label: string; detail: string}> = {
  practice: {
    label: 'Practice',
    detail: 'Feedback and a short explanation after each question. Replay the audio as often as you like.',
  },
  test: {
    label: 'Test-like',
    detail: 'Follows the DLPT rules for your language. Feedback at the end.',
  },
};

export const SKILL_LABELS: Record<DlptSkill, string> = {listening: 'Listening', reading: 'Reading'};
