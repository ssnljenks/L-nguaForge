/**
 * Talk register slider: what each position means, and per-dialect vocabulary guidance.
 *
 * Shared by the client (slider labels, per-message register tag, "what changes" summary) and the server (the Talk
 * system prompt and the "How do locals say" helper), so the learner sees exactly what the model is told.
 *
 * NATIVE REVIEW: every local word, filler and clipped form below is `needsReview: true` until a native speaker of
 * that variety confirms it (see NATIVE-REVIEW.md, section "Talk"). Standard equivalents (trabajo, autobús, você…)
 * are ordinary dictionary words and are not flagged.
 */

export type RegisterLevel = 0 | 1 | 2 | 3 | 4;

export interface RegisterLevelSpec {
  level: RegisterLevel;
  /** Slider label. */
  label: string;
  /** One line under the slider. */
  shortDesc: string;
  /** Concrete rules sent to the model, in order of importance. */
  rules: string[];
  /** Sentence shape for typed replies and for voice turns. */
  sentences: {text: string; live: string};
  /** How many local words/fillers per reply the model should aim for (shown to the learner too). */
  localWords: string;
}

export const REGISTER_LEVELS: readonly RegisterLevelSpec[] = [
  {
    level: 0,
    label: 'Textbook',
    shortDesc: 'Complete sentences, standard vocabulary, no slang',
    localWords: 'none',
    rules: [
      'Use complete, grammatically careful sentences with standard vocabulary that any educated speaker of the language understands, as in a good textbook dialogue.',
      'Use NO slang, NO regional-only words, NO filler words and NO clipped or contracted spellings. Where a local word exists, use the standard word instead (see the swap list below).',
      'Prefer precise verbs and connectors (porque, aunque, sin embargo / porque, embora, no entanto) over vague ones.',
    ],
    sentences: {
      text: '3 to 5 complete sentences of roughly 12 to 20 words, including at least one subordinate clause.',
      live: '2 to 4 complete, clearly articulated sentences at a calm pace.',
    },
  },
  {
    level: 1,
    label: 'Neutral',
    shortDesc: 'Polite everyday speech, widely understood words',
    localWords: 'at most one widely understood expression',
    rules: [
      'Speak like a polite, educated local talking to a newcomer: natural and warm, but with standard, widely understood vocabulary.',
      'At most ONE colloquial expression per reply, and only one understood across the whole language area. No regional-only slang, no clipped spellings.',
      'Complete sentences; contractions only where they are standard in writing.',
    ],
    sentences: {
      text: '3 to 5 complete sentences of medium length.',
      live: '2 to 4 complete sentences at a relaxed pace.',
    },
  },
  {
    level: 2,
    label: 'Casual',
    shortDesc: 'Relaxed friend: a few local expressions',
    localWords: '1 or 2 local expressions',
    rules: [
      'Talk like a relaxed local friend: use 1 or 2 local expressions or fillers of your variety per reply (from the list below or equally common ones).',
      'Mix complete sentences with a few short ones; everyday spoken contractions of your variety are fine.',
    ],
    sentences: {
      text: '2 to 4 sentences of mixed length.',
      live: '2 to 4 short, natural sentences.',
    },
  },
  {
    level: 3,
    label: 'Colloquial',
    shortDesc: 'Frequent local slang, fillers and contractions',
    localWords: '2 or 3 local words or fillers',
    rules: [
      'Talk the way locals talk among friends: use 2 or 3 local slang words or fillers per reply and the spoken contractions of your variety.',
      'Prefer short sentences and discourse markers; occasional sentence fragments are fine.',
    ],
    sentences: {
      text: '2 to 4 short sentences; fragments are fine.',
      live: '2 or 3 short, quick sentences.',
    },
  },
  {
    level: 4,
    label: 'Street',
    shortDesc: 'Short clipped sentences, dense local slang (never vulgar)',
    localWords: '3 or more local words, fillers and clipped forms',
    rules: [
      'Talk like a young local on the street with close friends: short clipped sentences, 3 or more local slang words, fillers and interjections per reply, and the clipped or contracted forms locals use in speech and chat (see the list below).',
      'Use local discourse markers to open and close turns; one-word reactions are fine.',
      'Street means informal, NOT rude: the no-vulgarity rule below still applies.',
    ],
    sentences: {
      text: '2 to 4 short, clipped sentences, mostly under 8 words.',
      live: '2 or 3 very short, clipped sentences.',
    },
  },
];

export function clampRegisterLevel(value: unknown): RegisterLevel {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 2;
  return Math.min(4, Math.max(0, Math.round(value))) as RegisterLevel;
}

export function getRegisterLevel(value: unknown): RegisterLevelSpec {
  return REGISTER_LEVELS[clampRegisterLevel(value)];
}

export interface LocalTerm {
  term: string;
  meaning: string;
  /** True until a native speaker of the variety has confirmed the term, its meaning and that it is not rude. */
  needsReview: boolean;
}

