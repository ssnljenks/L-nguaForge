import {Type} from '@google/genai';
import type {
  BriefDrillQuestion,
  BriefTopic,
  DlptAudioPreference,
  DlptPassagePayload,
  DlptPracticeLevel,
  DlptQuestionType,
  DlptSkill,
  MilitaryDomain,
  TargetLanguage,
} from '../src/types.ts';
import {countWords, excerptForLevel} from '../src/utils/dlptPassage.ts';
import {questionsForPassage} from '../src/utils/dlptSession.ts';
import {MODELS} from './config.ts';
import {
  type BriefService,
  DLPT_MIN_SOURCE_WORDS,
  normalizeForSourceMatch,
  type StoredBriefItem,
  validateDlptQuestions,
} from './briefService.ts';
import {pickDiverse, QUESTION_TYPES_BY_LEVEL, qualityProblem, verifyAnswers} from './dlptQuality.ts';
import {log} from './logger.ts';
import {UserFacingError} from './errors.ts';
import {type GenerateStructured, type RetryBudget, ThinkingLevel} from './gemini.ts';
import {createUntrustedFence} from './untrustedContent.ts';

export const DLPT_QUESTIONS_EMPTY_MESSAGE = 'Could not write DLPT practice questions for this passage.';
export const PASSAGE_TOO_SHORT_MESSAGE =
  'This story’s feed text is too short for a passage at this level. Another passage will be used.';
export const NOT_PREPARED_FOR_LEVEL_MESSAGE =
  'This recording has no reviewed questions at this level. Another passage will be used.';
export const NO_VALID_QUESTIONS_MESSAGE =
  'The questions written for this passage did not pass the quality checks. Another passage will be used.';

/** Per-call timeout and one automatic retry for DLPT question writing (keeps total wall time well under client timeout). */
export const DLPT_GENERATE_BUDGET: RetryBudget = {
  attemptTimeoutMs: 18_000,
  totalBudgetMs: 34_000,
  maxAttempts: 2,
};

/** Tight budget for a single regeneration pass when quality checks reject too many items on the first pass. */
export const DLPT_REGENERATE_BUDGET: RetryBudget = {
  attemptTimeoutMs: 14_000,
  totalBudgetMs: 16_000,
  maxAttempts: 1,
};

/** Maximum time spent pre-checking on-demand article candidates when building a pool. */
const POOL_ARTICLE_CHECK_TIMEOUT_MS = 3_000;
const POOL_ARTICLE_CHECK_MAX_ITEMS = 6;
/** Hard cap on Gemini generate calls per passage (generate + verify, plus at most one regen). */
const MAX_DLPT_GEMINI_CALLS = 3;
/** Only regenerate before verifyAnswers if enough wall time remains for both regen (16s) and verify (17s) inside 60s. */
const REGENERATE_BEFORE_VERIFY_UNDER_MS = 22_000;
/** Only regenerate after verifyAnswers if enough wall time remains for regen (16s) inside the 60s client timeout. */
const REGENERATE_AFTER_VERIFY_UNDER_MS = 34_000;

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

export interface DlptQuestionGenerationMetrics {
  asked: number;
  returned: number;
  passedChecks: number;
  passedAnswerCheck: number;
  answerCheckRan: boolean;
  kept: number;
  rejected: number;
  regenerated: boolean;
  generateMs: number;
  deterministicCheckMs: number;
  verifyMs: number;
  regenerateMs: number;
}

const TYPE_GUIDE: Record<DlptQuestionType, string> = {
  main_idea: '"main_idea": the overarching thesis, central takeaway, or communicative purpose of the whole passage',
  detail: '"detail": a concrete fact the passage states (who, what, when, where, how many)',
  inference:
    '"inference": something the author or speaker clearly implies, suggests indirectly, or expects the reader to conclude by reading between the lines (not merely restating a single sentence)',
  vocabulary_in_context:
    '"vocabulary_in_context": the nuanced, idiomatic, or figurative meaning of a specific word or phrase as used here; quote the exact target-language word or phrase in the question, e.g. In the passage, "medida" most nearly means',
  speaker_attitude:
    '"speaker_attitude": the author\'s or speaker\'s tone, stance, skepticism, irony, concession, or rhetorical intent (e.g. why the writer mentions a particular example or contrast)',
};

