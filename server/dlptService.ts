import {Type} from '@google/genai';
import type {
  BriefDrillQuestion,
  DlptPassagePayload,
  DlptPracticeLevel,
  DlptSkill,
  TargetLanguage,
} from '../src/types.ts';
import {countWords, excerptForLevel} from '../src/utils/dlptPassage.ts';
import {questionsForLevel} from '../src/utils/dlptSession.ts';
import {MODELS} from './config.ts';
import {type BriefService, type StoredBriefItem, validateDlptQuestions} from './briefService.ts';
import {UserFacingError} from './errors.ts';
import {BUDGETS, type GenerateStructured, ThinkingLevel} from './gemini.ts';
import {createUntrustedFence} from './untrustedContent.ts';

export const DLPT_QUESTIONS_EMPTY_MESSAGE = 'Could not write DLPT practice questions for this passage.';
export const PASSAGE_TOO_SHORT_MESSAGE =
  'This story’s feed text is too short for a passage at this level. Another passage will be used.';
export const NO_VALID_QUESTIONS_MESSAGE =
  'The questions written for this passage did not pass the quality checks. Another passage will be used.';

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 300;

const LANGUAGE_NAMES: Record<TargetLanguage, string> = {es: 'Spanish', pt: 'Portuguese'};

export interface DlptQuestionRequest {
  itemId: string;
  passageText: string;
  orientationLine: string;
  language: TargetLanguage;
  skill: DlptSkill;
  level: DlptPracticeLevel;
  count: number;
}

/** Writes DLPT-style questions about a real passage and keeps only the ones that pass validation. */
export async function generateDlptQuestions(
  req: DlptQuestionRequest,
  generate: GenerateStructured
): Promise<BriefDrillQuestion[]> {
  const fence = createUntrustedFence();
  const skillLabel = req.skill === 'listening' ? 'Listening' : 'Reading';
  const prompt = `You write practice items in the style of the Defense Language Proficiency Test (DLPT5) ${skillLabel} Comprehension test, in English, about a ${LANGUAGE_NAMES[req.language]} passage at ILR level ${req.level}. These are practice items, not real test items.

${fence.notice}

ORIENTATION (English, shown before the passage):
${fence.wrap('ORIENTATION', req.orientationLine)}

SOURCE PASSAGE (${LANGUAGE_NAMES[req.language]}, real news text):
${fence.wrap('SOURCE_PASSAGE', req.passageText)}

Write ${req.count + 1} questions. Each has exactly 4 English choices, exactly one correct.
- questionType: one of "main_idea", "detail", "inference", "vocabulary_in_context", "speaker_attitude" (the author's or speaker's tone or purpose).
- correctIndex: 0 to 3.
- sourceQuote: 5 to 20 words copied exactly from the SOURCE PASSAGE that prove the answer.
- For every choice: "text", a "justification" in English (why it is right, or why it is wrong), and "trapType": "none" for the correct choice; for each wrong choice one of "mentioned_not_answer", "not_in_passage", "true_not_answer", "wrong_detail", "over_inference".
- targetVocabulary: 1 to 3 terms copied from the passage with English glosses.
The answer must come from the passage, never from outside knowledge.`;

  const response = await generate({
    model: MODELS.standard,
    contents: prompt,
    thinkingLevel: ThinkingLevel.LOW,
    responseSchema: QUESTIONS_SCHEMA,
    emptyMessage: DLPT_QUESTIONS_EMPTY_MESSAGE,
    budget: BUDGETS.standard,
  });
  return validateDlptQuestions(response.questions, req.passageText, req.count, req.itemId).validQuestions;
}

export const QUESTIONS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    questions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          questionEnglish: {type: Type.STRING},
          questionType: {type: Type.STRING},
          correctIndex: {type: Type.INTEGER},
          sourceQuote: {type: Type.STRING},
          choices: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                text: {type: Type.STRING},
                justification: {type: Type.STRING},
                trapType: {type: Type.STRING},
              },
              required: ['text', 'justification', 'trapType'],
            },
          },
          targetVocabulary: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {term: {type: Type.STRING}, english: {type: Type.STRING}},
              required: ['term', 'english'],
            },
          },
        },
        required: ['questionEnglish', 'questionType', 'correctIndex', 'sourceQuote', 'choices', 'targetVocabulary'],
      },
    },
  },
  required: ['questions'],
};

/**
 * Builds one DLPT passage: the real source text cut to the level (a verbatim opening, never rewritten), plus
 * validated questions. Results are cached in memory per item, skill and level, so the same passage costs one
 * Gemini call for everyone for six hours.
 */
export class DlptService {
  private cache = new Map<string, {payload: DlptPassagePayload; at: number}>();
  private inFlight = new Map<string, Promise<DlptPassagePayload>>();

  private readonly briefs: BriefService;
  private readonly now: () => number;

  constructor(briefs: BriefService, now: () => number = Date.now) {
    this.briefs = briefs;
    this.now = now;
  }

  public async buildPassage(
    item: StoredBriefItem,
    skill: DlptSkill,
    level: DlptPracticeLevel,
    generate: GenerateStructured
  ): Promise<DlptPassagePayload> {
    const key = `${item.id}|${skill}|${level}`;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < CACHE_TTL_MS) return hit.payload;
    const running = this.inFlight.get(key);
    if (running) return running;
    const job = this.build(item, skill, level, generate).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, job);
    const payload = await job;
    this.remember(key, payload);
    return payload;
  }

  private async build(
    item: StoredBriefItem,
    skill: DlptSkill,
    level: DlptPracticeLevel,
    generate: GenerateStructured
  ): Promise<DlptPassagePayload> {
    const source = await this.briefs.resolveSourceText(item);
    const text = excerptForLevel(source.text, level, skill, item.language);
    if (!text) throw new UserFacingError(422, PASSAGE_TOO_SHORT_MESSAGE);
    const count = questionsForLevel(level, skill, item.language);
    const questions = await generateDlptQuestions(
      {
        itemId: `${item.id}-${skill}-${level}`,
        passageText: text,
        orientationLine: item.orientationLine,
        language: item.language,
        skill,
        level,
        count,
      },
      generate
    );
    if (questions.length === 0) throw new UserFacingError(502, NO_VALID_QUESTIONS_MESSAGE);
    return {
      passage: {
        id: item.id,
        title: item.title,
        sourceName: item.sourceName,
        sourceUrl: item.sourceUrl,
        sourceKind: item.sourceKind ?? 'feed',
        passageSource: source.source,
        language: item.language,
        dialectId: item.dialectId,
        ilrLevel: item.ilrLevel,
        targetLevel: level,
        topic: item.topic,
        orientationLine: item.orientationLine,
        text,
        words: countWords(text),
      },
      questions,
    };
  }

  private remember(key: string, payload: DlptPassagePayload): void {
    this.cache.delete(key);
    this.cache.set(key, {payload, at: this.now()});
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
