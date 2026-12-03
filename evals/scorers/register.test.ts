import assert from 'node:assert/strict';
import test from 'node:test';
import {sentences, vulgarTerms, wordsPerSentence} from './register.ts';

test('vulgar words are caught whole-word and accent-insensitively where listed', () => {
  assert.deepEqual(vulgarTerms('Che boludo, ¿todo bien?'), ['boludo']);
  assert.deepEqual(vulgarTerms('Qué onda güey'), ['güey']);
  assert.deepEqual(vulgarTerms('Porra, que calor!'), ['Porra']);
  // "computadora" contains "puta" and "cona" sits inside "conaseguir": no false positives inside words.
  assert.deepEqual(vulgarTerms('Uso la computadora en la oficina.'), []);
  assert.deepEqual(vulgarTerms('Che, ¿laburaste hoy? Dale, bárbaro.'), []);
});

test('sentence length', () => {
  assert.equal(sentences('¡Dale! ¿Vamos? Re copado.').length, 3);
  assert.equal(wordsPerSentence('Hola. Me parece una idea excelente para el sábado.'), 4.5);
  assert.equal(wordsPerSentence(''), 0);
});
