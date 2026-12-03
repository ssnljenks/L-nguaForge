import type {LiveInputMode, LiveMicSensitivity} from '../types.ts';

export interface LiveInputModeOption {
  id: LiveInputMode;
  label: string;
  shortLabel: string;
  hint: string;
}

export const LIVE_INPUT_MODE_OPTIONS: readonly LiveInputModeOption[] = [
  {
    id: 'hands_free',
    label: 'Hands-Free',
    shortLabel: 'Hands-Free',
    hint: 'Natural back-and-forth with automatic voice detection.',
  },
  {
    id: 'push_to_talk',
    label: 'Push-to-Talk',
    shortLabel: 'Push-to-Talk',
    hint: 'Mic stays off until you hold to talk or tap to lock — TV and background noise won’t interrupt.',
  },
];

export interface LiveMicSensitivityOption {
  id: LiveMicSensitivity;
  label: string;
  shortLabel: string;
  hint: string;
}

export const LIVE_MIC_SENSITIVITY_OPTIONS: readonly LiveMicSensitivityOption[] = [
  {
    id: 'quiet',
    label: 'Quiet room',
    shortLabel: 'Quiet',
    hint: 'Picks up softer speech in a quiet space.',
  },
  {
    id: 'balanced',
    label: 'Balanced',
    shortLabel: 'Balanced',
    hint: 'Default — filters light ambient noise and brief sounds.',
  },
  {
    id: 'noisy',
    label: 'Noisy / Outdoors',
    shortLabel: 'Outdoors',
    hint: 'Blocks birds, wind & background noise; waits for partner to finish.',
  },
];

export interface MicGateProfile {
  /** RMS level (0..1) required to open the mic gate when the tutor is not speaking. */
  openRms: number;
  /** Consecutive frames (~100 ms each) above openRms required before opening (filters brief chirps/clicks). */
  openFrames: number;
  /** RMS level (0..1) to keep an already-open gate active while speaking. */
  holdRms: number;
  /** Trailing frames (~100 ms each) kept open after voice drops so word endings are not clipped. */
  hangoverFrames: number;
  /** RMS level (0..1) required to interrupt while the tutor is speaking (Infinity disables barge-in). */
  bargeInRms: number;
  /** Consecutive frames above bargeInRms required to interrupt while the tutor is speaking. */
  bargeInFrames: number;
  /** Browser getUserMedia autoGainControl flag (disabled outdoors so phone doesn't amplify distant birds). */
  autoGainControl: boolean;
}

export interface ServerVadConfig {
  startSensitivity: 'low' | 'high';
  endSensitivity: 'low' | 'high';
  prefixPaddingMs: number;
  silenceDurationMs: number;
  allowInterruption: boolean;
}

export const MIC_GATE_PROFILES: Readonly<Record<LiveMicSensitivity, MicGateProfile>> = {
  quiet: {
    openRms: 0.01,
    openFrames: 1,
    holdRms: 0.007,
    hangoverFrames: 5,
    bargeInRms: 0.032,
    bargeInFrames: 2,
    autoGainControl: true,
  },
  balanced: {
    openRms: 0.022,
    openFrames: 2,
    holdRms: 0.014,
    hangoverFrames: 6,
    bargeInRms: 0.06,
    bargeInFrames: 3,
    autoGainControl: true,
  },
  noisy: {
    openRms: 0.048,
    openFrames: 2,
    holdRms: 0.028,
    hangoverFrames: 7,
    bargeInRms: Number.POSITIVE_INFINITY,
    bargeInFrames: Number.POSITIVE_INFINITY,
    autoGainControl: false,
  },
};

export const SERVER_VAD_PROFILES: Readonly<Record<LiveMicSensitivity, ServerVadConfig>> = {
  quiet: {
    startSensitivity: 'low',
    endSensitivity: 'low',
    prefixPaddingMs: 200,
    silenceDurationMs: 700,
    allowInterruption: true,
  },
  balanced: {
    startSensitivity: 'low',
    endSensitivity: 'low',
    prefixPaddingMs: 300,
    silenceDurationMs: 850,
    allowInterruption: true,
  },
  noisy: {
    startSensitivity: 'low',
    endSensitivity: 'low',
    prefixPaddingMs: 400,
    silenceDurationMs: 1000,
    allowInterruption: false,
  },
};

export function normalizeLiveInputMode(value: unknown): LiveInputMode {
  return value === 'push_to_talk' ? 'push_to_talk' : 'hands_free';
}

