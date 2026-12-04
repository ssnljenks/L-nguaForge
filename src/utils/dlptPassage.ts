import type {BriefIlrLevel, DlptSkill, TargetLanguage} from '../types.ts';

/**
 * Passage length by level. DLPT passages get longer and denser as the level rises; the guides cap reading at about
 * 500 words (ES) / 400 (PT) and listening at about 2.5 min (ES) / 2 min (PT), about 330 / 260 words at news pace.
 */
const READING_TARGET: Record<BriefIlrLevel, number> = {'1': 60, '1+': 100, '2': 170, '2+': 250, '3': 340, '3+': 400};
const LISTENING_TARGET: Record<BriefIlrLevel, number> = {'1': 45, '1+': 70, '2': 120, '2+': 170, '3': 230, '3+': 260};
const MAX_WORDS: Record<TargetLanguage, Record<DlptSkill, number>> = {
  es: {reading: 500, listening: 330},
  pt: {reading: 400, listening: 260},
};
/**
 * Shortest usable passage per level and skill. Level 1 can be a short notice; Level 2 is at least a solid paragraph;
 * Level 3+ reading passages must be substantial multi-paragraph texts (never a 60-word RSS digest).
 */
const MIN_READING_WORDS: Record<BriefIlrLevel, number> = {'1': 15, '1+': 35, '2': 65, '2+': 130, '3': 190, '3+': 220};
const MIN_LISTENING_WORDS: Record<BriefIlrLevel, number> = {'1': 15, '1+': 30, '2': 55, '2+': 95, '3': 130, '3+': 150};
const MIN_READING_PARAGRAPHS: Record<BriefIlrLevel, number> = {'1': 1, '1+': 1, '2': 1, '2+': 1, '3': 2, '3+': 2};

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function countParagraphs(text: string): number {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean).length;
}

export function excerptWordTarget(level: BriefIlrLevel, skill: DlptSkill, language: TargetLanguage): number {
  const target = (skill === 'reading' ? READING_TARGET : LISTENING_TARGET)[level];
  return Math.min(target, MAX_WORDS[language][skill]);
}

export function minPassageWords(level: BriefIlrLevel, skill: DlptSkill = 'reading'): number {
  return (skill === 'reading' ? MIN_READING_WORDS : MIN_LISTENING_WORDS)[level];
}

export function minPassageParagraphs(level: BriefIlrLevel, skill: DlptSkill = 'reading'): number {
  return skill === 'reading' ? MIN_READING_PARAGRAPHS[level] : 1;
}

/** Sentences of one paragraph, kept exactly as written. */
function sentencesOf(paragraph: string): string[] {
  return paragraph
    .replace(/[ \t]+/g, ' ')
    .trim()
    .split(/(?<=[.!?…])\s+(?=[A-ZÁÉÍÓÚÑÂÊÔÃÕÇ¿¡«"“—–-])/u)
    .filter(Boolean);
}

/**
 * The opening of the source text, cut at a sentence end near the level's word target. Nothing is reworded: the
 * excerpt is a verbatim prefix of the text (paragraph breaks kept). Returns null when the text is too short or
 * lacks the multi-paragraph structure required for the level.
 */
export function excerptForLevel(
  text: string,
  level: BriefIlrLevel,
  skill: DlptSkill,
  language: TargetLanguage
): string | null {
  const target = excerptWordTarget(level, skill, language);
  const hardMax = MAX_WORDS[language][skill];
  const minWords = minPassageWords(level, skill);
  const minParas = minPassageParagraphs(level, skill);
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length < minParas) return null;

  const out: string[] = [];
  let words = 0;
  let done = false;
  for (const paragraph of paragraphs) {
    if (done) break;
    const kept: string[] = [];
    for (const sentence of sentencesOf(paragraph)) {
      const w = countWords(sentence);
      const parasIfKept = out.length + 1;
      const limit = parasIfKept < minParas ? hardMax : Math.min(hardMax, target * 1.15);
      // Stop before a sentence that would overshoot the target by more than 15% (unless nothing is kept yet
      // or we still need to reach the minimum paragraph count within hardMax).
      if (words > 0 && (words + w > limit || words + w > hardMax)) {
        done = true;
        break;
      }
      if (words === 0 && w > hardMax) return null; // one run-on block: not a usable passage
      kept.push(sentence);
      words += w;
      if (words >= target * 0.85 && parasIfKept >= minParas) {
        done = true;
        break;
      }
    }
    if (kept.length) out.push(kept.join(' '));
  }
  const excerpt = out.join('\n\n');
  if (countWords(excerpt) < minWords || out.length < minParas) return null;
  return excerpt;
}

/** BCP 47 tag for reading a passage aloud in the learner's dialect (device voice selection and TTS hint). */
export function speechLangFor(language: TargetLanguage, dialect: string): string {
  if (language === 'pt') return dialect === 'eu_portuguese' ? 'pt-PT' : 'pt-BR';
  if (dialect === 'colombian_andean') return 'es-CO';
  if (dialect === 'rioplatense') return 'es-AR';
  if (dialect === 'caribbean') return 'es-PR';
  if (dialect === 'mexican' || dialect === 'neutral_latam') return 'es-MX';
  return 'es-ES';
}
