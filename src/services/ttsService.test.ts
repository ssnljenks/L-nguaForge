import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BlobUrlLruCache,
  buildClientTtsCacheKey,
  clampNaturalPlaybackRate,
  normalizeClientTtsText,
} from './ttsService';

test('BlobUrlLruCache evicts least-recently used Blob URLs and invokes revoke callback', () => {
  const revoked: string[] = [];
  const cache = new BlobUrlLruCache(2, (url) => revoked.push(url));

  cache.set('k1', 'blob:one');
  cache.set('k2', 'blob:two');
  assert.equal(cache.size, 2);

  // Access k1 so k2 becomes oldest
  assert.equal(cache.get('k1'), 'blob:one');

  cache.set('k3', 'blob:three');
  assert.equal(cache.size, 2);
  assert.equal(cache.get('k2'), null);
  assert.equal(cache.get('k1'), 'blob:one');
  assert.equal(cache.get('k3'), 'blob:three');
  assert.deepEqual(revoked, ['blob:two']);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.deepEqual(revoked, ['blob:two', 'blob:one', 'blob:three']);
});

test('buildClientTtsCacheKey normalizes whitespace and separates voices, personas, and languages', () => {
  assert.equal(normalizeClientTtsText('  Hola\n   mundo  '), 'Hola mundo');
  const a = buildClientTtsCacheKey({
    text: 'Buenos días, candidato.',
    lang: 'es-MX',
    language: 'es',
    dialect: 'es-MX',
    voiceName: 'Kore',
    persona: 'examiner',
  });
  const b = buildClientTtsCacheKey({
    text: '  Buenos   días,\ncandidato. ',
    lang: 'es-MX',
    language: 'es',
    dialect: 'es-MX',
    voiceName: 'Kore',
    persona: 'examiner',
  });
  const diffVoice = buildClientTtsCacheKey({
    text: 'Buenos días, candidato.',
    lang: 'es-MX',
    language: 'es',
    dialect: 'es-MX',
    voiceName: 'Fenrir',
    persona: 'examiner',
  });
  const enCue = buildClientTtsCacheKey({
    text: 'Let us try a role-play.',
    lang: 'en-US',
    language: 'es',
    dialect: 'es-MX',
    voiceName: 'Kore',
    persona: 'examiner',
  });

  assert.equal(a, b);
  assert.notEqual(a, diffVoice);
  assert.match(enCue, /\|en\|/);
});

test('clampNaturalPlaybackRate bounds values safely between 0.75 and 1.35', () => {
  assert.equal(clampNaturalPlaybackRate(undefined), 1.0);
  assert.equal(clampNaturalPlaybackRate(Number.NaN), 1.0);
  assert.equal(clampNaturalPlaybackRate(0.4), 0.75);
  assert.equal(clampNaturalPlaybackRate(1.1), 1.1);
  assert.equal(clampNaturalPlaybackRate(2.0), 1.35);
});