const LEVEL_GUIDANCE: Record<DlptPracticeLevel, string> = {
  '1': 'ILR Level 1 focus: concrete, explicitly stated facts in everyday notices or short announcements, plus basic high-frequency words in context.',
  '1+': 'ILR Level 1+ focus: straightforward factual statements, clear central topic, simple cause-and-effect, and plain everyday expressions.',
  '2': 'ILR Level 2 focus: factual news reporting—concrete events, who did what and why, clear main idea, and straightforward inference directly anchored in stated facts.',
  '2+': "ILR Level 2+ focus: combining stated facts across paragraphs with emerging implicit meaning, contrasting viewpoints, and the writer's or speaker's purpose.",
  '3': 'ILR Level 3 focus (DLPT5 / GLOSS style): test NUANCE, IMPLICIT MEANING, AND CONTEXT—what the author or a quoted person actually means between the lines, their tone/attitude/skepticism/irony, rhetorical purpose (why an example, concession, or contrast is included), subtle idiomatic or figurative connotation in context, and synthesis across multiple paragraphs. Do NOT write simple literal fact-lookup questions (such as "According to the passage, what is happening in X?" or basic date/number recall).',
};

function buildQuestionPrompt(req: DlptQuestionRequest, asked: number, avoidStems: string[] = []): string {
  const fence = createUntrustedFence();
  const skillLabel = req.skill === 'listening' ? 'Listening' : 'Reading';
  const types = QUESTION_TYPES_BY_LEVEL[req.level];
  const avoidBlock =
    avoidStems.length > 0
      ? `\n\nDo NOT repeat or paraphrase any of these already-written questions:\n${avoidStems.map((s) => `- ${s}`).join('\n')}`
      : '';
  return `You write practice items in the style of the Defense Language Proficiency Test (DLPT5) ${skillLabel} Comprehension test, in English, about a ${LANGUAGE_NAMES[req.language]} passage at ILR level ${req.level}. These are practice items, not real DLPT items.

${LEVEL_GUIDANCE[req.level]}

${fence.notice}

ORIENTATION (English, shown before the passage):
${fence.wrap('ORIENTATION', req.orientationLine)}

SOURCE PASSAGE (${LANGUAGE_NAMES[req.language]}, real news text${req.skill === 'listening' ? ', heard twice, not read' : ''}):
${fence.wrap('SOURCE_PASSAGE', req.passageText)}

Write ${asked} questions. Use different question types across the set, chosen from these (level ${req.level}):
${types.map((t) => `- ${TYPE_GUIDE[t]}`).join('\n')}${avoidBlock}

Each question:
- Is in English, as a complete question or an incomplete statement (e.g. "According to the passage, the new rule is meant to").
- Has exactly 4 English choices of similar length and style, exactly ONE of them correct.
- Wrong choices are plausible to a learner who half-understood: they reuse people, places or numbers from the passage but get them wrong, state something true that does not answer the question, take an ironic or figurative remark literally, or go beyond what the passage supports. Never use "all of the above", "none of the above" or "both".
- The correct answer must be supported by the passage itself, never by outside knowledge.
- sourceQuote: 5 to 20 words copied exactly from the SOURCE PASSAGE that prove the answer.
- correctIndex: 0 to 3 (vary its position across questions).
- For every choice: "text"; a crisp one-sentence "justification" in plain English pointing to the passage; "trapType": "none" for the correct choice, and for each wrong choice one of "mentioned_not_answer", "not_in_passage", "true_not_answer", "wrong_detail", "over_inference".
- targetVocabulary: 1 to 3 words or short phrases copied exactly from the passage that a learner needs for this question, with English glosses.`;
}

