import assert from 'node:assert/strict';
import test from 'node:test';
import {speechLangFor} from '../utils/dlptPassage.ts';
import {DIALECTS, DIALECTS_BY_LANGUAGE, getDefaultDialect, getDialectInfo} from './dialects.ts';
import {getTalkTutorForDialect, getTutorById, TUTORS} from './tutors.ts';

test('dialect ids are unique and defaults are unchanged', () => {
  assert.equal(new Set(DIALECTS.map((d) => d.id)).size, DIALECTS.length);
  assert.equal(getDefaultDialect('es'), 'neutral_latam');
  assert.equal(getDefaultDialect('pt'), 'br_standard');
});

test('every persona points at a selectable dialect of its own language', () => {
  for (const t of TUTORS) {
    const d = DIALECTS_BY_LANGUAGE[t.language].find((x) => x.id === t.dialectId);
    assert.ok(d, `${t.id} → ${t.dialectId} is not selectable`);
  }
});

test('every selectable dialect has exactly one persona, or a declared fallback persona and note (never both)', () => {
  for (const d of DIALECTS) {
    const own = TUTORS.filter((t) => t.dialectId === d.id);
    assert.ok(own.length <= 1, `${d.id} has ${own.length} personas`);
    if (own.length === 1) {
      assert.equal(d.talkFallbackTutorId, undefined, `${d.id} has a persona and a fallback`);
      assert.deepEqual(getTalkTutorForDialect(d.language, d.id), {tutor: own[0], isFallback: false});
    } else {
      const fb = getTutorById(d.talkFallbackTutorId);
      assert.ok(fb && fb.language === d.language, `${d.id} needs a same-language fallback persona`);
      assert.ok(d.talkFallbackNote && d.talkFallbackNote.includes(fb.name), `${d.id} note must name ${fb?.name}`);
      const resolved = getTalkTutorForDialect(d.language, d.id);
      assert.equal(resolved.tutor.id, fb.id);
      assert.equal(resolved.isFallback, true);
    }
  }
});

test('Mexico is selectable and is Sofía’s dialect; Brazil and Portugal both have personas; Sul falls back to Rio', () => {
  assert.equal(getDialectInfo('es', 'mexican').short, 'Mexico');
  assert.equal(getTalkTutorForDialect('es', 'mexican').tutor.id, 'es-cdmx-sofia');
  assert.equal(getTalkTutorForDialect('es', 'neutral_latam').isFallback, true);
  assert.equal(getTalkTutorForDialect('pt', 'br_standard').tutor.city, 'Rio de Janeiro');
  assert.equal(getTalkTutorForDialect('pt', 'eu_portuguese').tutor.city, 'Lisbon');
  assert.equal(getTalkTutorForDialect('pt', 'br_southern').tutor.id, 'pt-rio-lucas');
  // A Spanish id sent with Portuguese never yields a Spanish tutor.
  assert.equal(getTalkTutorForDialect('pt', 'rioplatense').tutor.language, 'pt');
});

test('device-voice tags come from the registry (DLPT player included) and keep the old fallbacks', () => {
  for (const d of DIALECTS) assert.equal(speechLangFor(d.language, d.id), d.bcp47, d.id);
  assert.equal(speechLangFor('es', 'mexican'), 'es-MX');
  assert.equal(speechLangFor('es', 'unknown'), 'es-ES');
  assert.equal(speechLangFor('pt', 'unknown'), 'pt-BR');
});
