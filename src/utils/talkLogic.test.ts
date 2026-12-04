import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDefaultTutor,
  getTutorById,
  getTutorForbiddenAtLevel0,
  getTutorSlangForLevel,
  getTutorsByLanguage,
  LIVE_VOICE_GENDER,
  TUTORS,
} from '../data/tutors.ts';
import type {VocabItem} from '../types.ts';
import {DIALECTS_BY_LANGUAGE} from './ilrLogic.ts';
import {
  annotateWrapUpItems,
  buildRegionalCandidates,
  buildTalkVocabSaveInput,
  clampSlangLevel,
  detectRegionalTermsInText,
  getEffectiveTalkSlangLevel,
  getSlangLevelSpec,
  isTalkTermPendingNativeReview,
  isTermInVocab,
  mergePickedUpItems,
} from './talkLogic.ts';

test('Settings dialects and Talk tutors have exact 1-to-1 parity across Spanish and Portuguese', () => {
  for (const lang of ['es', 'pt'] as const) {
    const settingDialectIds = DIALECTS_BY_LANGUAGE[lang].map((d) => d.id);
    const tutorDialectIds = getTutorsByLanguage(lang).map((t) => t.dialectId);
    assert.deepEqual(
      [...tutorDialectIds].sort(),
      [...settingDialectIds].sort(),
      `${lang} tutors must match Settings dialects 1-to-1`
    );
    assert.equal(new Set(tutorDialectIds).size, settingDialectIds.length, `${lang} tutor dialect IDs must be unique`);
    for (const dialectId of settingDialectIds) {
      const def = getDefaultTutor(lang, dialectId);
      assert.equal(def.dialectId, dialectId, `getDefaultTutor(${lang}, ${dialectId}) must return matching partner`);
    }
  }

  const esTutors = getTutorsByLanguage('es');
  const ptTutors = getTutorsByLanguage('pt');
  assert.equal(esTutors.length, 5);
  assert.equal(ptTutors.length, 4);
  assert.ok(esTutors.some((t) => t.id === 'es-latam-elena' && t.dialectId === 'neutral_latam'));
  assert.ok(esTutors.some((t) => t.id === 'es-cdmx-sofia' && t.dialectId === 'mexican'));
  assert.ok(ptTutors.some((t) => t.id === 'pt-poa-beatriz' && t.dialectId === 'br_southern'));

  for (const tutor of TUTORS) {
    assert.equal(tutor.scenes[0]?.id, 'just_chatting');
    assert.ok(tutor.scenes.length >= 4 && tutor.scenes.length <= 5);
    assert.ok(tutor.signatureFeatures.length >= 3);
    assert.ok(tutor.slangExamples.length >= 5);
    for (const lvl of [0, 1, 2, 3, 4] as const) {
      assert.ok(tutor.registerExamples[lvl].trim().length > 10, `${tutor.name} missing registerExamples[${lvl}]`);
    }
    assert.notEqual(
      tutor.registerExamples[0],
      tutor.registerExamples[4],
      `${tutor.name} Level 0 and Level 4 register examples must differ`
    );
  }
});

test('every Spanish and Portuguese Talk tutor uses a Gemini voice matching their gender', () => {
  const expectedGenders: Record<string, 'male' | 'female'> = {
    'es-latam-elena': 'female',
    'es-cdmx-sofia': 'female',
    'es-ba-mateo': 'male',
    'es-med-valeria': 'female',
    'es-sj-carlos': 'male',
    'pt-rio-lucas': 'male',
    'pt-ssa-camila': 'female',
    'pt-poa-beatriz': 'female',
    'pt-lis-tiago': 'male',
  };

  assert.equal(TUTORS.length, Object.keys(expectedGenders).length);
  for (const tutor of TUTORS) {
    assert.equal(tutor.gender, expectedGenders[tutor.id], `${tutor.name} gender mismatch`);
    assert.equal(
      LIVE_VOICE_GENDER[tutor.voiceName],
      tutor.gender,
      `${tutor.name} (${tutor.gender}) was assigned ${tutor.voiceName} (${LIVE_VOICE_GENDER[tutor.voiceName]})`
    );
  }
});

test('clampSlangLevel, getEffectiveTalkSlangLevel, and register slang gating enforce 0..4 progression', () => {
  assert.equal(clampSlangLevel(-3), 0);
  assert.equal(clampSlangLevel(2.6), 3);
  assert.equal(clampSlangLevel(9), 4);
  assert.equal(clampSlangLevel('oops'), 2);
  assert.equal(getSlangLevelSpec(0).label, 'Textbook');
  assert.equal(getSlangLevelSpec(4).label, 'Full street');

  // Work talk caps effective register at level 2 while casual talk preserves 0..4
  assert.equal(getEffectiveTalkSlangLevel(4, false), 4);
  assert.equal(getEffectiveTalkSlangLevel(4, true), 2);
  assert.equal(getEffectiveTalkSlangLevel(3, true), 2);
  assert.equal(getEffectiveTalkSlangLevel(1, true), 1);
  assert.equal(getEffectiveTalkSlangLevel(0, true), 0);

  for (const tutor of TUTORS) {
    assert.deepEqual(getTutorSlangForLevel(tutor, 0), [], `${tutor.name} must allow zero slang examples at Level 0`);
    const counts = ([0, 1, 2, 3, 4] as const).map((lvl) => getTutorSlangForLevel(tutor, lvl).length);
    for (let i = 1; i < counts.length; i++) {
      assert.ok(counts[i] >= counts[i - 1], `${tutor.name} slang examples should grow monotonically`);
    }
    assert.ok(counts[4] >= 5, `${tutor.name} should unlock full catalog by Level 4`);
    assert.ok(getTutorForbiddenAtLevel0(tutor).length >= 3, `${tutor.name} must define forbidden terms for Level 0`);
  }
});