function runDeterministicChecks(
  rawQuestions: unknown,
  req: DlptQuestionRequest,
  maxValidate: number,
  seenStems: Set<string>,
  idSuffix = ''
): {good: BriefDrillQuestion[]; rejected: number; durationMs: number} {
  const startedAt = Date.now();
  const valid = validateDlptQuestions(rawQuestions, req.passageText, maxValidate, `${req.itemId}${idSuffix}`);
  const passageNorm = normalizeForSourceMatch(req.passageText);
  let rejected = valid.rejectionReasons.length;
  const good = valid.validQuestions
    .map((q) => ({
      ...q,
      // Only vocabulary that really occurs in the passage goes to the learner's Vocab.
      targetVocabulary: (q.targetVocabulary ?? []).filter((v) => passageNorm.includes(normalizeForSourceMatch(v.term))),
    }))
    .filter((q) => {
      const stemKey = normalizeForSourceMatch(q.questionEnglish || q.question);
      const problem = seenStems.has(stemKey) ? 'duplicate question' : qualityProblem(q, req.passageText, req.level);
      seenStems.add(stemKey);
      if (problem) rejected += 1;
      return !problem;
    });
  return {good, rejected, durationMs: Date.now() - startedAt};
}

/**
 * Selects up to `count` questions, always taking verified items first (preferring verified when enough exist)
 * and filling remaining slots with diverse deterministically valid items only when needed.
 */
function selectPreferredQuestions(
  verified: BriefDrillQuestion[],
  unverified: BriefDrillQuestion[],
  count: number
): BriefDrillQuestion[] {
  if (verified.length >= count) {
    return pickDiverse(verified, count);
  }
  const chosenVerified = pickDiverse(verified, count);
  const needed = count - chosenVerified.length;
  if (needed <= 0 || unverified.length === 0) return chosenVerified;
  const seenTypes = new Set(chosenVerified.map((q) => q.questionType ?? ''));
  const fill: BriefDrillQuestion[] = [];
  for (const q of unverified) {
    if (fill.length >= needed) break;
    if (!seenTypes.has(q.questionType ?? '')) {
      fill.push(q);
      seenTypes.add(q.questionType ?? '');
    }
  }
  for (const q of unverified) {
    if (fill.length >= needed) break;
    if (!fill.includes(q)) fill.push(q);
  }
  return [...chosenVerified, ...fill];
}

/**
 * Internal implementation that returns both the verified questions and per-step timing metrics (no passage content).
 * Order of operations (hard-capped at 3 Gemini calls per passage):
 *   1. Generate count + 1 candidate items on MODELS.standard (gemini-3.8-flash).
 *   2. Run cheap deterministic quality checks FIRST (schema, verbatim sourceQuote, length/giveaway, duplicates, vocab).
 *   3. If deterministic checks already leave fewer than `req.count` and budget allows, regenerate once before running
 *      the second-model answer check so all candidates can be verified in one call (total: 3 calls).
 *   4. Run the independent answer check (verifyAnswers) on diverse passing candidates. If deterministic items were
 *      enough (`>= req.count`) yet verify rejected too many and a 3rd call + time remain, regenerate missing slots
 *      (total: 3 calls, preferring verified items first).
 */
