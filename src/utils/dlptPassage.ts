import type {BriefIlrLevel, DlptSkill, TargetLanguage} from '../types.ts';

/**
 * Passage length by level. DLPT passages get longer and denser as the level rises; the guides cap reading at about
 * 500 words (ES) / 400 (PT) and listening at about 2.5 min (ES) / 2 min (PT), about 330 / 260 words at news pace.
 */
const READING_TARGET: Record<BriefIlrLevel, number> = {'1': 60, '1+': 100, '2': 170, '2+': 250, '3': 350, '3+': 400};
const LISTENING_TARGET: Record<BriefIlrLevel, number> = {'1': 45, '1+': 70, '2': 120, '2+': 170, '3': 230, '3+': 260};
const MAX_WORDS: Record<TargetLanguage, Record<DlptSkill, number>> = {
  es: {reading: 500, listening: 330},
  pt: {reading: 400, listening: 260},
};
/** Shortest usable passage per level: a level 1 notice can be one or two sentences. */
const MIN_WORDS: Record<BriefIlrLevel, number> = {'1': 15, '1+': 25, '2': 40, '2+': 40, '3': 60, '3+': 60};

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function excerptWordTarget(level: BriefIlrLevel, skill: DlptSkill, language: TargetLanguage): number {
  const target = (skill === 'reading' ? READING_TARGET : LISTENING_TARGET)[level];
  return Math.min(target, MAX_WORDS[language][skill]);
}

export function minPassageWords(level: BriefIlrLevel): number {
  return MIN_WORDS[level];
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
 * excerpt is a verbatim prefix of the text (paragraph breaks kept). Returns null when the text is too short for the
 * level.
 */
export function excerptForLevel(
  text: string,
  level: BriefIlrLevel,
  skill: DlptSkill,
  language: TargetLanguage
): string | null {
  const target = excerptWordTarget(level, skill, language);
  const hardMax = MAX_WORDS[language][skill];
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const out: string[] = [];
  let words = 0;
  let done = false;
  for (const paragraph of paragraphs) {
    if (done) break;
    const kept: string[] = [];
    for (const sentence of sentencesOf(paragraph)) {
      const w = countWords(sentence);
      // Stop before a sentence that would overshoot the target by more than 15% (unless nothing is kept yet).
      if (words > 0 && (words + w > target * 1.15 || words + w > hardMax)) {
        done = true;
        break;
      }
      if (words === 0 && w > hardMax) return null; // one run-on block: not a usable passage
      kept.push(sentence);
      words += w;
      if (words >= target * 0.85) {
        done = true;
        break;
      }
    }
    if (kept.length) out.push(kept.join(' '));
  }
  const excerpt = out.join('\n\n');
  return countWords(excerpt) >= MIN_WORDS[level] ? excerpt : null;
}

/** BCP 47 tag for reading a passage aloud in the learner's dialect (device voice selection and TTS hint). */
export function speechLangFor(language: TargetLanguage, dialect: string): string {
  if (language === 'pt') return dialect === 'eu_portuguese' ? 'pt-PT' : 'pt-BR';
  if (dialect === 'colombian_andean') return 'es-CO';
  if (dialect === 'rioplatense') return 'es-AR';
  if (dialect === 'caribbean') return 'es-PR';
  if (dialect === 'neutral_latam') return 'es-MX';
  return 'es-ES';
}
