import assert from 'node:assert/strict';
import test from 'node:test';
import {getDlptTabRules, getMaxQuestionsPerPassage} from './dlptTabRules.ts';

test('questions per passage follow the guides: ES reading 5, listening 3; PT reading 4, listening 2', () => {
  assert.equal(getMaxQuestionsPerPassage('es', 'reading'), 5);
  assert.equal(getMaxQuestionsPerPassage('es', 'listening'), 3);
  assert.equal(getMaxQuestionsPerPassage('pt', 'reading'), 4);
  assert.equal(getMaxQuestionsPerPassage('pt', 'listening'), 2);
});

test('Test-like listening plays each passage exactly twice in both languages, with a tone, and Next waits', () => {
  for (const language of ['es', 'pt'] as const) {
    const rules = getDlptTabRules(language, 'listening', 'test');
    assert.equal(rules.audioPlays, 2);
    assert.equal(rules.toneBeforeSecondPlay, true);
    assert.equal(rules.nextWaitsForAudio, true);
    assert.equal(rules.instantFeedback, false);
  }
  // The guide difference is stated, not hidden.
  assert.match(
    getDlptTabRules('es', 'listening', 'test').caveat ?? '',
    /some passages play only once, and the guide does not say which/
  );
});

test('Spanish DLPT5-CA Test-like: adaptive, no skip, no back, no review', () => {
  for (const skill of ['reading', 'listening'] as const) {
    const rules = getDlptTabRules('es', skill, 'test');
    assert.equal(rules.profileId, 'dlpt5_ca');
    assert.equal(rules.adaptive, true);
    assert.equal(rules.mustAnswerAllBeforeNext, true);
    assert.equal(rules.allowBack, false);
    assert.equal(rules.allowFlag, false);
    assert.equal(rules.endReview, false);
  }
});

test('Portuguese Lower-Range Test-like: flag and end review, no guessing penalty; Back only in reading', () => {
  const reading = getDlptTabRules('pt', 'reading', 'test');
  const listening = getDlptTabRules('pt', 'listening', 'test');
  for (const rules of [reading, listening]) {
    assert.equal(rules.profileId, 'dlpt5_lower_range');
    assert.equal(rules.adaptive, false);
    assert.equal(rules.allowFlag, true);
    assert.equal(rules.endReview, true);
    assert.equal(rules.mustAnswerAllBeforeNext, false);
    assert.equal(rules.noGuessingPenalty, true);
    assert.ok(rules.notes.some((n) => /no penalty for guessing/i.test(n)));
  }
  assert.equal(reading.allowBack, true);
  assert.equal(listening.allowBack, false);
});

test('Practice: instant feedback, unlimited replays, free navigation, in both languages', () => {
  for (const language of ['es', 'pt'] as const) {
    for (const skill of ['reading', 'listening'] as const) {
      const rules = getDlptTabRules(language, skill, 'practice');
      assert.equal(rules.instantFeedback, true);
      assert.equal(rules.audioPlays, null);
      assert.equal(rules.allowBack, true);
      assert.equal(rules.endReview, false);
      assert.equal(rules.adaptive, false);
    }
  }
});

test('Reading rules never mention audio or replay; Listening rules describe spoken passages', () => {
  for (const language of ['es', 'pt'] as const) {
    for (const mode of ['practice', 'test'] as const) {
      const readingText = getDlptTabRules(language, 'reading', mode).notes.join(' ');
      const listeningText = getDlptTabRules(language, 'listening', mode).notes.join(' ');
      assert.ok(!/audio|replay|spoken/i.test(readingText), `unexpected audio wording in reading notes: ${readingText}`);
      assert.match(readingText, /Written passages/i);
      assert.match(listeningText, /Spoken passages/i);
    }
  }
});

test('Reading rules notes reflect the 3-question cap in this app while citing the real-test guide max', () => {
  for (const language of ['es', 'pt'] as const) {
    for (const mode of ['practice', 'test'] as const) {
      const notesText = getDlptTabRules(language, 'reading', mode).notes.join(' ');
      assert.match(notesText, /Up to 3 questions per passage here/);
      assert.ok(!/Up to 5 questions per passage\./i.test(notesText));
    }
  }
});
