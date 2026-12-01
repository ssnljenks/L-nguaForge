import assert from 'node:assert/strict';
import test from 'node:test';
import {getTargetNewsCountry} from './briefNewsCountry.ts';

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