export interface StandardSwap {
  /** The local word (needs review) … */
  local: string;
  /** … and the standard word to use at Textbook/Neutral. */
  standard: string;
  needsReview: boolean;
}

export interface DialectRegisterGuide {
  dialectId: string;
  /** Grammar that stays the same at every position (it is standard in the variety, not slang). */
  constantGrammar: string;
  /** Slang, fillers and interjections for Casual and above. */
  localWords: LocalTerm[];
  /** Clipped or contracted spoken forms for Colloquial and Street. */
  clippedForms: LocalTerm[];
  /** Local → standard swaps the tutor applies at Textbook and Neutral. */
  standardSwaps: StandardSwap[];
  /** Words that are friendly among natives but rude to a learner, plus outright vulgar ones: never used. */
  neverSay: string[];
}

const t = (term: string, meaning: string): LocalTerm => ({term, meaning, needsReview: true});
const swap = (local: string, standard: string): StandardSwap => ({local, standard, needsReview: true});

/** Keyed by the dialect of the persona actually used (fallback dialects use their fallback persona's guide). */
export const REGISTER_GUIDES: Readonly<Record<string, DialectRegisterGuide>> = {
  mexican: {
    dialectId: 'mexican',
    constantGrammar: 'tú for friends, ustedes for plural "you" (never vosotros).',
    localWords: [
      t('qué onda', 'what’s up'),
      t('órale', 'alright / wow'),
      t('chido', 'cool'),
      t('qué padre', 'how cool'),
      t('chamba', 'work, job'),
      t('ahorita', 'right now / in a bit'),
      t('¿neta?', 'really?'),
      t('ándale', 'come on / exactly'),
      t('sale', 'OK, deal'),
      t('ni modo', 'oh well'),
    ],
    clippedForms: [t("pa'", 'para'), t('nomás', 'just, only')],
    standardSwaps: [
      swap('chamba', 'trabajo'),
      swap('chido / padre', 'bonito, genial, muy bueno'),
      swap('qué onda', '¿qué tal?'),
      swap('ahorita', 'ahora, en un momento'),
    ],
    neverSay: ['güey / wey', 'no mames', 'pinche', 'cabrón', 'chingar (and forms)', 'pendejo'],
  },
  rioplatense: {
    dialectId: 'rioplatense',
    constantGrammar:
      'voseo at every position (vos tenés, vos querés, contame); it is standard Rioplatense grammar, not slang. ustedes for plural.',
    localWords: [
      t('che', 'hey'),
      t('dale', 'OK, sure'),
      t('re', 'really, very (re lindo)'),
      t('posta', 'for real'),
      t('bárbaro', 'great'),
      t('copado', 'cool'),
      t('laburo', 'work, job'),
      t('bondi', 'city bus'),
      t('¿viste?', 'you know?'),
      t('un toque', 'a little, a moment'),
    ],
    clippedForms: [t("pa'", 'para'), t('re + adjective', 'very + adjective')],
    standardSwaps: [
      swap('laburo', 'trabajo'),
      swap('bondi', 'colectivo, autobús'),
      swap('re copado', 'muy lindo, muy bueno'),
      swap('quilombo', 'lío, desorden'),
      swap('posta', 'en serio'),
    ],
    neverSay: ['boludo / boluda', 'pelotudo', 'forro', 'la concha', 'carajo'],
  },
  colombian_andean: {
    dialectId: 'colombian_andean',
    constantGrammar: 'Paisa address as the persona defines it (usted and vos both occur; do not switch to vosotros).',
    localWords: [
      t('pues', 'well, then (sentence-final)'),
      t('parce', 'friend, buddy'),
      t('qué más pues', 'how are you doing'),
      t('bacano', 'cool'),
      t('¿sí o qué?', 'right?'),
      t('hágale', 'go ahead, sure'),
      t('de una', 'right away, sure'),
      t('camello', 'work, hustle'),
      t('tinto', 'small black coffee'),
    ],
    clippedForms: [t("pa'", 'para'), t('-ico diminutives (tintico, ratico)', 'small, affectionate')],
    standardSwaps: [
      swap('parce', 'amigo'),
      swap('bacano', 'muy bueno, agradable'),
      swap('camello', 'trabajo'),
      swap('tinto', 'café'),
    ],
    neverSay: ['marica (even as "dude")', 'gonorrea', 'hijueputa', 'güevón'],
  },
  caribbean: {
    dialectId: 'caribbean',
    constantGrammar: 'tú for friends; questions like "¿qué tú quieres?" are natural here; ustedes for plural.',
    localWords: [
      t('acho', 'man, wow (interjection)'),
      t('wepa', 'yay!'),
      t('brutal', 'awesome'),
      t('chévere', 'great'),
      t('janguear', 'to hang out'),
      t('corillo', 'group of friends'),
      t('nítido', 'great, fine'),
      t('bregar', 'to deal with, to handle'),
      t('mano', 'bro'),
    ],
    clippedForms: [t("pa'", 'para'), t("to'", 'todo'), t("na'", 'nada')],
    standardSwaps: [
      swap('janguear', 'salir, pasar el rato'),
      swap('guagua', 'autobús'),
      swap('tapón', 'tráfico, embotellamiento'),
      swap('corillo', 'grupo de amigos'),
      swap('brutal', 'excelente'),
    ],
    neverSay: ['puñeta', 'cabrón', 'carajo', 'bicho (vulgar in Puerto Rico)', 'coño'],
  },
  br_standard: {
    dialectId: 'br_standard',
    constantGrammar: 'você for "you" (a gente for "we" is fine from Casual up).',
    localWords: [
      t('cara', 'dude'),
      t('pô', 'come on, man (interjection)'),
      t('né', 'right?'),
      t('tipo', 'like'),
      t('maneiro', 'cool'),
      t('beleza', 'OK, all good'),
      t('valeu', 'thanks'),
      t('rolê', 'outing, hangout'),
      t('partiu', 'let’s go'),
      t('sinistro', 'amazing (Rio slang)'),
    ],
    clippedForms: [t('tá', 'está'), t('tô', 'estou'), t('cê', 'você'), t('pra', 'para'), t('pro', 'para o')],
    standardSwaps: [
      swap('cê / tá / tô / pra', 'você / está / estou / para'),
      swap('maneiro', 'muito bom, ótimo'),
      swap('rolê', 'passeio'),
      swap('perrengue', 'dificuldade, aperto'),
    ],
    neverSay: ['porra', 'caralho', 'foda', 'merda', 'pqp'],
  },
  br_bahian: {
    dialectId: 'br_bahian',
    constantGrammar: 'você for "you" (a gente for "we" is fine from Casual up).',
    localWords: [
      t('oxe / oxente', 'whoa, what?'),
      t('massa', 'great'),
      t('barril', 'intense, tough'),
      t('de boa', 'relaxed, all good'),
      t('bora', 'let’s go'),
      t('meu rei / minha rainha', 'my dear (friendly address)'),
      t('vixe', 'oh my'),
    ],
    clippedForms: [t('tá', 'está'), t('tô', 'estou'), t('cê', 'você'), t('pra', 'para')],
    standardSwaps: [
      swap('massa', 'ótimo'),
      swap('barril', 'complicado, difícil'),
      swap('de boa', 'tranquilo'),
      swap('bora', 'vamos'),
    ],
    neverSay: ['porra (very common in Bahia, but vulgar)', 'caralho', 'foda', 'merda'],
  },
  eu_portuguese: {
    dialectId: 'eu_portuguese',
    constantGrammar:
      'European grammar at every position: tu with its verb forms, "estar a + infinitive" (estou a pensar), pronouns after the verb (diz-me). Never Brazilian forms (você as default, estou pensando, ônibus, trem, celular).',
    localWords: [
      t('pá', 'man (filler)'),
      t('fixe', 'cool'),
      t('giro', 'cute, nice'),
      t('bué', 'a lot, very'),
      t('malta', 'people, the gang'),
      t('porreiro', 'great'),
      t('tipo', 'like'),
      t('pois', 'right, indeed'),
      t('ya', 'yeah'),
    ],
    clippedForms: [t('tá', 'está (spoken)'), t("'bora", 'vamos embora')],
    standardSwaps: [
      swap('fixe / porreiro', 'ótimo, muito bom'),
      swap('bué', 'muito'),
      swap('malta', 'as pessoas, o pessoal'),
      swap('giro', 'bonito'),
    ],
    neverSay: ['caralho', 'foda-se', 'merda', 'cona', 'puta'],
  },
};

export function getRegisterGuide(dialectId: string): DialectRegisterGuide | undefined {
  return REGISTER_GUIDES[dialectId];
}

/** Short, learner-facing summary of what this position changes for this dialect (setup screen). */
export function describeRegisterForLearner(level: unknown, dialectId: string): string {
  const spec = getRegisterLevel(level);
  const guide = getRegisterGuide(dialectId);
  if (!guide || spec.level <= 1) {
    const swaps = guide?.standardSwaps.slice(0, 2).map((s) => `${s.standard.split(',')[0]} instead of ${s.local}`);
    return `${spec.shortDesc}.${swaps && swaps.length ? ` For example: ${swaps.join('; ')}.` : ''}`;
  }
  const examples = [
    ...guide.localWords.slice(0, spec.level === 2 ? 3 : 4),
    ...(spec.level >= 3 ? guide.clippedForms.filter((c) => !/[+(]/.test(c.term)).slice(0, 2) : []),
  ]
    .map((x) => x.term)
    .join(', ');
  return `${spec.shortDesc}. Expect ${spec.localWords} per reply, e.g. ${examples}.`;
}
