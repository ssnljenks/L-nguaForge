import {Type} from '@google/genai';
import type {BriefDrillQuestion, DlptPracticeLevel, DlptQuestionType} from '../src/types.ts';
import {CHOICE_LETTERS} from '../src/utils/dlptRules.ts';
import {normalizeForSourceMatch} from './briefService.ts';
import {MODELS} from './config.ts';
import {type GenerateStructured, type RetryBudget, ThinkingLevel} from './gemini.ts';
import {log} from './logger.ts';
import {createUntrustedFence} from './untrustedContent.ts';

/** Budget for the independent second-model answer check (~15 s attempt cap, bounded so it fits inside client timeout). */
export const DLPT_VERIFY_BUDGET: RetryBudget = {
  attemptTimeoutMs: 15_000,
  totalBudgetMs: 17_000,
  maxAttempts: 2,
};

/**
 * Question types that fit each level. Level 1 tests stated facts and simple words; inference from 1+; the author's
 * or speaker's tone or purpose from 2; Level 3 drops surface-level fact lookup ('detail') in favor of nuance,
 * implicit meaning, speaker/author stance, pragmatic intent, and figurative/contextual meaning.
 */
export const QUESTION_TYPES_BY_LEVEL: Record<DlptPracticeLevel, readonly DlptQuestionType[]> = {
  '1': ['main_idea', 'detail', 'vocabulary_in_context'],
  '1+': ['main_idea', 'detail', 'inference', 'vocabulary_in_context'],
  '2': ['main_idea', 'detail', 'inference', 'vocabulary_in_context', 'speaker_attitude'],
  '2+': ['main_idea', 'detail', 'inference', 'vocabulary_in_context', 'speaker_attitude'],
  '3': ['inference', 'speaker_attitude', 'main_idea', 'vocabulary_in_context'],
};

const CATCH_ALL =
  /\b(all|none|both|neither) of the (above|these|choices|options)\b|^\s*(both|neither)\b|\b[A-D] and [A-D]\b/i;
const ENGLISH_MARKERS =
  /\b(the|what|which|who|why|how|when|where|according|is|are|does|did|to|of|in|about|passage|speaker|author)\b/i;
const QUOTED = /[«"“'‘]([^»"”'’]{2,60})[»"”'’]/g;

/** Content words only: short function words (the, a, of) would hide near-duplicates. */
function tokens(text: string): Set<string> {
  return new Set(
    normalizeForSourceMatch(text)
      .split(' ')
      .filter((w) => w.length > 3)
  );
}

function jaccard(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let both = 0;
  for (const t of ta) if (tb.has(t)) both++;
  return both / (ta.size + tb.size - both);
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

/** Why a question that passed schema validation is still not good enough, or null when it is. */
export function qualityProblem(q: BriefDrillQuestion, passage: string, level: DlptPracticeLevel): string | null {
  const stem = q.questionEnglish || q.question;
  const type = q.questionType;
  if (!type || !QUESTION_TYPES_BY_LEVEL[level].includes(type)) return `type ${type} does not fit level ${level}`;
  if (!ENGLISH_MARKERS.test(stem)) return 'stem is not in English';
  if (q.options.length !== 4 || !Number.isInteger(q.correctIndex)) return 'not 4 choices with one key';
  if (q.options.some((o) => CATCH_ALL.test(o))) return 'catch-all choice (all/none/both of the above)';
  if (q.options.some((o) => words(o) < 1)) return 'empty choice';
  const key = q.options[q.correctIndex];
  const distractors = q.options.filter((_, i) => i !== q.correctIndex);
  const meanLen = distractors.reduce((n, d) => n + d.length, 0) / distractors.length;
  // The key must not stand out by length: the classic give-away of a weak item.
  if (key.length > meanLen * 2.2 + 10 || key.length < meanLen * 0.35) return 'key length gives the answer away';
  for (const d of distractors) {
    if (jaccard(d, key) >= 0.85) return 'a distractor repeats the key';
  }
  for (let i = 0; i < distractors.length; i++) {
    for (let j = i + 1; j < distractors.length; j++) {
      if (jaccard(distractors[i], distractors[j]) >= 0.9) return 'two distractors say the same thing';
    }
  }
  if (type === 'vocabulary_in_context') {
    const normPassage = normalizeForSourceMatch(passage);
    const quoted = [...stem.matchAll(QUOTED)].map((m) => m[1]);
    const terms = [...quoted, ...(q.targetVocabulary ?? []).map((v) => v.term)];
    const inStemAndPassage = terms.some((t) => {
      const n = normalizeForSourceMatch(t);
      return n.length > 1 && normPassage.includes(n) && normalizeForSourceMatch(stem).includes(n);
    });
    if (!inStemAndPassage) return 'vocabulary item does not name a word from the passage';
  }
  return null;
}

/** Picks `count` questions, covering as many different types as possible (passage order kept). */
export function pickDiverse(questions: BriefDrillQuestion[], count: number): BriefDrillQuestion[] {
  const chosen: BriefDrillQuestion[] = [];
  const seen = new Set<string>();
  for (const q of questions) {
    if (chosen.length >= count) break;
    if (!seen.has(q.questionType ?? '')) {
      chosen.push(q);
      seen.add(q.questionType ?? '');
    }
  }
  for (const q of questions) {
    if (chosen.length >= count) break;
    if (!chosen.includes(q)) chosen.push(q);
  }
  return questions.filter((q) => chosen.includes(q));
}

export const DLPT_VERIFY_EMPTY_MESSAGE = 'Could not check the DLPT practice questions.';

const VERIFY_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    answers: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          question: {type: Type.INTEGER},
          answer: {type: Type.STRING},
          alsoDefensible: {type: Type.ARRAY, items: {type: Type.STRING}},
        },
        required: ['question', 'answer', 'alsoDefensible'],
      },
    },
  },
  required: ['answers'],
};

