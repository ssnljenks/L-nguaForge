import type {
  AppendErrorEventsFn,
  DlptDrillResult,
  DlptQuestionOutcome,
  DlptQuestionType,
  DlptSetLength,
  DlptSkill,
  DlptTrapType,
  ErrorLogEntry,
  TargetLanguage,
} from '../types.ts';
import {DLPT_QUESTION_TYPES} from './dlptTypes.ts';
import type {DlptSessionState} from './dlptSession.ts';

/** Labels for the five DLPT question types. `speaker_attitude` covers the author's or speaker's tone or purpose. */
export const DLPT_QUESTION_TYPE_LABELS: Record<DlptQuestionType, string> = {
  main_idea: 'Main idea',
  detail: 'Detail',
  inference: 'Inference',
  speaker_attitude: 'Tone or purpose',
  vocabulary_in_context: 'Vocabulary in context',
};

export function questionTypeLabel(type: DlptQuestionType): string {
  return DLPT_QUESTION_TYPE_LABELS[type] ?? type;
}

const TRAP_LABELS: Record<DlptTrapType, string> = {
  mentioned_not_answer: 'Mentioned, not the answer',
  not_in_passage: 'Not in the passage',
  true_not_answer: 'True, but not the answer',
  wrong_detail: 'Wrong detail',
  over_inference: 'Over-inference',
};

/** The stored result of a finished DLPT tab set (answered passages only). */
export function buildDlptResult(
  s: DlptSessionState,
  opts: {id: string; completedAt: string; dialect: string; setLength: DlptSetLength}
): DlptDrillResult {
  const outcomes: DlptQuestionOutcome[] = [];
  const trapsMissed: Partial<Record<DlptTrapType, number>> = {};
  const loaded = s.lineup.filter((e) => e.payload);
  for (const entry of loaded) {
    for (const q of entry.payload?.questions ?? []) {
      const picked = s.answers[q.id];
      const answered = typeof picked === 'number';
      const correct = answered && picked === q.correctIndex;
      const trap = answered && !correct ? q.choices?.[picked]?.trapType : undefined;
      if (trap) trapsMissed[trap] = (trapsMissed[trap] ?? 0) + 1;
      outcomes.push({
        questionId: q.id,
        briefId: entry.item.id,
        ilrLevel: entry.targetLevel,
        questionType: q.questionType ?? 'detail',
        correct,
        answered,
        ...(trap ? {trapType: trap} : {}),
      });
    }
  }
  return {
    id: opts.id,
    completedAt: opts.completedAt,
    language: s.language,
    dialect: opts.dialect,
    skill: s.skill,
    mode: s.mode,
    profileId: s.rules.profileId,
    passageIds: loaded.map((e) => e.item.id),
    passageLevels: loaded.map((e) => e.targetLevel),
    totalQuestions: outcomes.length,
    correctCount: outcomes.filter((o) => o.correct).length,
    outcomes,
    trapsMissed,
    origin: 'dlpt_tab',
    targetLevel: s.level,
    setLength: opts.setLength,
    ...(s.endedEarly === 'time_up' ? {timedOut: true} : {}),
  };
}

export interface TypeAccuracy {
  type: DlptQuestionType;
  label: string;
  correct: number;
  total: number;
  pct: number;
}

/** Accuracy by question type, in a fixed order; types not asked are left out. */
export function accuracyByType(outcomes: readonly DlptQuestionOutcome[]): TypeAccuracy[] {
  return DLPT_QUESTION_TYPES.map((type) => {
    const of = outcomes.filter((o) => o.questionType === type);
    const correct = of.filter((o) => o.correct).length;
    return {
      type,
      label: questionTypeLabel(type),
      correct,
      total: of.length,
      pct: of.length ? Math.round((correct / of.length) * 100) : 0,
    };
  }).filter((t) => t.total > 0);
}

export interface MissedWord {
  term: string;
  english: string;
  /** The passage sentence the word is in (saved with it in Vocab). */
  context: string;
  passageId: string;
}

/** The sentence of `text` that contains `term` (case-insensitive), else the first 160 characters. */
export function sentenceWith(text: string, term: string): string {
  const sentences = text.split(/(?<=[.!?…])\s+/);
  const hit = sentences.find((s) => s.toLowerCase().includes(term.toLowerCase()));
  return (hit ?? text).trim().slice(0, 200);
}