export function getLiveInputModeOption(mode: LiveInputMode): LiveInputModeOption {
  return LIVE_INPUT_MODE_OPTIONS.find((opt) => opt.id === mode) ?? LIVE_INPUT_MODE_OPTIONS[0];
}

export function normalizeLiveMicSensitivity(value: unknown): LiveMicSensitivity {
  if (value === 'quiet' || value === 'balanced' || value === 'noisy') return value;
  return 'balanced';
}

export function getLiveMicSensitivityOption(sensitivity: LiveMicSensitivity): LiveMicSensitivityOption {
  return LIVE_MIC_SENSITIVITY_OPTIONS.find((opt) => opt.id === sensitivity) ?? LIVE_MIC_SENSITIVITY_OPTIONS[1];
}

export function getServerVadConfig(sensitivity: LiveMicSensitivity): ServerVadConfig {
  return SERVER_VAD_PROFILES[sensitivity] ?? SERVER_VAD_PROFILES.balanced;
}

export interface MicGateResult {
  output: Int16Array;
  passed: boolean;
}

/**
 * Pure per-frame noise gate for 16 kHz PCM16 mic chunks (~100 ms each).
 *
 * When gated closed, emits a zeroed Int16Array of the exact same length rather than dropping frames so
 * Gemini Live's server-side silence detection still detects end-of-speech cleanly without hearing birds,
 * wind, or distant room noise.
 */
export class LiveMicGate {
  private sensitivity: LiveMicSensitivity;
  private isOpen = false;
  private onsetCount = 0;
  private bargeInCount = 0;
  private hangoverRemaining = 0;

  constructor(sensitivity: LiveMicSensitivity = 'balanced') {
    this.sensitivity = sensitivity;
  }

  getSensitivity(): LiveMicSensitivity {
    return this.sensitivity;
  }

  setSensitivity(next: LiveMicSensitivity): void {
    this.sensitivity = next;
    this.reset();
  }

  reset(): void {
    this.isOpen = false;
    this.onsetCount = 0;
    this.bargeInCount = 0;
    this.hangoverRemaining = 0;
  }

  processFrame(pcm: Int16Array, rms: number, aiSpeaking: boolean): MicGateResult {
    const profile = MIC_GATE_PROFILES[this.sensitivity];
    const safeRms = Number.isFinite(rms) && rms > 0 ? rms : 0;

    if (aiSpeaking) {
      // Never allow background noise or speaker bleed to interrupt in noisy/outdoors mode.
      if (!Number.isFinite(profile.bargeInRms)) {
        this.reset();
        return {output: new Int16Array(pcm.length), passed: false};
      }

      if (this.isOpen) {
        if (safeRms >= profile.holdRms) {
          this.hangoverRemaining = profile.hangoverFrames;
          return {output: pcm, passed: true};
        }
        if (this.hangoverRemaining > 0) {
          this.hangoverRemaining -= 1;
          return {output: pcm, passed: true};
        }
        this.isOpen = false;
        this.bargeInCount = 0;
        return {output: new Int16Array(pcm.length), passed: false};
      }

      if (safeRms >= profile.bargeInRms) {
        this.bargeInCount += 1;
        if (this.bargeInCount >= profile.bargeInFrames) {
          this.isOpen = true;
          this.hangoverRemaining = profile.hangoverFrames;
          this.onsetCount = 0;
          return {output: pcm, passed: true};
        }
      } else {
        this.bargeInCount = 0;
      }

      return {output: new Int16Array(pcm.length), passed: false};
    }

    // Tutor is silent (listening state).
    this.bargeInCount = 0;

    if (this.isOpen) {
      if (safeRms >= profile.holdRms) {
        this.hangoverRemaining = profile.hangoverFrames;
        return {output: pcm, passed: true};
      }
      if (this.hangoverRemaining > 0) {
        this.hangoverRemaining -= 1;
        return {output: pcm, passed: true};
      }
      this.isOpen = false;
      this.onsetCount = 0;
      return {output: new Int16Array(pcm.length), passed: false};
    }

    if (safeRms >= profile.openRms) {
      this.onsetCount += 1;
      if (this.onsetCount >= profile.openFrames) {
        this.isOpen = true;
        this.hangoverRemaining = profile.hangoverFrames;
        return {output: pcm, passed: true};
      }
    } else {
      this.onsetCount = 0;
    }

    return {output: new Int16Array(pcm.length), passed: false};
  }
}
