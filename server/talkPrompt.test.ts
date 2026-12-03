import assert from 'node:assert/strict';
import test from 'node:test';
import {DIALECTS} from '../src/data/dialects.ts';
import {getRegisterGuide, REGISTER_GUIDES, REGISTER_LEVELS} from '../src/data/talkRegister.ts';
import {getTalkTutorForDialect, TUTORS} from '../src/data/tutors.ts';
import {buildRegisterBlock, buildTalkSystemPrompt, resolveTalkSessionContext} from './talkPrompt.ts';

const LEVELS = [0, 1, 2, 3, 4] as const;

function promptFor(tutorId: string, slangLevel: number, channel: 'live' | 'text' = 'text'): string {
  const tutor = TUTORS.find((t) => t.id === tutorId)!;
  const ctx = resolveTalkSessionContext({
    language: tutor.language,
    dialect: tutor.dialectId,
    tutorId,
    sceneId: 'just_chatting',
    slangLevel,
    correctionMode: 'recast',
  });
  return buildTalkSystemPrompt(ctx, {channel});
}

/** Lines present in `a` but not in `b`. */
function linesOnlyIn(a: string, b: string): string[] {
  const other = new Set(b.split('\n'));
  return a.split('\n').filter((l) => l.trim() && !other.has(l));
}

test('every slider position produces a different prompt for every tutor, on both channels', () => {
  for (const tutor of TUTORS) {
    for (const channel of ['text', 'live'] as const) {
      const prompts = LEVELS.map((l) => promptFor(tutor.id, l, channel));
      assert.equal(new Set(prompts).size, LEVELS.length, `${tutor.id} ${channel}`);
    }
  }
});

test('every tutor (dialect) produces a different prompt at every slider position', () => {
  for (const level of LEVELS) {
    const prompts = TUTORS.map((t) => promptFor(t.id, level));
    assert.equal(new Set(prompts).size, TUTORS.length, `level ${level}`);
  }
});

test('the slider position reaches the prompt from the request body, including as a string; junk falls back to 2', () => {
  const base = {language: 'es', dialect: 'rioplatense', tutorId: 'es-ba-mateo'};
  assert.equal(resolveTalkSessionContext({...base, slangLevel: 4}).slangLevel, 4);
  assert.equal(resolveTalkSessionContext({...base, slangLevel: '0'}).slangLevel, 0);
  assert.equal(resolveTalkSessionContext({...base, slangLevel: 9}).slangLevel, 4);
  assert.equal(resolveTalkSessionContext({...base}).slangLevel, 2);
  assert.equal(resolveTalkSessionContext({...base, slangLevel: 'street'}).slangLevel, 2);
});

test('textbook and street prompts differ by more than a label', () => {
  for (const tutor of TUTORS) {
    const textbook = promptFor(tutor.id, 0);
    const street = promptFor(tutor.id, 4);
    assert.ok(linesOnlyIn(street, textbook).length >= 1, tutor.id);
    assert.ok(linesOnlyIn(textbook, street).length >= 1, tutor.id);
  }
});

// ---- Concrete per-position and per-dialect content (src/data/talkRegister.ts) ----

test('every persona dialect has a register guide with local words, clipped forms, swaps and a never-say list', () => {
  for (const tutor of TUTORS) {
    const g = getRegisterGuide(tutor.dialectId);
    assert.ok(g, tutor.dialectId);
    assert.ok(g.localWords.length >= 5 && g.clippedForms.length >= 1 && g.standardSwaps.length >= 3, tutor.id);
    assert.ok(g.neverSay.length >= 3, tutor.id);
  }
  // Every guide belongs to a selectable dialect that has its own persona.
  for (const id of Object.keys(REGISTER_GUIDES))
    assert.ok(
      TUTORS.some((t) => t.dialectId === id),
      id
    );
});

test('Textbook: no slang list to weave in, standard swaps and a do-not-use list for the dialect, long sentences', () => {
  for (const tutor of TUTORS) {
    const p = promptFor(tutor.id, 0);
    const g = getRegisterGuide(tutor.dialectId)!;
    assert.ok(!p.includes('weave in'), `${tutor.id}: textbook must not ask for slang`);
    assert.ok(!p.includes('Signature features'), tutor.id);
    assert.match(p, /Use the standard word, not the local one/);
    for (const s of g.standardSwaps) assert.ok(p.includes(`${s.standard} (not ${s.local})`), `${tutor.id}: ${s.local}`);
    assert.match(p, /Do NOT use these local words: /);
    assert.match(p, /at least one subordinate clause/);
    assert.match(p, /REGISTER CHECK before every reply: position 0\/4 "Textbook"/);
  }
});

