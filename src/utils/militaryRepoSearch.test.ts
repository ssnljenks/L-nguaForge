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
import {ALL_MILITARY_REPO_ITEMS, MILITARY_SPECIALTIES} from '../data/militaryRepo';

test('stripEnglishQuestionWrapper cleans common conversational prompts', () => {
  assert.equal(stripEnglishQuestionWrapper('How do I say hydraulic leak in Spanish?'), 'hydraulic leak');
  assert.equal(stripEnglishQuestionWrapper("What's the word for close air support in Portuguese"), 'close air support');
  assert.equal(stripEnglishQuestionWrapper('Translate FOD walk please'), 'fod walk');
});

test('every repository entry has both a Spanish and a Portuguese term, note and example', () => {
  for (const item of ALL_MILITARY_REPO_ITEMS) {
    for (const lang of ['es', 'pt'] as const) {
      const v = item[lang];
      assert.ok(v.term.trim() && v.note.trim() && v.example.trim(), `${item.id} ${lang}`);
    }
  }
  const es = getCombinedMilitaryEntries('es');
  const pt = getCombinedMilitaryEntries('pt');
  for (const spec of MILITARY_SPECIALTIES) {
    assert.equal(
      es.some((e) => e.specialty === spec.id),
      pt.some((e) => e.specialty === spec.id),
      `${spec.id} present in both languages`
    );
  }
});

test('tactical procedures removed on Dec 1 are gone from entries, scripts and lookups', () => {
  const removedIds = [
    'agi-nine-line',
    'agi-ip-egress',
    'agi-friendly-danger-close',
    'agi-talk-on-visual',
    'agi-roz-aca-fscl',
    'agi-bda-cde',
    'isr-ew-rwr',
    'com-comsec-crypto',
    'com-freq-hop',
    'isr-relationships-sharing',
    'isr-handover-orbit',
  ];
  const ids = new Set(ALL_MILITARY_REPO_ITEMS.map((i) => i.id));
  for (const id of removedIds) assert.ok(!ids.has(id), id);
  const scriptIds = getOfflineMilitaryScripts('es').map((s) => s.id);
  assert.ok(!scriptIds.includes('script-agi-jtac') && !scriptIds.includes('script-isr-radar-cue'));
  assert.ok(!JSON.stringify(ALL_MILITARY_REPO_ITEMS).includes('305.4'), 'no specific tactical frequency');
  for (const lang of ['es', 'pt'] as const) {
    for (const q of [
      'cleared hot',
      '9-line brief',
      'chaff and flares',
      'frequency hopping',
      'COMSEC',
      'cross-cueing',
    ]) {
      assert.equal(lookupOfflineMilitaryPhrase(lang, q), null, `${q} (${lang})`);
    }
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

  const isrPt = searchMilitaryRepository('pt', 'radar', {specialty: 'radar_isr'});
  assert.ok(isrPt.length >= 1);
  assert.ok(isrPt.every((e) => e.specialty === 'radar_isr'));

  const serverEs = searchMilitaryRepository('es', 'server', {specialty: 'logistics_it'});
  assert.ok(serverEs.length >= 1);
});

test('getOfflineMilitaryScripts returns complete 5-turn scripts for both ES and PT', () => {
  for (const lang of ['es', 'pt'] as const) {
    const scripts = getOfflineMilitaryScripts(lang);
    assert.equal(scripts.length, getOfflineMilitaryScripts(lang === 'es' ? 'pt' : 'es').length);
    assert.ok(scripts.length >= 1);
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

test('entries awaiting a native speaker are flagged per language, and the flag reaches the Military Dict entries', () => {
  const flagged = ALL_MILITARY_REPO_ITEMS.flatMap((item) =>
    (['es', 'pt'] as const).filter((lang) => item[lang].needsReview).map((lang) => `${item.id}:${lang}`)
  );
  assert.deepEqual(flagged.sort(), [
    'agi-cas:es',
    'com-roger-wilco:pt',
    'com-standby-over-out:es',
    'flt-clearance-takeoff:es',
    'flt-clearance-takeoff:pt',
    'flt-formation-wingman:es',
    'flt-formation-wingman:pt',
    'flt-go-around:pt',
    'flt-nvg:es',
    'flt-sortie:pt',
    'mnt-airframe-corrosion:es',
    'mnt-airframe-corrosion:pt',
  ]);
  const ptSortie = getCombinedMilitaryEntries('pt').find((e) => e.id === 'flt-sortie');
  assert.match(ptSortie?.needsReview ?? '', /surtida/);
  assert.equal(getCombinedMilitaryEntries('es').find((e) => e.id === 'flt-sortie')?.needsReview, undefined);
});
