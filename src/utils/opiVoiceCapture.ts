import type {Platform} from '../audio/capabilities.ts';
import type {LiveInputMode} from '../types.ts';

export type OpiPttEngine = 'recorder' | 'stt' | 'none';

/** Minimum RMS audio level indicating the hardware microphone actually picked up non-silent sound. */
export const MIC_SIGNAL_THRESHOLD = 0.015;

/** Minimum hold/lock duration (ms) before treating an empty capture as a real speech attempt. */
export const MIN_SPEECH_BURST_MS = 350;

/**
 * Chooses the Push-to-Talk speech capture engine for OPI and Role-play calls:
 * - On phones (iOS / Android), always prefer direct microphone recording (`MediaRecorder` -> `/api/opi/transcribe`)
 *   when supported, avoiding broken iOS `webkitSpeechRecognition`, Android audio-focus conflicts, and VPN blocks.
 * - On desktop, use direct recording when browser SpeechRecognition is missing/failed or after a silent STT attempt.
 * - Falls back cleanly to browser SpeechRecognition or `'none'` if MediaRecorder isn't available.
 */
export function selectOpiPttEngine(params: {
  platform: Platform;
  sttSupported: boolean;
  sttFailed: boolean;
  canRecordAudio: boolean;
  preferDirectRecorder: boolean;
}): OpiPttEngine {
  const {platform, sttSupported, sttFailed, canRecordAudio, preferDirectRecorder} = params;
  const isMobile = platform === 'ios' || platform === 'android';
  if (canRecordAudio && (isMobile || !sttSupported || sttFailed || preferDirectRecorder)) {
    return 'recorder';
  }
  if (sttSupported && !sttFailed) {
    return 'stt';
  }
  if (canRecordAudio) {
    return 'recorder';
  }
  return 'none';
}

/**
 * Avoids holding a continuous background `getUserMedia` + `MediaRecorder` stream when it would
 * compete with Push-to-Talk or with mobile browser `SpeechRecognition` (iOS & Android single-focus audio HALs).
 */
export function shouldSkipBackgroundCallAudio(params: {
  platform: Platform;
  sttSupported: boolean;
  inputMode: LiveInputMode;
}): boolean {
  if (params.inputMode === 'push_to_talk') return true;
  return (params.platform === 'ios' || params.platform === 'android') && params.sttSupported;
}

/**
 * Clear, honest feedback when a Push-to-Talk burst produces no transcript, helping the learner
 * immediately tell whether the microphone picked up sound vs hardware silence.
 */
export function describeSilentVoiceCapture(params: {
  hadAudioSignal: boolean;
  durationMs: number;
  switchedToDirectMic?: boolean;
}): string {
  if (params.switchedToDirectMic) {
    return 'Browser dictation did not pick up your voice — switched to direct mic recording. Hold or tap to talk again.';
  }
  if (params.durationMs < MIN_SPEECH_BURST_MS) {
    return 'Hold the button slightly longer while speaking, or quick-tap to lock the mic open.';
  }
  if (!params.hadAudioSignal) {
    return 'No microphone sound was detected. Check that your mic is not muted or blocked in device settings.';
  }
  return 'Microphone heard sound, but no words were recognized. Speak a little closer and try again, or type below.';
}

/**
 * Computes the central call-orb waveform amplitude without faking voice energy when a live
 * microphone meter is active and silent.
 */
export function computeEffectiveMicWaveformLevel(params: {
  isExaminerSpeaking: boolean;
  isListeningOrCapturing: boolean;
  isThinking: boolean;
  micLevel: number;
  hasLiveMicMeter: boolean;
  waveTick: number;
}): number {
  if (params.isExaminerSpeaking) {
    return 0.58 + 0.25 * Math.abs(Math.sin(params.waveTick * 0.35));
  }
  if (params.isListeningOrCapturing) {
    if (params.hasLiveMicMeter) {
      return Math.min(1, Math.max(0.06, params.micLevel));
    }
    return 0.18 + 0.08 * Math.abs(Math.sin(params.waveTick * 0.22));
  }
  if (params.isThinking) {
    return 0.22;
  }
  return 0;
}