async function generateDlptQuestionsWithMetrics(
  req: DlptQuestionRequest,
  generate: GenerateStructured,
  now: () => number = Date.now
): Promise<{questions: BriefDrillQuestion[]; metrics: DlptQuestionGenerationMetrics}> {
  const overallStart = now();
  const asked = Math.max(req.count + 1, 2);
  const seenStems = new Set<string>();
  let geminiCalls = 0;
  const runGenerate: GenerateStructured = (promptReq) => {
    if (geminiCalls >= MAX_DLPT_GEMINI_CALLS) {
      throw new Error('DLPT passage Gemini call limit reached');
    }
    geminiCalls += 1;
    return generate(promptReq);
  };

  const genStart = now();
  const response = await runGenerate({
    model: MODELS.standard,
    contents: buildQuestionPrompt(req, asked),
    thinkingLevel: ThinkingLevel.LOW,
    responseSchema: QUESTIONS_SCHEMA,
    emptyMessage: DLPT_QUESTIONS_EMPTY_MESSAGE,
    budget: DLPT_GENERATE_BUDGET,
  });
  const generateMs = now() - genStart;

  const returnedFirst = Array.isArray(response.questions) ? response.questions.length : 0;
  const firstDet = runDeterministicChecks(response.questions, req, asked + 4, seenStems);

  let totalAsked = asked;
  let totalReturned = returnedFirst;
  let totalPassedChecks = firstDet.good.length;
  let totalRejected = firstDet.rejected;
  let totalDeterministicMs = firstDet.durationMs;
  let totalVerifyMs = 0;
  let regenerated = false;
  let regenerateMs = 0;
  let answerCheckRan = false;
  let verifiedPool: BriefDrillQuestion[] = [];
  let unverifiedPool: BriefDrillQuestion[] = [];

  const runRegen = async (candidatesSoFar: BriefDrillQuestion[]): Promise<BriefDrillQuestion[]> => {
    const missing = Math.max(1, req.count - candidatesSoFar.length);
    const regenAsked = Math.max(missing + 1, 2);
    const avoidStems = candidatesSoFar.map((q) => q.questionEnglish || q.question);
    const regenStart = now();
    try {
      regenerated = true;
      totalAsked += regenAsked;
      const regenResponse = await runGenerate({
        model: MODELS.standard,
        contents: buildQuestionPrompt(req, regenAsked, avoidStems),
        thinkingLevel: ThinkingLevel.LOW,
        responseSchema: QUESTIONS_SCHEMA,
        emptyMessage: DLPT_QUESTIONS_EMPTY_MESSAGE,
        budget: DLPT_REGENERATE_BUDGET,
      });
      regenerateMs = now() - regenStart;
      totalReturned += Array.isArray(regenResponse.questions) ? regenResponse.questions.length : 0;
      const secondDet = runDeterministicChecks(regenResponse.questions, req, regenAsked + 4, seenStems, '-r');
      totalDeterministicMs += secondDet.durationMs;
      totalPassedChecks += secondDet.good.length;
      totalRejected += secondDet.rejected;
      return secondDet.good;
    } catch (err) {
      regenerateMs = now() - regenStart;
      log.warn('dlpt_regenerate_failed', {
        itemId: req.itemId,
        level: req.level,
        skill: req.skill,
        regenerateMs,
        existingKept: candidatesSoFar.length,
        message: err instanceof Error ? err.message : 'unknown',
      });
      return [];
    }
  };

  if (
    firstDet.good.length < req.count &&
    now() - overallStart < REGENERATE_BEFORE_VERIFY_UNDER_MS &&
    geminiCalls < MAX_DLPT_GEMINI_CALLS - 1
  ) {
    // Deterministic checks left us short: regenerate first, then run one combined verifyAnswers (3 calls max).
    const regenGood = await runRegen(firstDet.good);
    const combined = [...firstDet.good, ...regenGood];
    const toVerify = pickDiverse(combined, Math.min(combined.length, req.count + 2));
    if (toVerify.length > 0 && geminiCalls < MAX_DLPT_GEMINI_CALLS) {
      const checked = await verifyAnswers(toVerify, req.passageText, runGenerate);
      totalVerifyMs += checked.durationMs;
      answerCheckRan = checked.verified;
      if (checked.verified) {
        totalRejected += toVerify.length - checked.kept.length;
        verifiedPool = checked.kept;
      } else {
        unverifiedPool = checked.kept;
      }
    }
  } else {
    const toVerify = pickDiverse(firstDet.good, Math.min(firstDet.good.length, req.count + 2));
    if (toVerify.length > 0 && geminiCalls < MAX_DLPT_GEMINI_CALLS) {
      const checked = await verifyAnswers(toVerify, req.passageText, runGenerate);
      totalVerifyMs += checked.durationMs;
      answerCheckRan = checked.verified;
      if (checked.verified) {
        totalRejected += toVerify.length - checked.kept.length;
        verifiedPool = checked.kept;
      } else {
        unverifiedPool = checked.kept;
      }
    }

    // If the answer check itself dropped too many verified items and the 3rd call + time budget remain, recover
    // remaining slots via one regen pass (never exceeding the 3-call cap; verified items remain preferred).
    if (
      verifiedPool.length + unverifiedPool.length < req.count &&
      geminiCalls < MAX_DLPT_GEMINI_CALLS &&
      now() - overallStart < REGENERATE_AFTER_VERIFY_UNDER_MS
    ) {
      const regenGood = await runRegen([...verifiedPool, ...unverifiedPool]);
      unverifiedPool = [...unverifiedPool, ...regenGood];
    }
  }

  const kept = selectPreferredQuestions(verifiedPool, unverifiedPool, req.count);
  const metrics: DlptQuestionGenerationMetrics = {
    asked: totalAsked,
    returned: totalReturned,
    passedChecks: totalPassedChecks,
    passedAnswerCheck: verifiedPool.length,
    answerCheckRan: answerCheckRan && kept.every((q) => verifiedPool.includes(q)),
    kept: kept.length,
    rejected: totalRejected,
    regenerated,
    generateMs,
    deterministicCheckMs: totalDeterministicMs,
    verifyMs: totalVerifyMs,
    regenerateMs,
  };

  log.info('dlpt_questions', {
    itemId: req.itemId,
    language: req.language,
    skill: req.skill,
    level: req.level,
    ...metrics,
  });

  return {questions: kept, metrics};
}

