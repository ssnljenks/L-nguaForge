import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getLiveInputModeOption,
  getServerVadConfig,
  HANDS_FREE_MIC_PROFILE,
  HANDS_FREE_SERVER_VAD,
  LiveMicGate,
  normalizeLiveInputMode,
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

test('unified Hands-Free profile disables AGC and uses consistent server VAD', () => {
  assert.equal(HANDS_FREE_MIC_PROFILE.autoGainControl, false);
  assert.equal(HANDS_FREE_SERVER_VAD.startSensitivity, 'low');
  assert.equal(HANDS_FREE_SERVER_VAD.endSensitivity, 'low');
  assert.equal(HANDS_FREE_SERVER_VAD.allowInterruption, true);

  // Legacy sensitivity strings still normalize cleanly for saved backups, and all map to the unified VAD.
  assert.equal(normalizeLiveMicSensitivity('quiet'), 'quiet');
  assert.equal(normalizeLiveMicSensitivity('balanced'), 'balanced');
  assert.equal(normalizeLiveMicSensitivity('noisy'), 'noisy');
  assert.equal(normalizeLiveMicSensitivity('invalid'), 'balanced');
  assert.deepEqual(getServerVadConfig('quiet'), HANDS_FREE_SERVER_VAD);
  assert.deepEqual(getServerVadConfig('noisy'), HANDS_FREE_SERVER_VAD);

  assert.equal(normalizeLiveInputMode('push_to_talk'), 'push_to_talk');
  assert.equal(normalizeLiveInputMode('anything'), 'hands_free');
  assert.equal(getLiveInputModeOption('hands_free').shortLabel, 'Hands-Free');
});

test('Hands-Free gate blocks room hum and single-frame clicks, passes normal speech with hangover', () => {
  const gate = new LiveMicGate();
  const raw = makePcm(1500, 320);

  // Soft room hum below openRms is muted to equal-length digital silence.
  const ambient = gate.processFrame(raw, 0.014, false);
  assert.equal(ambient.passed, false);
  assert.equal(ambient.output.length, raw.length);
  assert.equal(isAllZero(ambient.output), true);

  // Single brief spike above openRms does not open the gate (needs 2 sustained frames).
  const click = gate.processFrame(raw, 0.05, false);
  assert.equal(click.passed, false);
  assert.equal(isAllZero(click.output), true);

  // Drop back resets onset count.
  assert.equal(gate.processFrame(raw, 0.008, false).passed, false);

  // Sustained speech (2 frames) opens the gate and forwards raw PCM.
  assert.equal(gate.processFrame(raw, 0.04, false).passed, false);
  const opened = gate.processFrame(raw, 0.04, false);
  assert.equal(opened.passed, true);
  assert.equal(opened.output, raw);

  // Hangover keeps trailing syllables open, then closes cleanly to silence.
  for (let i = 0; i < HANDS_FREE_MIC_PROFILE.hangoverFrames; i++) {
    assert.equal(gate.processFrame(raw, 0.004, false).passed, true);
  }
  const closed = gate.processFrame(raw, 0.004, false);
  assert.equal(closed.passed, false);
  assert.equal(isAllZero(closed.output), true);
});

test('Hands-Free echo shield blocks all speaker bleed while AI speaks and holds reverb cooldown after', () => {
  const gate = new LiveMicGate();
  const raw = makePcm(4000, 320);

  // Even loud speaker output never leaks into outgoing PCM while AI is speaking.
  for (let i = 0; i < 8; i++) {
    const res = gate.processFrame(raw, 0.45, true);
    assert.equal(res.passed, false);
    assert.equal(isAllZero(res.output), true);
  }

  // Immediately after AI stops, room reverb cooldown holds digital silence for echoCooldownFrames.
  for (let i = 0; i < HANDS_FREE_MIC_PROFILE.echoCooldownFrames; i++) {
    const tail = gate.processFrame(raw, 0.12, false);
    assert.equal(tail.passed, false);
    assert.equal(isAllZero(tail.output), true);
  }

  // Once cooldown expires, normal user speech opens the gate after 2 frames.
  assert.equal(gate.processFrame(raw, 0.04, false).passed, false);
  const spoken = gate.processFrame(raw, 0.04, false);
  assert.equal(spoken.passed, true);
  assert.equal(spoken.output, raw);
});

test('releaseForInterrupt clears echo cooldown immediately so user can speak right after tapping Interrupt', () => {
  const gate = new LiveMicGate();
  const raw = makePcm(2500, 320);

  // AI is actively speaking.
  assert.equal(gate.processFrame(raw, 0.3, true).passed, false);

  // User taps Interrupt -> cooldown is cleared immediately.
  gate.releaseForInterrupt();

  assert.equal(gate.processFrame(raw, 0.045, false).passed, false);
  const spoken = gate.processFrame(raw, 0.045, false);
  assert.equal(spoken.passed, true);
  assert.equal(spoken.output, raw);
});

test('ambient noise detector flags sustained room noise without false positives during transcribed speech', () => {
  const gate = new LiveMicGate();
  const raw = makePcm(1200, 320);

  // Long spoken monologue with periodic transcription updates never triggers noisy-room warning.
  for (let i = 0; i < HANDS_FREE_MIC_PROFILE.ambientNoiseFrames + 15; i++) {
    if (i % 10 === 5) gate.noteUserTranscript();
    const res = gate.processFrame(raw, 0.045, false);
    assert.equal(res.noisyRoom, false);
  }

  // Sustained ambient noise floor (e.g. car/TV/fan) with zero transcript triggers noisy-room banner.
  gate.reset();
  let flagged = false;
  for (let i = 0; i < HANDS_FREE_MIC_PROFILE.ambientNoiseFrames; i++) {
    const res = gate.processFrame(raw, 0.022, false);
    flagged = res.noisyRoom;
  }
  assert.equal(flagged, true);
  assert.equal(gate.isNoisyRoom(), true);
});

test('repeated un-transcribed noise bursts trigger noisy-room suggestion', () => {
  const gate = new LiveMicGate();
  const raw = makePcm(1800, 320);

  for (let burst = 0; burst < HANDS_FREE_MIC_PROFILE.falseTriggerThreshold; burst++) {
    // Open gate with brief noise burst (no transcript arrives).
    gate.processFrame(raw, 0.05, false);
    gate.processFrame(raw, 0.05, false);
    // Let hangover expire and gate close.
    for (let i = 0; i <= HANDS_FREE_MIC_PROFILE.hangoverFrames; i++) {
      gate.processFrame(raw, 0.005, false);
    }
  }

  assert.equal(gate.isNoisyRoom(), true);
});
