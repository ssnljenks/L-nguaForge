import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getLiveMicSensitivityOption,
  getServerVadConfig,
  LiveMicGate,
  MIC_GATE_PROFILES,
  normalizeLiveMicSensitivity,
} from './liveMicGate.ts';

function makePcm(value = 1200, length = 1600): Int16Array {
  const buf = new Int16Array(length);
  buf.fill(value);
  return buf;
}

function isAllZero(buf: Int16Array): boolean {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

test('normalizeLiveMicSensitivity defaults invalid inputs to balanced', () => {
  assert.equal(normalizeLiveMicSensitivity('quiet'), 'quiet');
  assert.equal(normalizeLiveMicSensitivity('balanced'), 'balanced');
  assert.equal(normalizeLiveMicSensitivity('noisy'), 'noisy');
  assert.equal(normalizeLiveMicSensitivity('ultra'), 'balanced');
  assert.equal(normalizeLiveMicSensitivity(undefined), 'balanced');
  assert.equal(getLiveMicSensitivityOption('noisy').shortLabel, 'Outdoors');
});

test('balanced gate blocks distant birdsong and single-frame chirps, passes real speech with hangover', () => {
  const gate = new LiveMicGate('balanced');
  const raw = makePcm(1500, 320);

  // Ambient birdsong below openRms is muted to equal-length silence.
  const ambient = gate.processFrame(raw, 0.012, false);
  assert.equal(ambient.passed, false);
  assert.equal(ambient.output.length, raw.length);
  assert.equal(isAllZero(ambient.output), true);

  // Single brief bird chirp spike above openRms does not open the gate (needs 2 sustained frames).
  const chirp = gate.processFrame(raw, 0.045, false);
  assert.equal(chirp.passed, false);
  assert.equal(isAllZero(chirp.output), true);

  // Drop back to ambient resets onset count.
  assert.equal(gate.processFrame(raw, 0.008, false).passed, false);

  // Sustained speech (2 frames) opens the gate and forwards raw PCM.
  assert.equal(gate.processFrame(raw, 0.04, false).passed, false);
  const opened = gate.processFrame(raw, 0.04, false);
  assert.equal(opened.passed, true);
  assert.equal(opened.output, raw);

  // Hangover keeps trailing syllables open for 6 frames, then closes cleanly to silence.
  for (let i = 0; i < MIC_GATE_PROFILES.balanced.hangoverFrames; i++) {
    assert.equal(gate.processFrame(raw, 0.004, false).passed, true);
  }
  const closed = gate.processFrame(raw, 0.004, false);
  assert.equal(closed.passed, false);
  assert.equal(isAllZero(closed.output), true);
});

test('balanced gate resists false barge-in while AI speaks until sustained loud speech', () => {
  const gate = new LiveMicGate('balanced');
  const raw = makePcm(2000, 320);

  // Moderate background noise while AI speaks is blocked.
  for (let i = 0; i < 5; i++) {
    const res = gate.processFrame(raw, 0.04, true);
    assert.equal(res.passed, false);
    assert.equal(isAllZero(res.output), true);
  }

  // Brief loud noise (2 frames) still blocked; 3rd sustained frame barges in.
  assert.equal(gate.processFrame(raw, 0.09, true).passed, false);
  assert.equal(gate.processFrame(raw, 0.09, true).passed, false);
  const barged = gate.processFrame(raw, 0.09, true);
  assert.equal(barged.passed, true);
  assert.equal(barged.output, raw);
});

test('noisy / outdoors mode disables AGC, blocks all barge-in while AI speaks, and sets server NO_INTERRUPTION', () => {
  const gate = new LiveMicGate('noisy');
  const raw = makePcm(4000, 320);

  assert.equal(MIC_GATE_PROFILES.noisy.autoGainControl, false);
  assert.equal(getServerVadConfig('noisy').allowInterruption, false);
  assert.equal(getServerVadConfig('noisy').startSensitivity, 'low');
  assert.equal(getServerVadConfig('balanced').allowInterruption, true);

  // Even loud outdoor sounds never pass while AI is speaking.
  for (let i = 0; i < 6; i++) {
    const res = gate.processFrame(raw, 0.35, true);
    assert.equal(res.passed, false);
    assert.equal(isAllZero(res.output), true);
  }

  // Once AI finishes speaking, clear close-mic voice opens the gate after 2 frames.
  assert.equal(gate.processFrame(raw, 0.06, false).passed, false);
  assert.equal(gate.processFrame(raw, 0.06, false).passed, true);
});

test('switching sensitivity mid-call immediately updates noise shield behavior', () => {
  const gate = new LiveMicGate('quiet');
  const raw = makePcm(1000, 320);

  assert.equal(gate.processFrame(raw, 0.015, false).passed, true);
  gate.setSensitivity('noisy');
  assert.equal(gate.getSensitivity(), 'noisy');
  assert.equal(gate.processFrame(raw, 0.015, false).passed, false);
  assert.equal(gate.processFrame(raw, 0.25, true).passed, false);
});