/**
 * A second model answers each question from the passage alone, without the key. A question is kept only when it
 * picks the key and finds no other choice defensible: one correct answer, supported by the passage. If the check
 * itself fails (outage or timeout), the questions that passed the deterministic checks are kept and the event is logged.
 */
export async function verifyAnswers(
  questions: BriefDrillQuestion[],
  passage: string,
  generate: GenerateStructured,
  options: {budget?: RetryBudget; signal?: AbortSignal} = {}
): Promise<{kept: BriefDrillQuestion[]; verified: boolean; durationMs: number}> {
  if (questions.length === 0) return {kept: [], verified: true, durationMs: 0};
  const startedAt = Date.now();
  const fence = createUntrustedFence();
  const listing = questions
    .map(
      (q, i) =>
        `${i + 1}. ${q.questionEnglish || q.question}\n${q.options.map((o, c) => `   (${CHOICE_LETTERS[c]}) ${o}`).join('\n')}`
    )
    .join('\n');
  try {
    const res = await generate({
      model: MODELS.fastLookup,
      contents: `Answer each multiple-choice question using ONLY the passage. For each question give the letter of the best answer, and list in alsoDefensible any OTHER letter that the passage would also support as a correct answer (empty when none).

${fence.notice}
${fence.wrap('SOURCE_PASSAGE', passage)}

QUESTIONS:
${fence.wrap('QUESTIONS', listing)}`,
      thinkingLevel: ThinkingLevel.MINIMAL,
      responseSchema: VERIFY_SCHEMA,
      emptyMessage: DLPT_VERIFY_EMPTY_MESSAGE,
      budget: options.budget ?? DLPT_VERIFY_BUDGET,
      signal: options.signal,
      bestEffort: true,
    });
    const byNumber = new Map<number, {answer: string; also: string[]}>();
    for (const raw of Array.isArray(res.answers) ? res.answers : []) {
      const r = raw as Record<string, unknown>;
      const n = Number(r.question);
      const letter = String(r.answer ?? '')
        .trim()
        .toUpperCase()
        .charAt(0);
      const also = Array.isArray(r.alsoDefensible)
        ? r.alsoDefensible.map((x) => String(x).trim().toUpperCase().charAt(0)).filter((x) => x !== letter)
        : [];
      if (Number.isInteger(n)) byNumber.set(n, {answer: letter, also});
    }
    const kept = questions.filter((q, i) => {
      const v = byNumber.get(i + 1);
      return v !== undefined && v.answer === CHOICE_LETTERS[q.correctIndex] && v.also.length === 0;
    });
    return {kept, verified: true, durationMs: Date.now() - startedAt};
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    log.warn('dlpt_verify_unavailable', {
      durationMs,
      questionCount: questions.length,
      message: err instanceof Error ? err.message : 'unknown',
    });
    return {kept: questions, verified: false, durationMs};
  }
}
