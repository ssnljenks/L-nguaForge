import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeEffectiveMicWaveformLevel,
  describeSilentVoiceCapture,
  MIC_SIGNAL_THRESHOLD,
  MIN_SPEECH_BURST_MS,
  selectOpiPttEngine,
  shouldSkipBackgroundCallAudio,
} from './opiVoiceCapture.ts';

test('selectOpiPttEngine prefers direct mic recorder on iOS and Android whenever recording is supported', () => {
  assert.equal(
    selectOpiPttEngine({
      platform: 'ios',
      sttSupported: true,
      sttFailed: false,
      canRecordAudio: true,
      preferDirectRecorder: false,
    }),
    'recorder'
  );
  assert.equal(
    selectOpiPttEngine({
      platform: 'android',
      sttSupported: true,
      sttFailed: false,
      canRecordAudio: true,
      preferDirectRecorder: false,
    }),
    'recorder'
  );
});

test('selectOpiPttEngine uses STT first on desktop when healthy, failing over to recorder on missing/failed/silent STT', () => {
  assert.equal(
    selectOpiPttEngine({
      platform: 'desktop',
      sttSupported: true,
      sttFailed: false,
      canRecordAudio: true,
      preferDirectRecorder: false,
    }),
    'stt'
  );
  assert.equal(
    selectOpiPttEngine({
      platform: 'desktop',
      sttSupported: false,
      sttFailed: false,
      canRecordAudio: true,
      preferDirectRecorder: false,
    }),
    'recorder'
  );
  assert.equal(
    selectOpiPttEngine({
      platform: 'desktop',
      sttSupported: true,
      sttFailed: true,
      canRecordAudio: true,
      preferDirectRecorder: false,
    }),
    'recorder'
  );
  assert.equal(
    selectOpiPttEngine({
      platform: 'desktop',
      sttSupported: true,
      sttFailed: false,
      canRecordAudio: true,
      preferDirectRecorder: true,
    }),
    'recorder'
  );
});

test('selectOpiPttEngine falls back to STT when MediaRecorder is unavailable and returns none when neither exists', () => {
  assert.equal(
    selectOpiPttEngine({
      platform: 'ios',
      sttSupported: true,
      sttFailed: false,
      canRecordAudio: false,
      preferDirectRecorder: false,
    }),
    'stt'
  );
  assert.equal(
    selectOpiPttEngine({
      platform: 'desktop',
      sttSupported: false,
      sttFailed: false,
      canRecordAudio: false,
      preferDirectRecorder: false,
    }),
    'none'
  );
  assert.equal(
    selectOpiPttEngine({
      platform: 'desktop',
      sttSupported: true,
      sttFailed: true,
      canRecordAudio: false,
      preferDirectRecorder: false,
    }),
    'none'
  );
});

test('shouldSkipBackgroundCallAudio avoids microphone contention in Push-to-Talk and mobile STT', () => {
  assert.equal(
    shouldSkipBackgroundCallAudio({platform: 'desktop', sttSupported: true, inputMode: 'push_to_talk'}),
    true
  );
  assert.equal(
    shouldSkipBackgroundCallAudio({platform: 'desktop', sttSupported: false, inputMode: 'push_to_talk'}),
    true
  );
  assert.equal(shouldSkipBackgroundCallAudio({platform: 'ios', sttSupported: true, inputMode: 'hands_free'}), true);
  assert.equal(shouldSkipBackgroundCallAudio({platform: 'android', sttSupported: true, inputMode: 'hands_free'}), true);
  assert.equal(
    shouldSkipBackgroundCallAudio({platform: 'desktop', sttSupported: true, inputMode: 'hands_free'}),
    false
  );
  assert.equal(
    shouldSkipBackgroundCallAudio({platform: 'android', sttSupported: false, inputMode: 'hands_free'}),
    false
  );
});

test('describeSilentVoiceCapture reports exact cause for short press, dead mic, unrecognized speech, and failover', () => {
  assert.match(
    describeSilentVoiceCapture({hadAudioSignal: false, durationMs: 1200, switchedToDirectMic: true}),
    /switched to direct mic recording/i
  );
  assert.match(
    describeSilentVoiceCapture({hadAudioSignal: false, durationMs: MIN_SPEECH_BURST_MS - 50}),
    /hold the button slightly longer/i
  );
  assert.match(
    describeSilentVoiceCapture({hadAudioSignal: false, durationMs: MIN_SPEECH_BURST_MS + 300}),
    /no microphone sound was detected/i
  );
  assert.match(
    describeSilentVoiceCapture({hadAudioSignal: true, durationMs: MIN_SPEECH_BURST_MS + 300}),
    /microphone heard sound, but no words were recognized/i
  );
  assert.ok(MIC_SIGNAL_THRESHOLD > 0 && MIC_SIGNAL_THRESHOLD < 0.1);
});

test('computeEffectiveMicWaveformLevel stays honest when a live mic meter reads silence and scales with real input', () => {
  const silentLive = computeEffectiveMicWaveformLevel({
    isExaminerSpeaking: false,
    isListeningOrCapturing: true,
    isThinking: false,
    micLevel: 0,
    hasLiveMicMeter: true,
    waveTick: 5,
  });
  assert.equal(silentLive, 0.06);

  const activeLive = computeEffectiveMicWaveformLevel({
    isExaminerSpeaking: false,
    isListeningOrCapturing: true,
    isThinking: false,
    micLevel: 0.72,
    hasLiveMicMeter: true,
    waveTick: 5,
  });
  assert.equal(activeLive, 0.72);

  const clampedLive = computeEffectiveMicWaveformLevel({
    isExaminerSpeaking: false,
    isListeningOrCapturing: true,
    isThinking: false,
    micLevel: 2.5,
    hasLiveMicMeter: true,
    waveTick: 5,
  });
  assert.equal(clampedLive, 1);

  const idle = computeEffectiveMicWaveformLevel({
    isExaminerSpeaking: false,
    isListeningOrCapturing: false,
    isThinking: false,
    micLevel: 0.8,
    hasLiveMicMeter: true,
    waveTick: 5,
  });
  assert.equal(idle, 0);

  const thinking = computeEffectiveMicWaveformLevel({
    isExaminerSpeaking: false,
    isListeningOrCapturing: false,
    isThinking: true,
    micLevel: 0,
    hasLiveMicMeter: false,
    waveTick: 5,
  });
  assert.equal(thinking, 0.22);
});