test('Street: dialect slang, clipped forms and short clipped sentences; never the do-not-use list', () => {
  for (const tutor of TUTORS) {
    const p = promptFor(tutor.id, 4);
    const g = getRegisterGuide(tutor.dialectId)!;
    for (const w of g.localWords) assert.ok(p.includes(`"${w.term}"`), `${tutor.id}: ${w.term}`);
    assert.match(p, /Clipped or contracted spoken forms to use/);
    for (const c of g.clippedForms) assert.ok(p.includes(`"${c.term}"`), `${tutor.id}: ${c.term}`);
    assert.match(p, /mostly under 8 words/);
    assert.ok(!p.includes('Do NOT use these local words'), tutor.id);
  }
});

test('each position has its own rules, sentence length and local-word budget', () => {
  for (const tutor of TUTORS) {
    for (const level of REGISTER_LEVELS) {
      const p = promptFor(tutor.id, level.level);
      for (const rule of level.rules) assert.ok(p.includes(rule), `${tutor.id} L${level.level}`);
      assert.ok(p.includes(level.sentences.text), `${tutor.id} L${level.level} text length`);
      assert.ok(promptFor(tutor.id, level.level, 'live').includes(level.sentences.live), `${tutor.id} live length`);
      // Rules of the other positions are absent.
      for (const other of REGISTER_LEVELS.filter((x) => x.level !== level.level))
        assert.ok(!p.includes(other.rules[0]), `${tutor.id} L${level.level} leaks L${other.level}`);
    }
  }
});

test('no vulgarity at any position: the dialect never-say list and the general rule are always present', () => {
  for (const tutor of TUTORS)
    for (const level of LEVELS) {
      const p = promptFor(tutor.id, level);
      assert.match(p, /no vulgar, sexual, insulting or offensive words, ever/);
      for (const bad of getRegisterGuide(tutor.dialectId)!.neverSay) assert.ok(p.includes(bad), `${tutor.id}: ${bad}`);
    }
});

test('a dialect’s street prompt does not hand the model another dialect’s slang', () => {
  for (const tutor of TUTORS) {
    const p = promptFor(tutor.id, 4);
    const own = new Set(getRegisterGuide(tutor.dialectId)!.localWords.map((w) => w.term));
    for (const other of TUTORS.filter((t) => t.language === tutor.language && t.id !== tutor.id)) {
      for (const w of getRegisterGuide(other.dialectId)!.localWords) {
        if (own.has(w.term)) continue;
        assert.ok(!p.includes(`"${w.term}"`), `${tutor.id} prompt contains ${other.dialectId} term ${w.term}`);
      }
    }
  }
});

test('recasts follow the register: local form from Casual up, standard form at Textbook/Neutral', () => {
  const p = promptFor('es-ba-mateo', 0);
  assert.match(p, /at Textbook and Neutral, the standard form/);
});

test('work talk follows the slider instead of forcing a professional register', () => {
  const ctx = resolveTalkSessionContext({
    language: 'es',
    dialect: 'rioplatense',
    tutorId: 'es-ba-mateo',
    workTalk: true,
    domain: 'aviation_logistics',
    slangLevel: 4,
  });
  const p = buildTalkSystemPrompt(ctx, {channel: 'text'});
  assert.ok(!/professional register by default/.test(p));
  assert.match(p, /Your register follows the REGISTER section/);
  assert.match(p, /"Street"/);
});

test('fallback dialects reach the prompt through their fallback persona with that persona’s guide', () => {
  for (const d of DIALECTS.filter((x) => x.talkFallbackTutorId)) {
    const ctx = resolveTalkSessionContext({language: d.language, dialect: d.id, slangLevel: 3});
    const expected = getTalkTutorForDialect(d.language, d.id).tutor;
    assert.equal(ctx.tutor.id, expected.id, d.id);
    assert.ok(buildTalkSystemPrompt(ctx, {channel: 'live'}).includes(expected.city), d.id);
  }
});

test('the register block used by "How do locals say" is the same one the conversation uses', () => {
  const tutor = TUTORS.find((t) => t.id === 'pt-lis-tiago')!;
  const block = buildRegisterBlock(0, tutor, 'Portuguese');
  assert.ok(promptFor('pt-lis-tiago', 0).includes(block));
  assert.match(block, /estar a \+ infinitive/);
});
