import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getCombinedMilitaryEntries,
  getOfflineMilitaryScripts,
  lookupMilitaryRepoWord,
  lookupOfflineMilitaryPhrase,
  searchMilitaryRepository,
  stripEnglishQuestionWrapper,
} from './militaryRepoSearch';
import {MILITARY_SPECIALTIES} from '../data/militaryRepo';

test('stripEnglishQuestionWrapper cleans common conversational prompts', () => {
  assert.equal(stripEnglishQuestionWrapper('How do I say hydraulic leak in Spanish?'), 'hydraulic leak');
  assert.equal(stripEnglishQuestionWrapper("What's the word for close air support in Portuguese"), 'close air support');
  assert.equal(stripEnglishQuestionWrapper('Translate FOD walk please'), 'fod walk');
});

test('Spanish and Portuguese combined offline military repositories have full specialty coverage and parity', () => {
  const esEntries = getCombinedMilitaryEntries('es');
  const ptEntries = getCombinedMilitaryEntries('pt');

  assert.ok(esEntries.length >= 180, `Expected >= 180 ES military entries, got ${esEntries.length}`);
  assert.ok(ptEntries.length >= 180, `Expected >= 180 PT military entries, got ${ptEntries.length}`);

  for (const spec of MILITARY_SPECIALTIES) {
    const esCount = esEntries.filter((e) => e.specialty === spec.id).length;
    const ptCount = ptEntries.filter((e) => e.specialty === spec.id).length;
    assert.ok(esCount >= 5, `Expected >= 5 ES entries for specialty ${spec.id}, got ${esCount}`);
    assert.ok(ptCount >= 5, `Expected >= 5 PT entries for specialty ${spec.id}, got ${ptCount}`);
  }
});

test('lookupOfflineMilitaryPhrase resolves Air Force flight, maintenance, radio, AGI, ISR, and server queries in ES and PT', () => {
  const queries = [
    'how do I say hydraulic leak',
    'rotary wing',
    'radio check',
    'close air support',
    'JTAC',
    'FOD',
    'PPR',
    'ISR',
    'server down',
    'aerial refueling',
    'NVG',
    'cleared hot',
    'AESA',
    'brownout',
  ];

  for (const lang of ['es', 'pt'] as const) {
    for (const q of queries) {
      const hit = lookupOfflineMilitaryPhrase(lang, q);
      assert.ok(hit, `Expected offline military match for "${q}" in ${lang}`);
      assert.ok(hit.tot.targetPhrase.length > 0);
      assert.ok(hit.options.length >= 1);
      assert.ok(hit.options[0].expression.length > 0);
    }
  }
});

test('lookupOfflineMilitaryPhrase returns null for casual everyday non-military sentences so AI handles them', () => {
  const casualQueries = [
    "I'm running late because of traffic",
    'Where is the nearest coffee shop?',
    'Nice to meet you, how was your weekend?',
    'Can I get the check please?',
    'My flight was delayed and my luggage is missing at the hotel',
  ];

  for (const lang of ['es', 'pt'] as const) {
    for (const q of casualQueries) {
      const hit = lookupOfflineMilitaryPhrase(lang, q);
      assert.equal(hit, null, `Did not expect offline military match for casual query "${q}" in ${lang}`);
    }
  }
});

test('lookupMilitaryRepoWord resolves Spanish/Portuguese acronyms and operational terms offline', () => {
  const esFod = lookupMilitaryRepoWord('es', ['fod']);
  assert.ok(esFod);
  assert.match(esFod.meaning.toLowerCase(), /foreign object debris|fod/);

  const ptEvam = lookupMilitaryRepoWord('pt', ['evam']);
  assert.ok(ptEvam);
  assert.match(ptEvam.meaning.toLowerCase(), /medevac|evacuation|hoist/);

  const esJtac = lookupMilitaryRepoWord('es', ['jtac']);
  assert.ok(esJtac);
  assert.match(esJtac.meaning.toLowerCase(), /jtac|terminal attack/);
});

test('searchMilitaryRepository filters cleanly by specialty and searches bidirectionally', () => {
  const maintEs = searchMilitaryRepository('es', 'hidraulica', {specialty: 'maintenance'});
  assert.ok(maintEs.length >= 1);
  assert.ok(maintEs.every((e) => e.specialty === 'maintenance'));

  const isrPt = searchMilitaryRepository('pt', 'cross-cueing', {specialty: 'radar_isr'});
  assert.ok(isrPt.length >= 1);
  assert.ok(isrPt.every((e) => e.specialty === 'radar_isr'));

  const serverEs = searchMilitaryRepository('es', 'server', {specialty: 'logistics_it'});
  assert.ok(serverEs.length >= 1);
});

test('getOfflineMilitaryScripts returns 6 complete 5-turn operational scripts for both ES and PT', () => {
  for (const lang of ['es', 'pt'] as const) {
    const scripts = getOfflineMilitaryScripts(lang);
    assert.equal(scripts.length, 6);
    for (const script of scripts) {
      assert.equal(script.turns.length, 5, `Script ${script.id} (${lang}) should have 5 turns`);
      assert.ok(script.keyTerms.length >= 3);
      for (const turn of script.turns) {
        assert.ok(turn.speaker.trim().length > 0);
        assert.ok(turn.text.trim().length > 0);
        assert.ok(turn.english.trim().length > 0);
      }
    }
  }

  const maintScripts = getOfflineMilitaryScripts('es', 'maintenance');
  assert.equal(maintScripts.length, 1);
});
