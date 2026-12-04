import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countParagraphs,
  countWords,
  excerptForLevel,
  excerptWordTarget,
  minPassageParagraphs,
  minPassageWords,
  speechLangFor,
} from './dlptPassage.ts';

const SENTENCE = 'El gobierno anunció hoy un nuevo plan para ampliar las bibliotecas públicas en los barrios.'; // 15 words
const makeParagraph = (offset: number, count: number) =>
  Array.from({length: count}, (_, i) => SENTENCE.replace('hoy', `el día ${offset + i + 1}`)).join(' ');
const ARTICLE = [makeParagraph(0, 8), makeParagraph(8, 8), makeParagraph(16, 8), makeParagraph(24, 8)].join('\n\n');

test('passage length grows with level and stays under each test’s maximum', () => {
  assert.ok(excerptWordTarget('1', 'reading', 'es') < excerptWordTarget('2', 'reading', 'es'));
  assert.ok(excerptWordTarget('2', 'reading', 'es') < excerptWordTarget('3', 'reading', 'es'));
  assert.ok(excerptWordTarget('3+', 'reading', 'pt') <= 400);
  assert.ok(excerptWordTarget('3+', 'listening', 'pt') <= 260);
  assert.equal(minPassageWords('1'), 15);
  assert.ok(minPassageWords('3', 'reading') >= 190);
  assert.equal(minPassageParagraphs('2', 'reading'), 1);
  assert.equal(minPassageParagraphs('3', 'reading'), 2);
});

test('the excerpt is a verbatim opening of the text, cut at a sentence end near the target', () => {
  for (const level of ['1', '1+', '2', '2+', '3'] as const) {
    const excerpt = excerptForLevel(ARTICLE, level, 'reading', 'es');
    assert.ok(excerpt, level);
    assert.ok(ARTICLE.startsWith(excerpt as string), `${level}: excerpt must be an unmodified prefix`);
    assert.ok((excerpt as string).endsWith('.'), `${level}: ends at a sentence`);
    const words = countWords(excerpt as string);
    const target = excerptWordTarget(level, 'reading', 'es');
    assert.ok(words <= Math.max(17, target * 1.15), `${level}: ${words} words for target ${target}`);
    if (level === '3') {
      assert.ok(countParagraphs(excerpt as string) >= 2, 'Level 3 reading keeps at least 2 paragraphs');
    }
  }
});

test('paragraph breaks are kept; too-short or single-paragraph texts are refused for Level 3 reading', () => {
  const twoParas = `${SENTENCE} ${SENTENCE}\n\n${SENTENCE} ${SENTENCE} ${SENTENCE}`;
  const excerpt = excerptForLevel(twoParas, '1+', 'reading', 'es');
  assert.ok(excerpt?.includes('\n\n'));
  assert.equal(excerptForLevel(SENTENCE, '2', 'reading', 'es'), null);
  assert.equal(excerptForLevel(SENTENCE, '1', 'reading', 'es'), SENTENCE);

  // A 60-word single-paragraph RSS digest (like a headline roundup) must never qualify as Level 3 reading.
  const digest60Words = Array.from({length: 4}, () => SENTENCE).join(' ');
  assert.equal(excerptForLevel(digest60Words, '3', 'reading', 'es'), null);

  // Even a 225-word single-paragraph wall of text is refused for Level 3 reading (requires >= 2 paragraphs).
  const singlePara225Words = makeParagraph(0, 15);
  assert.equal(excerptForLevel(singlePara225Words, '3', 'reading', 'es'), null);
  // Multi-paragraph text of ~240 words passes Level 3 reading cleanly.
  const threeParas = [makeParagraph(0, 5), makeParagraph(5, 6), makeParagraph(11, 5)].join('\n\n');
  const l3 = excerptForLevel(threeParas, '3', 'reading', 'es');
  assert.ok(l3 && countParagraphs(l3) >= 2 && countWords(l3) >= 190);
});

test('the passage is read aloud in the dialect’s language tag', () => {
  assert.equal(speechLangFor('pt', 'eu_portuguese'), 'pt-PT');
  assert.equal(speechLangFor('pt', 'br_standard'), 'pt-BR');
  assert.equal(speechLangFor('es', 'mexican'), 'es-MX');
  assert.equal(speechLangFor('es', 'neutral_latam'), 'es-MX');
  assert.equal(speechLangFor('es', 'rioplatense'), 'es-AR');
  assert.equal(speechLangFor('es', 'unknown'), 'es-ES');
});
