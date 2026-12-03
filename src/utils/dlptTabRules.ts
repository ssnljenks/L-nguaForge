import type {DlptDrillMode, DlptRuleProfileId, DlptSkill, TargetLanguage} from '../types.ts';

/**
 * The rules the DLPT tab enforces, from the DLIFLC familiarization guides (Spanish DLPT5-CA, Jan 2021; Portuguese
 * DLPT5 Lower-Range, Nov 2024) and the product decisions in FEAT-DLPT-TAB.md.
 *
 * Test-like mode follows the guides, with one deliberate simplification: listening audio plays exactly twice in both
 * languages. The Spanish CA guide (Jan 2021) says only "Some passages will be played once and some will be played
 * twice"; it does not say which (no level or passage type is given), so nothing here guesses.
 */
export interface DlptTabRules {
  profileId: DlptRuleProfileId;
  language: TargetLanguage;
  skill: DlptSkill;
  mode: DlptDrillMode;
  /** Short name of the real test whose rules apply. */
  testName: string;
  /** How many times one passage's audio may play. `null` = unlimited (Practice). */
  audioPlays: number | null;
  /** A short tone before the second play (both guides). */
  toneBeforeSecondPlay: boolean;
  /** Next stays hidden until the audio has finished playing (both guides). */
  nextWaitsForAudio: boolean;
  /** Next stays hidden until every question on the passage is answered (DLPT5-CA). */
  mustAnswerAllBeforeNext: boolean;
  /** A Back button during the set. */
  allowBack: boolean;
  /** "Mark this passage for later" checkbox (Lower-Range). */
  allowFlag: boolean;
  /** Review screen before submitting: jump to any passage, answer blanks, change answers (Lower-Range). */
  endReview: boolean;
  /** Next passage's level follows your answers (DLPT5-CA). */
  adaptive: boolean;
  /** Right/wrong and an explanation right after each answer (Practice). */
  instantFeedback: boolean;
  noGuessingPenalty: boolean;
  maxQuestionsPerPassage: number;
  /** Approximate maximum passage length in the real test. */
  maxPassageWords: number;
  maxListeningSeconds: number;
  /** Plain-language rules to show before and during the set. */
  notes: string[];
  /** Where this app's Test-like mode knowingly differs from the real test. */
  caveat?: string;
}

const MAX_QUESTIONS: Record<TargetLanguage, Record<DlptSkill, number>> = {
  es: {reading: 5, listening: 3},
  pt: {reading: 4, listening: 2},
};

export function getMaxQuestionsPerPassage(language: TargetLanguage, skill: DlptSkill): number {
  return MAX_QUESTIONS[language][skill];
}

