import assert from 'node:assert/strict';
import test from 'node:test';
import type {PrepEvaluation} from '../types';
import {
  DEFAULT_PREP_DEVICE_PREFS,
  detectWeakestPrepPhase,
  getPrepRoadmapPhase,
  mergeFocusedRetryIntoTranscript,
  PREP_ROADMAP,
  PREP_STARTERS_BY_LANGUAGE,
  sanitizePrepDevicePrefs,
} from './prepAssist.ts';

test('PREP_ROADMAP covers 0..90s contiguously with plain summaries and durations', () => {
  assert.equal(PREP_ROADMAP.length, 4);
  assert.equal(PREP_ROADMAP[0].startSec, 0);
  assert.equal(PREP_ROADMAP[3].endSec, 90);
  let totalDuration = 0;
  for (let i = 0; i < PREP_ROADMAP.length; i++) {
    const p = PREP_ROADMAP[i];
    assert.equal(p.endSec - p.startSec, p.durationSec);
    assert.ok(p.plainSummary.length > 0);
    totalDuration += p.durationSec;
    if (i > 0) {
      assert.equal(p.startSec, PREP_ROADMAP[i - 1].endSec);
    }
  }
  assert.equal(totalDuration, 90);
  assert.equal(getPrepRoadmapPhase('pivot').durationSec, 20);
});

test('PREP_STARTERS_BY_LANGUAGE provides 3 bilingual starters per phase for both ES and PT', () => {
  for (const lang of ['es', 'pt'] as const) {
    for (const phase of PREP_ROADMAP) {
      const chips = PREP_STARTERS_BY_LANGUAGE[lang][phase.id];
      assert.equal(chips.length, 3);
      for (const chip of chips) {
        assert.ok(chip.target.length > 0);
        assert.ok(chip.gloss.length > 0);
      }
    }
  }
});

test('detectWeakestPrepPhase selects missing or weak phase and breaks ties in favor of Closing / Pivot', () => {
  const baseEval: PrepEvaluation = {
    estimatedIlr: '2+',
    structureScore: 76,
    phaseFeedback: {
      point: 'Clear thesis stated right away.',
      reason: 'Strong explanation of the core cause.',
      example: 'Missing a concrete example to anchor the argument.',
      pivot: 'Good decisive closing statement.',
    },
    subjunctiveNote: 'Use subjunctive after aunque.',
    upgradedConclusion: 'Para concluir, es clave coordinar.',
  };
  assert.equal(detectWeakestPrepPhase(baseEval), 'example');

  const tieEval: PrepEvaluation = {
    ...baseEval,
    phaseFeedback: {
      point: 'Clear thesis.',
      reason: 'Solid reason.',
      example: 'Good example.',
      pivot: 'Good closing.',
    },
  };
  assert.equal(detectWeakestPrepPhase(tieEval), 'pivot');

  const cutoffEval: PrepEvaluation = {
    ...baseEval,
    phaseFeedback: {
      point: 'Clear main point.',
      reason: 'Solid explanation.',
      example: 'Could be slightly more specific.',
      pivot: 'Cut off before delivering a closing pivot.',
    },
  };
  assert.equal(detectWeakestPrepPhase(cutoffEval), 'pivot');
});

test('mergeFocusedRetryIntoTranscript prepends point retries and appends later phase retries cleanly', () => {
  assert.equal(
    mergeFocusedRetryIntoTranscript('La razón principal es...', 'En mi opinión, esto es clave.', 'point'),
    'En mi opinión, esto es clave. La razón principal es...'
  );
  assert.equal(
    mergeFocusedRetryIntoTranscript('En mi opinión, esto es clave.', 'Para concluir, debemos actuar.', 'pivot'),
    'En mi opinión, esto es clave. Para concluir, debemos actuar.'
  );
  assert.equal(mergeFocusedRetryIntoTranscript('', 'Solo cierre.', 'pivot'), 'Solo cierre.');
});

test('sanitizePrepDevicePrefs validates booleans and falls back safely', () => {
  assert.equal(sanitizePrepDevicePrefs(null), undefined);
  assert.deepEqual(sanitizePrepDevicePrefs({thinkTimeEnabled: true, phaseCuesEnabled: false, showStarters: false}), {
    thinkTimeEnabled: true,
    phaseCuesEnabled: false,
    showStarters: false,
  });
  assert.deepEqual(sanitizePrepDevicePrefs({thinkTimeEnabled: 'yes', phaseCuesEnabled: 1}), DEFAULT_PREP_DEVICE_PREFS);
});
