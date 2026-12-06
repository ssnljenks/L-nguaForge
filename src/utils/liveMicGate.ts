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
    hint: 'Best for a quiet room — partner finishes speaking before listening.',
  },
  {
    id: 'push_to_talk',
    label: 'Push-to-Talk',
    shortLabel: 'Push-to-Talk',
    hint: 'Best for cars or noisy rooms — hold to speak or tap to lock.',
  },
];

export interface MicGateProfile {
  /** RMS level (0..1) required to open the mic gate when the partner is silent. */
  openRms: number;
  /** Consecutive frames (~100 ms each) above openRms required before opening (filters brief clicks/taps). */
  openFrames: number;
  /** RMS level (0..1) to keep an already-open gate active while speaking. */
  holdRms: number;
  /** Trailing frames (~100 ms each) kept open after voice drops so word endings are not clipped. */
  hangoverFrames: number;
  /** Post-AI-playback frames (~100 ms each) kept digitally muted to absorb room reverb / speaker decay. */
  echoCooldownFrames: number;
  /** Browser getUserMedia autoGainControl flag (off so silent gaps do not amplify speaker echo or room noise). */
  autoGainControl: boolean;
  /** Sustained ambient RMS floor (0..1) that indicates a noisy environment when no speech is transcribed. */
  ambientNoiseFloorRms: number;
  /** RMS ceiling below which the room is clearly quiet, resetting the sustained-noise counter. */
  quietFloorRms: number;
  /** Consecutive ~100 ms frames of unbroken ambient noise before suggesting Push-to-Talk. */
  ambientNoiseFrames: number;
  /** Number of un-transcribed gate opens within the rolling window before suggesting Push-to-Talk. */
  falseTriggerThreshold: number;
  /** Rolling frame window (~100 ms per frame) for counting repeated un-transcribed noise triggers. */
  falseTriggerWindowFrames: number;
}

export interface ServerVadConfig {
  startSensitivity: 'low' | 'high';
  endSensitivity: 'low' | 'high';
  prefixPaddingMs: number;
  silenceDurationMs: number;
  allowInterruption: boolean;
}

/**
 * Single calibrated Hands-Free profile used across Talk, OPI, and Role-play.
 *
 * Acoustic barge-in is disabled: while the partner is speaking (plus a brief room-echo tail),
 * the gate emits pure digital silence so speaker playback can never trigger a self-interruption loop.
 * Deliberate user interruptions happen cleanly via the explicit Tap-to-Interrupt action.
 */
export const HANDS_FREE_MIC_PROFILE: Readonly<MicGateProfile> = {
  openRms: 0.028,
  openFrames: 2,
  holdRms: 0.016,
  hangoverFrames: 7,
  echoCooldownFrames: 3,
  autoGainControl: false,
  ambientNoiseFloorRms: 0.018,
  quietFloorRms: 0.012,
  ambientNoiseFrames: 38,
  falseTriggerThreshold: 3,
  falseTriggerWindowFrames: 120,
};

/**
 * Unified server VAD configuration for Hands-Free live calls.
 *
 * `allowInterruption` stays true so an explicit Tap-to-Interrupt followed by user speech
 * interrupts the upstream turn cleanly, while the client's digital-zero echo shield prevents
 * speaker bleed from ever triggering accidental barge-in.
 */
export const HANDS_FREE_SERVER_VAD: Readonly<ServerVadConfig> = {
  startSensitivity: 'low',
  endSensitivity: 'low',
  prefixPaddingMs: 300,
  silenceDurationMs: 900,
  allowInterruption: true,
};

export function normalizeLiveInputMode(value: unknown): LiveInputMode {
  return value === 'push_to_talk' ? 'push_to_talk' : 'hands_free';
}

export function getLiveInputModeOption(mode: LiveInputMode): LiveInputModeOption {
  return LIVE_INPUT_MODE_OPTIONS.find((opt) => opt.id === mode) ?? LIVE_INPUT_MODE_OPTIONS[0];
}

/**
 * Backwards-compatible normalizer kept so older localStorage entries and exported JSON backups
 * containing `liveMicSensitivity` continue to parse cleanly. Runtime audio always uses the single
 * unified Hands-Free profile.
 */
export function normalizeLiveMicSensitivity(value: unknown): LiveMicSensitivity {
  if (value === 'quiet' || value === 'balanced' || value === 'noisy') return value;
  return 'balanced';
}

export function getServerVadConfig(_legacySensitivity?: LiveMicSensitivity): ServerVadConfig {
  return HANDS_FREE_SERVER_VAD;
}

export interface MicGateResult {
  output: Int16Array;
  passed: boolean;
  noisyRoom: boolean;
}

/**
 * Per-frame echo shield, speech gate, and passive ambient-noise detector for 16 kHz PCM16 chunks (~100 ms each).
 *
 * - While `aiSpeaking` is true, always emits equal-length digital silence so speaker output can never
 *   cause the AI to interrupt itself.
 * - Immediately after `aiSpeaking` ends, holds digital silence for `echoCooldownFrames` (~300 ms) to
 *   absorb speaker decay and room reverb.
 * - Calling `releaseForInterrupt()` clears the echo cooldown immediately when the user explicitly
 *   taps Interrupt, letting their voice open the gate right away.
 * - Tracks unbroken elevated room noise and repeated un-transcribed triggers during AI silence so
 *   the UI can offer a one-tap Push-to-Talk banner in genuinely noisy rooms without false positives
 *   during normal spoken turns.
 */
