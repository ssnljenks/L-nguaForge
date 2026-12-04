import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DLPT_SETUP,
  DLPT_PRACTICE_LEVELS,
  describeLength,
  describeMode,
  describeSkill,
  FULL_TEST_QUESTIONS,
  isDlptPracticeLevel,
  sanitizeDlptSetup,
  toPracticeLevel,
} from './dlptSetup.ts';

test('the start screen offers ILR levels 1 to 3 and Work focus is off by default', () => {
  assert.deepEqual(DLPT_PRACTICE_LEVELS, ['1', '1+', '2', '2+', '3']);
  assert.equal(DEFAULT_DLPT_SETUP.workFocus, false);
  assert.equal(DEFAULT_DLPT_SETUP.mode, 'practice');
  assert.equal(DEFAULT_DLPT_SETUP.timer, false);
  assert.ok(isDlptPracticeLevel('1+'));
  assert.ok(!isDlptPracticeLevel('3+'));
  assert.equal(toPracticeLevel('3+'), '3');
  assert.equal(toPracticeLevel('1+'), '1+');
});

test('remembered choices are restored, and anything invalid falls back to the default', () => {
  const stored = {
    skill: 'listening',
    level: '2+',
    length: 'mini',
    mode: 'test',
    topic: 'economy',
    workFocus: true,
    timer: true,
    audioPreference: 'real_only',
  };
  assert.deepEqual(sanitizeDlptSetup(stored), stored);
  assert.deepEqual(
    sanitizeDlptSetup({
      skill: 'speaking',
      level: '4',
      length: 'huge',
      mode: 'exam',
      topic: 'sports',
      workFocus: 'yes',
      audioPreference: 'invalid_mode',
    }),
    DEFAULT_DLPT_SETUP
  );
  assert.equal(sanitizeDlptSetup(null), undefined);
  assert.equal(sanitizeDlptSetup([]), undefined);
});

test('full length uses the real tests’ question counts from the familiarization guides', () => {
  assert.deepEqual(FULL_TEST_QUESTIONS.es, {reading: 35, listening: 30});
  assert.deepEqual(FULL_TEST_QUESTIONS.pt, {reading: 60, listening: 60});
  assert.equal(describeLength('full', 'es', 'reading'), '35 questions, 3 hours');
  assert.equal(describeLength('short', 'pt', 'listening'), '3 passages');
  assert.equal(describeLength('mini', 'pt', 'listening'), '8 passages');
});

test('skill and mode descriptions match Reading vs Listening per the familiarization guides', () => {
  const reading = describeMode('practice', 'reading', 'es');
  const listening = describeMode('practice', 'listening', 'es');
  assert.ok(!/audio/i.test(reading), `reading practice description should not mention audio: ${reading}`);
  assert.match(listening, /Replay the audio as often as you like/i);

  assert.ok(!/audio|plays twice/i.test(describeMode('test', 'reading', 'es')));
  assert.match(describeMode('test', 'listening', 'es'), /plays twice/i);
  assert.ok(!/audio|plays twice/i.test(describeMode('test', 'reading', 'pt')));
  assert.match(describeMode('test', 'listening', 'pt'), /plays twice/i);

  assert.match(describeSkill('reading', 'es'), /~500 words.*up to 5 questions/i);
  assert.match(describeSkill('listening', 'es'), /~2\.5 min.*up to 3 questions/i);
  assert.match(describeSkill('reading', 'pt'), /~400 words.*up to 4 questions/i);
  assert.match(describeSkill('listening', 'pt'), /~2 min.*up to 2 questions/i);
});