export function getDlptTabRules(language: TargetLanguage, skill: DlptSkill, mode: DlptDrillMode): DlptTabRules {
  const listening = skill === 'listening';
  const isEs = language === 'es';
  const maxQuestionsPerPassage = MAX_QUESTIONS[language][skill];
  const appMaxQuestions = skill === 'reading' ? Math.min(3, maxQuestionsPerPassage) : maxQuestionsPerPassage;
  const base = {
    language,
    skill,
    mode,
    maxQuestionsPerPassage,
    maxPassageWords: isEs ? 500 : 400,
    maxListeningSeconds: isEs ? 150 : 120,
  };

  if (mode === 'practice') {
    return {
      ...base,
      profileId: isEs ? 'dlpt5_ca' : 'dlpt5_lower_range',
      testName: isEs ? 'Spanish DLPT5-CA' : 'Portuguese DLPT5 Lower-Range',
      audioPlays: null,
      toneBeforeSecondPlay: false,
      nextWaitsForAudio: false,
      mustAnswerAllBeforeNext: false,
      allowBack: true,
      allowFlag: false,
      endReview: false,
      adaptive: false,
      instantFeedback: true,
      noGuessingPenalty: true,
      notes: [
        'Practice mode: you see right or wrong and a short explanation after each question, with the evidence from the passage.',
        listening
          ? `Spoken passages up to ~${isEs ? '2.5' : '2'} min. Replay the audio as often as you like. The text appears after you answer.`
          : `Written passages up to ~${base.maxPassageWords} words. Read at your own pace; the passage stays visible while you answer.`,
        maxQuestionsPerPassage > appMaxQuestions
          ? `Up to ${appMaxQuestions} questions per passage here, 4 choices each (the real ${isEs ? 'Spanish DLPT5-CA' : 'Portuguese Lower-Range'} reading test can ask up to ${maxQuestionsPerPassage}).`
          : `Up to ${appMaxQuestions} questions per passage, 4 choices each, as on the ${isEs ? 'Spanish DLPT5-CA' : 'Portuguese Lower-Range'} ${listening ? 'listening' : 'reading'} test.`,
      ],
    };
  }

  if (isEs) {
    return {
      ...base,
      profileId: 'dlpt5_ca',
      testName: 'Spanish DLPT5-CA',
      audioPlays: listening ? 2 : null,
      toneBeforeSecondPlay: listening,
      nextWaitsForAudio: listening,
      mustAnswerAllBeforeNext: true,
      allowBack: false,
      allowFlag: false,
      endReview: false,
      adaptive: true,
      instantFeedback: false,
      noGuessingPenalty: true,
      notes: [
        'Adaptive: you start at the level you picked, and each passage gets harder or easier depending on your answers.',
        'No skipping, no going back, no review at the end. Next appears only when every question on the passage is answered.',
        listening
          ? 'Each passage plays twice, with a short tone before the second play. No replays after that. You can answer while it plays; Next appears when it ends.'
          : 'Written passages up to ~500 words. Read at your own pace (no dictionaries); full test is at least 35 questions in 3 hours.',
        ...(listening
          ? [
              'Spoken passages up to ~2.5 min (no transcripts or dictionaries); full test is at least 30 questions in 3 hours.',
            ]
          : []),
        maxQuestionsPerPassage > appMaxQuestions
          ? `Up to ${appMaxQuestions} questions per passage here (up to ${maxQuestionsPerPassage} on the real test). Your score is the number correct, so answer everything.`
          : `Up to ${appMaxQuestions} questions per passage. Your score is the number correct, so answer everything.`,
      ],
      caveat: listening
        ? 'On the real Spanish DLPT5-CA some passages play only once, and the guide does not say which. Here every passage plays twice.'
        : undefined,
    };
  }

  return {
    ...base,
    profileId: 'dlpt5_lower_range',
    testName: 'Portuguese DLPT5 Lower-Range',
    audioPlays: listening ? 2 : null,
    toneBeforeSecondPlay: listening,
    nextWaitsForAudio: listening,
    mustAnswerAllBeforeNext: false,
    allowBack: !listening,
    allowFlag: true,
    endReview: true,
    adaptive: false,
    instantFeedback: false,
    noGuessingPenalty: true,
    notes: [
      'Fixed order. Tick "Mark this passage for later" to come back to it.',
      listening
        ? 'Each passage plays twice, with a short tone before the second play. You can answer while it plays; Next appears when it ends. You can go back only from the review screen at the end, and the audio does not play again.'
        : 'Use Back and Next to move between passages. Written passages up to ~400 words; full test is about 60 questions across ~36 passages in 3 hours.',
      ...(listening
        ? [
            'Spoken passages up to ~2 min (no transcripts); full test is about 60 questions across ~37 passages in 3 hours.',
          ]
        : []),
      'At the end, a review screen lets you jump to any passage, answer blanks and change answers before you submit.',
      maxQuestionsPerPassage > appMaxQuestions
        ? `Up to ${appMaxQuestions} questions per passage here (up to ${maxQuestionsPerPassage} on the real test). There is no penalty for guessing, so answer every question.`
        : `Up to ${appMaxQuestions} questions per passage. There is no penalty for guessing, so answer every question.`,
    ],
  };
}