export class LiveMicGate {
  private readonly profile: Readonly<MicGateProfile>;
  private isOpen = false;
  private onsetCount = 0;
  private hangoverRemaining = 0;
  private wasAiSpeaking = false;
  private echoCooldownRemaining = 0;
  private frameCounter = 0;
  private ambientNoiseStreak = 0;
  private openHeardTranscript = false;
  private recentFalseTriggerFrames: number[] = [];
  private noisyRoomFlag = false;

  constructor(profile: Readonly<MicGateProfile> = HANDS_FREE_MIC_PROFILE) {
    this.profile = profile;
  }

  isNoisyRoom(): boolean {
    return this.noisyRoomFlag;
  }

  reset(): void {
    this.isOpen = false;
    this.onsetCount = 0;
    this.hangoverRemaining = 0;
    this.wasAiSpeaking = false;
    this.echoCooldownRemaining = 0;
    this.frameCounter = 0;
    this.ambientNoiseStreak = 0;
    this.openHeardTranscript = false;
    this.recentFalseTriggerFrames = [];
    this.noisyRoomFlag = false;
  }

  /**
   * Called when the user explicitly taps "Interrupt" while the partner is speaking.
   * Drops the echo shield and cooldown immediately so the user's voice streams right away.
   */
  releaseForInterrupt(): void {
    this.isOpen = false;
    this.onsetCount = 0;
    this.hangoverRemaining = 0;
    this.wasAiSpeaking = false;
    this.echoCooldownRemaining = 0;
    this.ambientNoiseStreak = 0;
  }

  /**
   * Called whenever Gemini Live emits real user input transcription, confirming that recent
   * microphone activity was actual human speech rather than steady ambient background noise.
   */
  noteUserTranscript(): void {
    this.ambientNoiseStreak = 0;
    this.openHeardTranscript = true;
    this.recentFalseTriggerFrames = [];
  }

  private recordNoiseObservation(safeRms: number): void {
    if (this.noisyRoomFlag) return;

    if (safeRms >= this.profile.ambientNoiseFloorRms) {
      this.ambientNoiseStreak += 1;
      if (this.ambientNoiseStreak >= this.profile.ambientNoiseFrames) {
        this.noisyRoomFlag = true;
      }
    } else if (safeRms <= this.profile.quietFloorRms) {
      this.ambientNoiseStreak = 0;
    }
  }

  private recordClosedGate(): void {
    if (!this.openHeardTranscript) {
      const cutoff = this.frameCounter - this.profile.falseTriggerWindowFrames;
      this.recentFalseTriggerFrames = this.recentFalseTriggerFrames.filter((f) => f >= cutoff);
      this.recentFalseTriggerFrames.push(this.frameCounter);
      if (this.recentFalseTriggerFrames.length >= this.profile.falseTriggerThreshold) {
        this.noisyRoomFlag = true;
      }
    }
    this.openHeardTranscript = false;
  }

  processFrame(pcm: Int16Array, rms: number, aiSpeaking: boolean): MicGateResult {
    const safeRms = Number.isFinite(rms) && rms > 0 ? rms : 0;

    if (aiSpeaking) {
      // Strict half-duplex echo shield: never send speaker bleed while the partner is speaking.
      this.isOpen = false;
      this.onsetCount = 0;
      this.hangoverRemaining = 0;
      this.openHeardTranscript = false;
      this.ambientNoiseStreak = 0;
      this.wasAiSpeaking = true;
      return {output: new Int16Array(pcm.length), passed: false, noisyRoom: this.noisyRoomFlag};
    }

    // Transition from partner speaking -> silent: hold digital silence for room-reverb tail.
    if (this.wasAiSpeaking) {
      this.wasAiSpeaking = false;
      this.echoCooldownRemaining = this.profile.echoCooldownFrames;
    }

    if (this.echoCooldownRemaining > 0) {
      this.echoCooldownRemaining -= 1;
      return {output: new Int16Array(pcm.length), passed: false, noisyRoom: this.noisyRoomFlag};
    }

    this.frameCounter += 1;
    this.recordNoiseObservation(safeRms);

    if (this.isOpen) {
      if (safeRms >= this.profile.holdRms) {
        this.hangoverRemaining = this.profile.hangoverFrames;
        return {output: pcm, passed: true, noisyRoom: this.noisyRoomFlag};
      }
      if (this.hangoverRemaining > 0) {
        this.hangoverRemaining -= 1;
        return {output: pcm, passed: true, noisyRoom: this.noisyRoomFlag};
      }
      this.isOpen = false;
      this.onsetCount = 0;
      this.recordClosedGate();
      return {output: new Int16Array(pcm.length), passed: false, noisyRoom: this.noisyRoomFlag};
    }

    if (safeRms >= this.profile.openRms) {
      this.onsetCount += 1;
      if (this.onsetCount >= this.profile.openFrames) {
        this.isOpen = true;
        this.openHeardTranscript = false;
        this.hangoverRemaining = this.profile.hangoverFrames;
        return {output: pcm, passed: true, noisyRoom: this.noisyRoomFlag};
      }
    } else {
      this.onsetCount = 0;
    }

    return {output: new Int16Array(pcm.length), passed: false, noisyRoom: this.noisyRoomFlag};
  }
}
