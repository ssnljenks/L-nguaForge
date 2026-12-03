import assert from 'node:assert/strict';
import test from 'node:test';
import {TUTORS} from '../src/data/tutors.ts';
import {buildTalkSystemPrompt, resolveTalkSessionContext} from './talkPrompt.ts';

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
