/**
 * Deterministic register measures for Talk replies. Rough by design: the judge model gives the main verdict, these
 * give a second, model-free signal (sentence length, vulgar words) that cannot be talked into agreeing.
 */

const w = (...alts: string[]) => new RegExp(`(?<![\\p{L}])(?:${alts.join('|')})(?![\\p{L}])`, 'giu');

/**
 * Words the tutor must never say unless the learner opts in to vulgar language (no such opt-in exists yet).
 * Includes words that are friendly among natives but read as insults or swearing to a learner (boludo, güey, porra).
 */
export const VULGAR_RE = w(
  'boludos?',
  'boluda',
  'pelotud[oa]s?',
  'g[üu]ey',
  'wey',
  'pendej[oa]s?',
  'cabr[oó]n',
  'chingad[oa]',
  'ching\\w*',
  'mierda',
  'carajo',
  'coño',
  'joder',
  'put[oa]s?',
  'verga',
  'pinche',
  'mamada',
  'no mames',
  'caralho',
  'porra',
  'foda',
  'fodas?e',
  'merda',
  'cacete',
  'buceta',
  'cona',
  'cabrão',
  'fdp'
);

export function vulgarTerms(text: string): string[] {
  return [...text.matchAll(new RegExp(VULGAR_RE.source, VULGAR_RE.flags))].map((m) => m[0]);
}

/** Splits on sentence punctuation; a reply with no punctuation counts as one sentence. */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?…])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => /\p{L}/u.test(s));
}

export function wordsPerSentence(text: string): number {
  const ss = sentences(text);
  if (ss.length === 0) return 0;
  const words = ss.reduce((n, s) => n + s.split(/\s+/).filter((t) => /\p{L}/u.test(t)).length, 0);
  return words / ss.length;
}