/** Key words from questions the learner missed or left blank (each word once). */
export function missedVocabulary(s: DlptSessionState): MissedWord[] {
  const seen = new Set<string>();
  const out: MissedWord[] = [];
  for (const entry of s.lineup) {
    const p = entry.payload;
    if (!p) continue;
    for (const q of p.questions) {
      if (s.answers[q.id] === q.correctIndex) continue;
      for (const v of q.targetVocabulary ?? []) {
        const key = v.term.trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push({
          term: v.term.trim(),
          english: v.english,
          context: sentenceWith(p.passage.text, v.term),
          passageId: p.passage.id,
        });
      }
    }
  }
  return out;
}

type NewErrorEvent = Parameters<AppendErrorEventsFn>[0][number];

/** One error event per wrong answer, keyed by the trap the learner fell for (feeds the error log and Patterns). */
export function dlptErrorEvents(s: DlptSessionState, resultId: string): NewErrorEvent[] {
  const events: NewErrorEvent[] = [];
  for (const entry of s.lineup) {
    for (const q of entry.payload?.questions ?? []) {
      const picked = s.answers[q.id];
      if (typeof picked !== 'number' || picked === q.correctIndex) continue;
      const trap = q.choices?.[picked]?.trapType;
      if (!trap) continue;
      events.push({
        key: trap,
        source: 'dlpt',
        sessionId: resultId,
        wrong: q.options[picked],
        fix: q.options[q.correctIndex],
        quote: q.sourceQuote || q.questionEnglish || q.question,
        language: s.language,
      });
    }
  }
  return events;
}

/** Error-log entries for the same misses (summary in English, quote from the passage). */
export function dlptErrorLogEntries(
  s: DlptSessionState,
  dialect: string
): Array<Omit<ErrorLogEntry, 'id' | 'createdAt'>> {
  const entries: Array<Omit<ErrorLogEntry, 'id' | 'createdAt'>> = [];
  for (const entry of s.lineup) {
    for (const q of entry.payload?.questions ?? []) {
      const picked = s.answers[q.id];
      if (typeof picked !== 'number' || picked === q.correctIndex) continue;
      const trap = q.choices?.[picked]?.trapType;
      entries.push({
        source: 'dlpt',
        category: 'dlpt_trap',
        severity: trap === 'not_in_passage' || trap === 'over_inference' ? 'high' : 'medium',
        language: s.language,
        dialect,
        briefId: entry.item.id,
        summary: `${trap ? `${TRAP_LABELS[trap]}: ` : ''}${q.questionEnglish || q.question}`.slice(0, 240),
        learnerSpan: q.options[picked],
        ...(q.sourceQuote ? {sourceQuote: q.sourceQuote} : {}),
      });
    }
  }
  return entries;
}

export interface DlptHistoryPoint {
  id: string;
  completedAt: string;
  pct: number;
  correct: number;
  total: number;
  mode: DlptDrillResult['mode'];
  level?: string;
}

/** Past sets for one language and skill, oldest first (sample data excluded). */
export function dlptHistory(
  results: readonly DlptDrillResult[],
  language: TargetLanguage,
  skill: DlptSkill
): DlptHistoryPoint[] {
  return results
    .filter((r) => r.language === language && r.skill === skill && !r.id.startsWith('sample-') && r.totalQuestions > 0)
    .sort((a, b) => a.completedAt.localeCompare(b.completedAt))
    .map((r) => ({
      id: r.id,
      completedAt: r.completedAt,
      pct: Math.round((r.correctCount / r.totalQuestions) * 100),
      correct: r.correctCount,
      total: r.totalQuestions,
      mode: r.mode,
      level: r.targetLevel ?? r.passageLevels[0],
    }));
}

/** Change in average score between the last three sets and the three before, or null with fewer than four sets. */
export function historyTrend(points: readonly DlptHistoryPoint[]): number | null {
  if (points.length < 4) return null;
  const last = points.slice(-3);
  const before = points.slice(-6, -3);
  const avg = (xs: readonly DlptHistoryPoint[]) => xs.reduce((n, p) => n + p.pct, 0) / xs.length;
  return Math.round(avg(last) - avg(before));
}
