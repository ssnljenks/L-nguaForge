import assert from 'node:assert/strict';
import test from 'node:test';
import {getTargetNewsCountry, parseGroundedHeadlinesJson, sanitizeExternalHttpUrl} from './briefNewsCountry.ts';

test('getTargetNewsCountry maps every Spanish and Portuguese dialect to its target country', () => {
  assert.equal(getTargetNewsCountry('es', 'rioplatense').countryName, 'Argentina');
  assert.equal(getTargetNewsCountry('es', 'colombian_andean').countryName, 'Colombia');
  assert.equal(getTargetNewsCountry('es', 'caribbean').countryName, 'Puerto Rico');
  assert.equal(getTargetNewsCountry('es', 'neutral_latam').countryName, 'Mexico');

  assert.equal(getTargetNewsCountry('pt', 'eu_portuguese').countryName, 'Portugal');
  assert.equal(getTargetNewsCountry('pt', 'br_standard').countryName, 'Brazil');
  assert.equal(getTargetNewsCountry('pt', 'br_bahian').displayLabel, 'Brazil (Bahia / Northeast)');
  assert.equal(getTargetNewsCountry('pt', 'br_southern').displayLabel, 'Brazil (South)');
});

test('getTargetNewsCountry falls back safely when dialect is unknown or mismatched with language', () => {
  const fallbackEs = getTargetNewsCountry('es', 'eu_portuguese');
  assert.equal(fallbackEs.languageCode, 'es');
  assert.equal(fallbackEs.countryName, 'Mexico');

  const fallbackPt = getTargetNewsCountry('pt', 'unknown_dialect');
  assert.equal(fallbackPt.languageCode, 'pt');
  assert.equal(fallbackPt.countryName, 'Brazil');
});

test('sanitizeExternalHttpUrl allows only http(s) URLs and rejects unsafe schemes', () => {
  assert.equal(
    sanitizeExternalHttpUrl('https://www.lanacion.com.ar/politica/nota'),
    'https://www.lanacion.com.ar/politica/nota'
  );
  assert.equal(sanitizeExternalHttpUrl('http://example.com/news'), 'http://example.com/news');
  assert.equal(sanitizeExternalHttpUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeExternalHttpUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(sanitizeExternalHttpUrl('not a url'), '');
  assert.equal(sanitizeExternalHttpUrl(null), '');
});

test('parseGroundedHeadlinesJson handles raw JSON, fenced JSON, and prose-wrapped JSON', () => {
  const raw = JSON.stringify({headlines: [{title: 'Noticia 1'}, {title: 'Noticia 2'}]});
  assert.equal(parseGroundedHeadlinesJson(raw).length, 2);

  const fenced =
    'Here are the latest headlines:\n```json\n{"headlines": [{"title": "Titular A"}]}\n```\nHope this helps.';
  assert.deepEqual(parseGroundedHeadlinesJson(fenced), [{title: 'Titular A'}]);

  const proseWrapped = 'Latest items: [{"title": "Manchete 1"}, {"title": "Manchete 2"}] — verified.';
  assert.equal(parseGroundedHeadlinesJson(proseWrapped).length, 2);

  assert.deepEqual(parseGroundedHeadlinesJson('no json here'), []);
});