test('selective native review flags only unverified regional/street slang and leaves widespread terms unmarked', () => {
  const elena = getTutorById('es-latam-elena');
  const mateo = getTutorById('es-ba-mateo');
  const sofia = getTutorById('es-cdmx-sofia');
  const beatriz = getTutorById('pt-poa-beatriz');

  // Widespread / verified everyday words remain clean
  assert.equal(isTalkTermPendingNativeReview('charlar', elena), false);
  assert.equal(isTalkTermPendingNativeReview('finde', elena), false);
  assert.equal(isTalkTermPendingNativeReview('tranquilo', mateo), false);

  // Unverified regional / street terms are flagged (including slash-separated variants)
  assert.equal(isTalkTermPendingNativeReview('laburo', mateo), true);
  assert.equal(isTalkTermPendingNativeReview('chamba', sofia), true);
  assert.equal(isTalkTermPendingNativeReview('bah', beatriz), true);
  assert.equal(isTalkTermPendingNativeReview('guri', beatriz), true);
  assert.equal(isTalkTermPendingNativeReview('guria', beatriz), true);

  const beatrizCandidates = buildRegionalCandidates(beatriz, []);
  const guriCandidate = beatrizCandidates.find((c) => c.term.toLowerCase() === 'guri');
  assert.equal(guriCandidate?.needsNativeReview, true);

  const elenaCandidates = buildRegionalCandidates(elena, []);
  const charlarCandidate = elenaCandidates.find((c) => c.term.toLowerCase() === 'charlar');
  assert.equal(charlarCandidate?.needsNativeReview, false);
});

test('detectRegionalTermsInText finds accent-insensitive whole words and phrases longest-first', () => {
  const mateo = getTutorById('es-ba-mateo');
  const candidates = buildRegionalCandidates(mateo, [
    [{term: 'por las dudas', meaning: 'just in case', regionTag: 'Rioplatense'}],
  ]);
  const segments = detectRegionalTermsInText(
    'Che, si salís por las dudas llevate un abrigo porque ese bar está re copado.',
    candidates
  );
  const matched = segments.filter((s) => s.match).map((s) => s.match?.term.toLowerCase());
  assert.deepEqual(matched, ['che', 'por las dudas', 're copado']);
  // Does not match partial inside another word ("laburo" inside "laboratorio")
  const noPartial = detectRegionalTermsInText('Fuimos al laboratorio ayer.', candidates);
  assert.equal(
    noPartial.some((s) => s.match),
    false
  );
});

test('mergePickedUpItems deduplicates normalized phrases and updates examples', () => {
  const merged = mergePickedUpItems(
    [{term: 'laburo', meaning: 'work / job', regionTag: 'Rioplatense'}],
    [
      {term: 'Laburo!', meaning: 'work / job', regionTag: 'Rioplatense', example: 'Mucho laburo hoy'},
      {term: 'che', meaning: 'hey', regionTag: 'Rioplatense'},
    ]
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].example, 'Mucho laburo hoy');
});

test('buildTalkVocabSaveInput omits domain in casual talk and attaches domain only in Work talk', () => {
  const casual = buildTalkVocabSaveInput({
    term: 'maneiro',
    meaning: 'cool / awesome',
    exampleSentence: 'Esse lugar é muito maneiro.',
    language: 'pt',
    dialect: 'br_standard',
    tutorId: 'pt-rio-lucas',
    workTalk: false,
    domain: 'maritime_surveillance',
  });
  assert.equal(casual.source, 'talk');
  assert.equal(casual.regionTag, 'Carioca');
  assert.equal(casual.domain, undefined);
  assert.equal(casual.category, 'Regional Idioms');

  const work = buildTalkVocabSaveInput({
    term: 'praticagem',
    meaning: 'harbor pilotage',
    exampleSentence: 'A praticagem confirmou a janela de entrada.',
    language: 'pt',
    dialect: 'br_standard',
    tutorId: 'pt-rio-lucas',
    workTalk: true,
    domain: 'maritime_surveillance',
  });
  assert.equal(work.source, 'talk');
  assert.equal(work.domain, 'maritime_surveillance');
  assert.equal(work.category, 'Operational/Military Terms');
});

test('annotateWrapUpItems caps at 8, dedupes, and flags terms already in Vocab', () => {
  const vocab: VocabItem[] = [
    {
      id: 'v1',
      term: 'Laburo',
      englishConcept: 'work',
      contextSentence: 'Tengo mucho laburo.',
      registerTag: 'Casual Local',
      category: 'Regional Idioms',
      language: 'es',
      dialect: 'rioplatense',
      createdAt: '2026-11-23T00:00:00.000Z',
      mastery: 'new',
      reviewCount: 0,
    },
  ];
  assert.equal(isTermInVocab('laburo', 'es', vocab), true);
  assert.equal(isTermInVocab('laburo', 'pt', vocab), false);

  const items = Array.from({length: 10}, (_, i) => ({
    term: i === 0 ? 'laburo' : i === 1 ? 'LABURO' : `término ${i}`,
    meaning: `meaning ${i}`,
    exampleFromConversation: `example ${i}`,
    regionTag: i === 2 ? 'Pattern' : 'Rioplatense',
    kind: (i === 2 ? 'pattern' : 'word') as 'pattern' | 'word',
  }));

  const annotated = annotateWrapUpItems(items, 'es', vocab);
  assert.equal(annotated.length, 8);
  assert.equal(annotated[0].alreadyInVocab, true);
  assert.equal(annotated[1].alreadyInVocab, false);
  assert.equal(annotated[1].kind, 'pattern');
});
