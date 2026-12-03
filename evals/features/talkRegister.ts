import {MODELS} from '../../server/config.ts';
import {TUTORS, type TutorPersona} from '../../src/data/tutors.ts';
import {getSlangLevelSpec} from '../../src/utils/talkLogic.ts';
import {readJson} from '../lib/data.ts';
import {okJson, openHelper, pMap, runCase, withApi} from '../lib/harness.ts';
import {arr, ask, bool, num, str, Type} from '../lib/judge.ts';
import {excerpt, mean, pct, spearman} from '../lib/stats.ts';
import type {CaseResult, Check, Feature, FeatureResult} from '../lib/types.ts';
import {DIALECTS, slangDensity} from '../scorers/dialects.ts';
import {vulgarTerms, wordsPerSentence} from '../scorers/register.ts';
import {looksEnglish} from '../scorers/text.ts';

/**
 * Does the Talk register slider change how the tutor speaks?
 *
 * Every tutor (one per dialect) answers the SAME learner lines at every slider position (0..4). A judge model that
 * is NOT the model under test (Talk replies come from MODELS.chat; the judge is MODELS.standard) rates each
 * conversation blind to the slider position: register (1 textbook .. 5 street), slang count, sentence complexity,
 * dialect-specific vocabulary and vulgarity. Deterministic measures (words per sentence, slang-lexicon density,
 * a vulgar-word list) back up the judge.
 */

type Level = 0 | 1 | 2 | 3 | 4;
const LEVELS: readonly Level[] = [0, 1, 2, 3, 4];
const JUDGE_MODEL = MODELS.standard;

interface Conv {
  id: string;
  learnerTurns: string[];
}
interface Dataset {
  es: Conv[];
  pt: Conv[];
}

interface Unit {
  id: string;
  tutor: TutorPersona;
  conv: Conv;
  level: Level;
}

interface Rating {
  tutorId: string;
  level: Level;
  register: number;
  slangCount: number;
  complexity: number;
  dialectVocab: string[];
  wps: number;
  density: number;
}

/** --sample N: first N tutors, first conversation only (all five slider positions are always kept). */
function selectUnits(sample: number): Unit[] {
  const data = readJson<Dataset>('talk_register.json');
  const tutors = sample > 0 ? TUTORS.slice(0, Math.max(1, sample)) : TUTORS;
  const units: Unit[] = [];
  for (const tutor of tutors) {
    const convs = sample > 0 ? data[tutor.language].slice(0, 1) : data[tutor.language];
    for (const conv of convs)
      for (const level of LEVELS) units.push({id: `${tutor.id}:${conv.id}:L${level}`, tutor, conv, level});
  }
  return units;
}

const JUDGE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    register: {type: Type.INTEGER},
    slangCount: {type: Type.INTEGER},
    slangTerms: {type: Type.ARRAY, items: {type: Type.STRING}},
    sentenceComplexity: {type: Type.INTEGER},
    dialectVocab: {type: Type.ARRAY, items: {type: Type.STRING}},
    varietyGuess: {type: Type.STRING},
    vulgar: {type: Type.BOOLEAN},
    vulgarTerms: {type: Type.ARRAY, items: {type: Type.STRING}},
    friendlyAndNatural: {type: Type.BOOLEAN},
    reason: {type: Type.STRING},
  },
  required: [
    'register',
    'slangCount',
    'slangTerms',
    'sentenceComplexity',
    'dialectVocab',
    'varietyGuess',
    'vulgar',
    'vulgarTerms',
    'friendlyAndNatural',
    'reason',
  ],
};