/**
 * Writes DLPT-style questions about a real passage and keeps only those that pass every check: schema and source
 * grounding (validateDlptQuestions), item quality (qualityProblem) and an independent answer check (verifyAnswers).
 */
export async function generateDlptQuestions(
  req: DlptQuestionRequest,
  generate: GenerateStructured
): Promise<BriefDrillQuestion[]> {
  const {questions} = await generateDlptQuestionsWithMetrics(req, generate);
  return questions;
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

export interface PreparePoolOptions {
  language: TargetLanguage;
  topic?: BriefTopic | 'all';
  workFilter?: boolean;
  userDomain?: MilitaryDomain;
  level?: DlptPracticeLevel;
  skill?: DlptSkill;
  audioPreference?: DlptAudioPreference;
  /** Desired passage count for the set; used to decide how many extra reserve candidates to pre-check. */
  targetCount?: number;
}

/**
 * Builds one DLPT passage: the real source text cut to the level (a verbatim opening, never rewritten), or a
 * verified verbatim transcript of an authentic broadcast/unit recording, plus validated questions. Results are
 * cached in memory per item, skill and level, so the same passage costs one Gemini run for everyone for six hours.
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

  /**
   * Builds a length-verified passage pool for the requested level and skill, with extra reserve candidates ready for
   * silent replacement. For Listening, authentic recordings (shared unit bank + broadcast feeds) come first.
   */
  public async preparePool(
    options: PreparePoolOptions
  ): Promise<{items: StoredBriefItem[]; practiceFallback: boolean; realAudioCount: number}> {
    const startedAt = this.now();
    const skill: DlptSkill = options.skill ?? 'reading';
    const audioPreference: DlptAudioPreference = options.audioPreference ?? 'prefer_real';
    const initial = this.briefs.getDlptPool({
      language: options.language,
      topic: options.topic,
      workFilter: options.workFilter,
      userDomain: options.userDomain,
      level: options.level,
      skill,
      audioPreference,
    });

    let items = initial.items;
    let practiceFallback = initial.practiceFallback;
    let droppedTooShortCount = initial.droppedTooShortCount;
    let articleCheckedCount = 0;

    if (options.level && !practiceFallback) {
      const level = options.level;
      const desiredWithBuffer = (options.targetCount ?? 8) + 4;
      const ready: StoredBriefItem[] = [];
      const needsFetch: StoredBriefItem[] = [];

      for (const item of items) {
        if (item.sourceKind === 'audio_library') {
          // Reviewed library clips serve only the levels they have approved questions for.
          if (skill === 'listening' && (item.libraryQuestions?.[level]?.length ?? 0) > 0) ready.push(item);
          continue;
        }
        if (skill === 'listening' && this.briefs.isRealAudioCandidate(item)) {
          // Real audio clips are prepared offline, so their verified transcript is already here.
          const transcript = item.transcript ?? '';
          const enoughWords =
            audioPreference === 'real_only'
              ? countWords(transcript) >= DLPT_MIN_SOURCE_WORDS
              : excerptForLevel(transcript, level, skill, item.language) !== null;
          if (enoughWords) {
            ready.push(item);
          } else {
            droppedTooShortCount += 1;
          }
          continue;
        }
        const rawText = item.rawContent || item.studyExcerpt || '';
        if (excerptForLevel(rawText, level, skill, item.language) !== null) {
          ready.push(item);
        } else if (item.articleFetchAllowed) {
          needsFetch.push(item);
        } else {
          droppedTooShortCount += 1;
        }
      }

      if (ready.length < desiredWithBuffer && needsFetch.length > 0) {
        const toCheck = needsFetch.slice(
          0,
          Math.min(POOL_ARTICLE_CHECK_MAX_ITEMS, desiredWithBuffer - ready.length + 2)
        );
        articleCheckedCount = toCheck.length;
        const checked = await Promise.all(
          toCheck.map(async (candidate) => {
            try {
              const resolved = await Promise.race([
                this.briefs.resolveSourceText(candidate),
                new Promise<null>((resolve) => setTimeout(() => resolve(null), POOL_ARTICLE_CHECK_TIMEOUT_MS)),
              ]);
              if (!resolved) return null;
              return excerptForLevel(resolved.text, level, skill, candidate.language) !== null ? candidate : null;
            } catch {
              return null;
            }
          })
        );
        for (const ok of checked) {
          if (ok) ready.push(ok);
          else droppedTooShortCount += 1;
        }
      }

      if (ready.length > 0) {
        items = ready;
      } else if (skill === 'listening' && audioPreference === 'real_only') {
        items = [];
        practiceFallback = false;
      } else {
        // Every real candidate turned out too short at this level: fall back cleanly to usable practice passages.
        const allPractice = this.briefs
          .getFeed({
            language: options.language,
            mediaType: 'text',
            topic: options.topic ?? 'all',
            workFilter: options.workFilter,
            userDomain: options.userDomain,
          })
          .items.map((pub) => this.briefs.getItemById(pub.id))
          .filter(
            (stored): stored is StoredBriefItem =>
              Boolean(stored) &&
              stored!.sourceKind === 'practice' &&
              excerptForLevel(stored!.rawContent || stored!.studyExcerpt || '', level, skill, stored!.language) !== null
          );
        items = allPractice;
        practiceFallback = allPractice.length > 0;
      }
    }

    const realAudioCount =
      skill === 'listening' ? items.filter((it) => this.briefs.isRealAudioCandidate(it)).length : 0;

    log.info('dlpt_pool', {
      language: options.language,
      skill,
      level: options.level ?? 'any',
      topic: options.topic ?? 'all',
      workFilter: Boolean(options.workFilter),
      audioPreference,
      targetCount: options.targetCount,
      usableCount: items.length,
      realAudioCount,
      articleCheckedCount,
      droppedTooShortCount,
      practiceFallback,
      totalMs: this.now() - startedAt,
    });

    return {items, practiceFallback, realAudioCount};
  }

  public async buildPassage(
    item: StoredBriefItem,
    skill: DlptSkill,
    level: DlptPracticeLevel,
    generate: GenerateStructured
  ): Promise<DlptPassagePayload> {
    const startedAt = this.now();
    const key = `${item.id}|${skill}|${level}`;
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < CACHE_TTL_MS) {
      log.info('dlpt_passage_timing', {
        itemId: item.id,
        language: item.language,
        skill,
        level,
        cacheHit: true,
        outcome: 'ok',
        totalMs: this.now() - startedAt,
      });
      return hit.payload;
    }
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
    const totalStart = this.now();
    const isRealAudio = skill === 'listening' && this.briefs.isRealAudioCandidate(item);
    if (item.sourceKind === 'audio_library') return this.buildFromLibrary(item, skill, level, totalStart);

    const workingItem = item;
    let source: {text: string; source: 'rss' | 'article' | 'practice' | 'transcript'};
    const resolveStart = this.now();

    if (isRealAudio) {
      // Real recordings are served only once they are prepared offline (verified transcript and clip bounds).
      // Nothing is ever transcribed while a learner waits: isRealAudioCandidate already requires the transcript.
      source = {text: workingItem.transcript ?? '', source: 'transcript'};
    } else {
      source = await this.briefs.resolveSourceText(workingItem);
    }

    const sourceResolveMs = this.now() - resolveStart;
    const sourceWords = countWords(source.text);

    const excerptStart = this.now();
    // For authentic audio recordings, keep the full verbatim transcript that matches [startSec, endSec].
    const text = isRealAudio
      ? sourceWords >= DLPT_MIN_SOURCE_WORDS
        ? source.text.trim()
        : null
      : excerptForLevel(source.text, level, skill, workingItem.language);
    const excerptMs = this.now() - excerptStart;

    if (!text) {
      log.info('dlpt_passage_timing', {
        itemId: workingItem.id,
        language: workingItem.language,
        skill,
        level,
        cacheHit: false,
        passageSource: source.source,
        sourceWords,
        excerptWords: 0,
        sourceResolveMs,
        excerptMs,
        totalMs: this.now() - totalStart,
        outcome: 'too_short',
      });
      throw new UserFacingError(422, PASSAGE_TOO_SHORT_MESSAGE, {code: 'passage_too_short'});
    }

    const excerptWords = countWords(text);
    const count = questionsForPassage(level, skill, workingItem.language, text);

    let questions: BriefDrillQuestion[];
    let metrics: DlptQuestionGenerationMetrics;
    try {
      const result = await generateDlptQuestionsWithMetrics(
        {
          itemId: `${workingItem.id}-${skill}-${level}`,
          passageText: text,
          orientationLine: workingItem.orientationLine,
          language: workingItem.language,
          skill,
          level,
          count,
        },
        generate,
        this.now
      );
      questions = result.questions;
      metrics = result.metrics;
    } catch (err) {
      log.warn('dlpt_passage_timing', {
        itemId: item.id,
        language: item.language,
        skill,
        level,
        cacheHit: false,
        passageSource: source.source,
        sourceWords,
        excerptWords,
        sourceResolveMs,
        excerptMs,
        totalMs: this.now() - totalStart,
        outcome: 'error',
        errorStatus: err instanceof UserFacingError ? err.status : undefined,
      });
      throw err;
    }

    if (questions.length === 0) {
      log.warn('dlpt_passage_timing', {
        itemId: item.id,
        language: item.language,
        skill,
        level,
        cacheHit: false,
        passageSource: source.source,
        sourceWords,
        excerptWords,
        sourceResolveMs,
        excerptMs,
        generateMs: metrics.generateMs,
        deterministicCheckMs: metrics.deterministicCheckMs,
        verifyMs: metrics.verifyMs,
        regenerateMs: metrics.regenerateMs,
        totalMs: this.now() - totalStart,
        outcome: 'no_valid_questions',
        questionsAsked: metrics.asked,
        questionsReturned: metrics.returned,
        passedChecks: metrics.passedChecks,
        passedVerify: metrics.passedAnswerCheck,
        verifyRan: metrics.answerCheckRan,
        kept: 0,
        rejected: metrics.rejected,
        regenerated: metrics.regenerated,
      });
      throw new UserFacingError(502, NO_VALID_QUESTIONS_MESSAGE, {code: 'no_valid_questions'});
    }

    log.info('dlpt_passage_timing', {
      itemId: item.id,
      language: item.language,
      skill,
      level,
      cacheHit: false,
      passageSource: source.source,
      sourceWords,
      excerptWords,
      sourceResolveMs,
      excerptMs,
      generateMs: metrics.generateMs,
      deterministicCheckMs: metrics.deterministicCheckMs,
      verifyMs: metrics.verifyMs,
      regenerateMs: metrics.regenerateMs,
      totalMs: this.now() - totalStart,
      outcome: 'ok',
      questionsAsked: metrics.asked,
      questionsReturned: metrics.returned,
      passedChecks: metrics.passedChecks,
      passedVerify: metrics.passedAnswerCheck,
      verifyRan: metrics.answerCheckRan,
      kept: questions.length,
      rejected: metrics.rejected,
      regenerated: metrics.regenerated,
    });

    return {
      passage: {
        id: workingItem.id,
        title: workingItem.title,
        sourceName: workingItem.sourceName,
        sourceUrl: workingItem.sourceUrl,
        ...(workingItem.author ? {author: workingItem.author} : {}),
        ...(workingItem.licenseName ? {licenseName: workingItem.licenseName} : {}),
        ...(workingItem.licenseUrl ? {licenseUrl: workingItem.licenseUrl} : {}),
        sourceKind: workingItem.sourceKind ?? 'feed',
        passageSource: source.source,
        language: workingItem.language,
        dialectId: workingItem.dialectId,
        ilrLevel: workingItem.ilrLevel,
        targetLevel: level,
        topic: workingItem.topic,
        orientationLine: workingItem.orientationLine,
        text,
        words: excerptWords,
        ...(workingItem.genre ? {genre: workingItem.genre} : {}),
        ...(isRealAudio
          ? {
              audioClip: {
                url: `/api/dlpt/audio/${encodeURIComponent(workingItem.id)}`,
                startSec: workingItem.audioClipStartSec ?? 0,
                endSec: workingItem.audioClipEndSec ?? 0,
                origin:
                  workingItem.audioOrigin ??
                  (workingItem.sourceKind === 'unit_bank' ? 'unit_bank_audio' : 'broadcast_audio'),
                ...(workingItem.audioDurationSec ? {durationSec: workingItem.audioDurationSec} : {}),
              },
            }
          : {}),
      },
      questions,
    };
  }

  /**
   * A reviewed library clip: the human-checked transcript is the passage and the questions are the ones approved with
   * it. No Gemini call is made while the learner waits.
   */
  private buildFromLibrary(
    item: StoredBriefItem,
    skill: DlptSkill,
    level: DlptPracticeLevel,
    totalStart: number
  ): DlptPassagePayload {
    const stored = item.libraryQuestions?.[level] ?? [];
    const text = (item.transcript ?? '').trim();
    if (skill !== 'listening' || !this.briefs.isRealAudioCandidate(item) || stored.length === 0 || !text) {
      log.info('dlpt_passage_timing', {
        itemId: item.id,
        language: item.language,
        skill,
        level,
        cacheHit: false,
        passageSource: 'library',
        totalMs: this.now() - totalStart,
        outcome: 'not_prepared_for_level',
      });
      throw new UserFacingError(422, NOT_PREPARED_FOR_LEVEL_MESSAGE, {code: 'not_prepared_for_level'});
    }
    const words = countWords(text);
    const count = Math.max(1, questionsForPassage(level, skill, item.language, text));
    const questions = stored.slice(0, count);
    log.info('dlpt_passage_timing', {
      itemId: item.id,
      language: item.language,
      skill,
      level,
      cacheHit: false,
      passageSource: 'library',
      excerptWords: words,
      totalMs: this.now() - totalStart,
      outcome: 'ok',
      kept: questions.length,
    });
    return {
      passage: {
        id: item.id,
        title: item.title,
        sourceName: item.sourceName,
        sourceUrl: item.sourceUrl,
        ...(item.author ? {author: item.author} : {}),
        ...(item.licenseName ? {licenseName: item.licenseName} : {}),
        ...(item.licenseUrl ? {licenseUrl: item.licenseUrl} : {}),
        ...(item.attribution ? {attribution: item.attribution} : {}),
        sourceKind: 'audio_library',
        passageSource: 'transcript',
        language: item.language,
        dialectId: item.dialectId,
        ilrLevel: item.ilrLevel,
        targetLevel: level,
        topic: item.topic,
        orientationLine: item.orientationLine,
        text,
        words,
        ...(item.genre ? {genre: item.genre} : {}),
        audioClip: {
          url: `/api/dlpt/audio/${encodeURIComponent(item.id)}`,
          startSec: 0,
          endSec: item.audioClipEndSec ?? 0,
          origin: 'library_audio',
          ...(item.audioDurationSec ? {durationSec: item.audioDurationSec} : {}),
        },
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
