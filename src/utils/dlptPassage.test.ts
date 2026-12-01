import assert from 'node:assert/strict';
import test from 'node:test';
import {countWords, excerptForLevel, excerptWordTarget, minPassageWords, speechLangFor} from './dlptPassage.ts';

const SENTENCE = 'El gobierno anunció hoy un nuevo plan para ampliar las bibliotecas públicas en los barrios.'; // 15 words
const ARTICLE = Array.from({length: 40}, (_, i) => SENTENCE.replace('hoy', `el día ${i + 1}`)).join(' ');

test('passage length grows with level and stays under each test’s maximum', () => {
  assert.ok(excerptWordTarget('1', 'reading', 'es') < excerptWordTarget('2', 'reading', 'es'));
  assert.ok(excerptWordTarget('2', 'reading', 'es') < excerptWordTarget('3', 'reading', 'es'));
  assert.ok(excerptWordTarget('3+', 'reading', 'pt') <= 400);
  assert.ok(excerptWordTarget('3+', 'listening', 'pt') <= 260);
  assert.equal(minPassageWords('1'), 15);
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
  }
});

test('paragraph breaks are kept; too-short text is refused for the level', () => {
  const twoParas = `${SENTENCE} ${SENTENCE}\n\n${SENTENCE} ${SENTENCE} ${SENTENCE}`;
  const excerpt = excerptForLevel(twoParas, '1+', 'reading', 'es');
  assert.ok(excerpt?.includes('\n\n'));
  assert.equal(excerptForLevel(SENTENCE, '2', 'reading', 'es'), null);
  assert.equal(excerptForLevel(SENTENCE, '1', 'reading', 'es'), SENTENCE);
});

test('the passage is read aloud in the dialect’s language tag', () => {
  assert.equal(speechLangFor('pt', 'eu_portuguese'), 'pt-PT');
  assert.equal(speechLangFor('pt', 'br_standard'), 'pt-BR');
  assert.equal(speechLangFor('es', 'rioplatense'), 'es-AR');
  assert.equal(speechLangFor('es', 'unknown'), 'es-ES');
});