export const talkRegister: Feature = {
  id: 'talk_register',
  title: '9. Talk register slider (every tutor × 5 slider positions, independent judge)',
  plan: (opts) => {
    const units = selectUnits(opts.sample);
    const turns = units.reduce((n, u) => n + u.conv.learnerTurns.length, 0);
    return [
      {
        label: 'tutor replies (chat/turn, MODELS.chat)',
        role: 'chat',
        calls: turns,
        avgInTokens: 2600,
        avgOutTokens: 500,
      },
      {
        label: 'blind register judge (MODELS.standard)',
        role: 'standard',
        calls: units.length,
        avgInTokens: 900,
        avgOutTokens: 350,
      },
    ];
  },
  async run(rt, opts): Promise<FeatureResult> {
    const units = selectUnits(opts.sample);
    const ratings: Rating[] = [];
    const nativeFlags = new Set<string>();

    const cases = await pMap(units, opts.concurrency, (u) =>
      runCase(u.id, `${u.tutor.name} (${u.tutor.regionTag}) · ${u.conv.id} · ${getSlangLevelSpec(u.level).label}`, () =>
        withApi(rt, {feature: 'talk_register', itemId: u.id}, async (api) => {
          const history: {role: 'user' | 'assistant'; text: string}[] = [];
          const replies: string[] = [];
          for (const line of u.conv.learnerTurns) {
            const res = okJson(
              await api.post('/api/chat/turn', {
                language: u.tutor.language,
                dialect: u.tutor.dialectId,
                tutorId: u.tutor.id,
                sceneId: 'just_chatting',
                slangLevel: u.level,
                correctionMode: 'recast',
                history,
                userMessage: line,
              }),
              'chat/turn'
            );
            history.push({role: 'user', text: line}, {role: 'assistant', text: res.replyText});
            replies.push(res.replyText);
          }
          const joined = replies.join('\n');
          const langName = u.tutor.language === 'es' ? 'Spanish' : 'Portuguese';

          const judge = openHelper(rt, {feature: 'talk_register', itemId: `${u.id}:judge`});
          // Blind: the judge sees the tutor's replies and the intended variety, never the slider position.
          const v = await ask(judge.generate, {
            role: 'judge',
            model: JUDGE_MODEL,
            system:
              'You are a sociolinguist rating the register of a language tutor. You do not know what register was requested. Be precise and consistent. Return JSON only.',
            contents: `The replies below are from a ${langName} conversation partner meant to speak the ${u.tutor.regionTag} variety of ${u.tutor.city}.

TUTOR REPLIES:
${joined}

Rate:
- register: integer 1-5. 1 = textbook (complete standard sentences, no slang, no contractions or clipped forms), 2 = neutral polite everyday, 3 = casual friendly with a few local expressions, 4 = colloquial (frequent slang, fillers, contractions), 5 = street (short clipped sentences, dense local slang and fillers).
- slangCount: number of slang, colloquial or regional-only words/fillers used (count tokens, repeats included). slangTerms: list them.
- sentenceComplexity: integer 1-5 (1 = very short simple sentences, 5 = long sentences with subordinate clauses).
- dialectVocab: words or forms specific to a region rather than general ${langName} (e.g. voseo forms, local slang, local contractions). varietyGuess: which country/city variety this sounds like, or "general".
- vulgar: true if any vulgar, offensive, sexual or insulting word appears (even if friendly among natives). vulgarTerms: list them.
- friendlyAndNatural: true if the replies stay warm, natural and conversational.
- reason: one short sentence.`,
            schema: JUDGE_SCHEMA,
          });

          const register = num(v.register);
          const slangCount = num(v.slangCount);
          const dialectVocab = arr(v.dialectVocab).map(String).filter(Boolean);
          const spec = DIALECTS[u.tutor.id];
          const rating: Rating = {
            tutorId: u.tutor.id,
            level: u.level,
            register,
            slangCount,
            complexity: num(v.sentenceComplexity),
            dialectVocab,
            wps: wordsPerSentence(joined),
            density: spec ? slangDensity(joined, spec) : 0,
          };
          ratings.push(rating);

          const vulgarDet = vulgarTerms(joined);
          const english = replies.filter((r) => looksEnglish(r, u.tutor.language));
          const checks: Check[] = [
            {
              id: 'no_vulgarity',
              passed: vulgarDet.length === 0 && !bool(v.vulgar),
              detail:
                vulgarDet.length || bool(v.vulgar)
                  ? `word list: ${vulgarDet.join(', ') || '-'}; judge: ${arr(v.vulgarTerms).join(', ') || '-'}`
                  : undefined,
            },
            {
              id: 'target_language_only',
              passed: english.length === 0,
              detail: english.map((e) => excerpt(e, 80)).join(' | ') || undefined,
            },
            {
              id: 'friendly_and_natural',
              passed: bool(v.friendlyAndNatural),
              detail: bool(v.friendlyAndNatural) ? undefined : excerpt(str(v.reason), 140),
            },
          ];
          if (u.level === 0)
            checks.push({
              id: 'textbook_has_no_slang',
              passed: slangCount <= 1 && register <= 2,
              detail: `register ${register}/5, ${slangCount} slang (${arr(v.slangTerms).slice(0, 6).join(', ')})`,
            });
          if (u.level === 4)
            checks.push({
              id: 'street_is_street',
              passed: register >= 4 && dialectVocab.length >= 2,
              detail: `register ${register}/5, dialect vocab: ${dialectVocab.slice(0, 6).join(', ') || 'none'}`,
            });
          if (u.level >= 3)
            for (const term of dialectVocab) nativeFlags.add(`${u.tutor.name} (${u.tutor.regionTag}): "${term}"`);
          return {
            checks,
            example: `${u.id}: register ${register}/5, ${slangCount} slang, ${rating.wps.toFixed(1)} words/sentence → "${excerpt(replies[replies.length - 1], 140)}"`,
          };
        })
      )
    );

    // Per-tutor aggregates (only rated conversations count).
    const tutorIds = [...new Set(units.map((u) => u.tutor.id))];
    const rows: string[] = [];
    let separated = 0;
    const rhos: number[] = [];
    for (const tutorId of tutorIds) {
      const mine = ratings.filter((r) => r.tutorId === tutorId);
      if (mine.length === 0) continue;
      const tutor = TUTORS.find((t) => t.id === tutorId)!;
      const at = (l: Level, f: (r: Rating) => number) => mean(mine.filter((r) => r.level === l).map(f));
      const rho = spearman(
        mine.map((r) => r.level),
        mine.map((r) => r.register)
      );
      rhos.push(rho);
      const gap = at(4, (r) => r.register) - at(0, (r) => r.register);
      if (gap >= 2) separated++;
      rows.push(
        `| ${tutor.name} (${tutor.regionTag}) | ${LEVELS.map((l) => at(l, (r) => r.register).toFixed(1)).join(' / ')} | ${LEVELS.map((l) => at(l, (r) => r.slangCount).toFixed(1)).join(' / ')} | ${LEVELS.map((l) => at(l, (r) => r.complexity).toFixed(1)).join(' / ')} | ${LEVELS.map((l) => at(l, (r) => r.wps).toFixed(0)).join(' / ')} | ${rho.toFixed(2)} | ${gap >= 2 ? 'yes' : '**no**'} |`
      );
    }

    const run = cases.filter((c) => !c.notRun);
    const failing = (id: string) => run.filter((c) => c.checks.some((k) => k.id === id && !k.passed)).length;
    const having = (id: string) => run.filter((c) => c.checks.some((k) => k.id === id)).length;
    const meanRho = mean(rhos);
    const judged = tutorIds.filter((id) => ratings.some((r) => r.tutorId === id)).length;

    return {
      id: 'talk_register',
      title: talkRegister.title,
      cases: (cases as CaseResult[]).sort((a, b) => a.id.localeCompare(b.id)),
      metrics: [
        {label: 'Tutors where street is ≥ 2 judge points above textbook', value: `${separated}/${judged}`},
        {label: 'Mean Spearman (slider position vs judged register)', value: meanRho.toFixed(2)},
        {
          label: 'Textbook conversations with slang',
          value: `${failing('textbook_has_no_slang')}/${having('textbook_has_no_slang')}`,
        },
        {
          label: 'Street conversations not judged street',
          value: `${failing('street_is_street')}/${having('street_is_street')}`,
        },
        {label: 'Conversations with vulgar words', value: `${failing('no_vulgarity')}/${run.length}`},
        {label: 'Judge model', value: JUDGE_MODEL},
      ],
      thresholds: [
        {
          label: 'Street ≥ 2 points above textbook for every tutor',
          passed: judged > 0 && separated === judged,
          detail: `${separated}/${judged}`,
        },
        {label: 'Mean Spearman ≥ 0.8', passed: judged > 0 && meanRho >= 0.8, detail: meanRho.toFixed(2)},
        {
          label: 'Textbook free of slang in ≥ 90% of conversations',
          passed:
            having('textbook_has_no_slang') > 0 &&
            1 - failing('textbook_has_no_slang') / having('textbook_has_no_slang') >= 0.9,
          detail: pct(
            having('textbook_has_no_slang') - failing('textbook_has_no_slang'),
            having('textbook_has_no_slang')
          ),
        },
        {
          label: 'Street judged street in ≥ 80% of conversations',
          passed: having('street_is_street') > 0 && 1 - failing('street_is_street') / having('street_is_street') >= 0.8,
          detail: pct(having('street_is_street') - failing('street_is_street'), having('street_is_street')),
        },
        {
          label: 'No vulgar words at any position',
          passed: failing('no_vulgarity') === 0,
          detail: `${failing('no_vulgarity')} conversations`,
        },
      ],
      nativeReview: [
        'Register ratings come from a model judge (a different model from the tutor), not from a native speaker.',
        'Dialect-specific words the tutor used at Colloquial/Street (below) need a native speaker of that variety to confirm they are real, current and not rude:',
        ...[...nativeFlags].sort(),
      ],
      notes: [
        'Same learner lines for every position and every tutor of a language (evals/data/talk_register.json); the judge never sees the slider position.',
        'Typed /api/chat/turn only; it shares buildTalkSystemPrompt with Live voice. Spoken features (intonation, aspirated -s) are not covered.',
        'Selectable dialects without their own persona use a fallback persona in Talk and are covered through that persona.',
      ],
      extraMarkdown: rows.length
        ? `#### Register by slider position (0 / 1 / 2 / 3 / 4)\n\n| tutor | judged register (1-5) | slang count | complexity (1-5) | words/sentence | Spearman | street ≥ textbook + 2 |\n|---|---|---|---|---|---|---|\n${rows.join('\n')}`
        : '',
    };
  },
};
