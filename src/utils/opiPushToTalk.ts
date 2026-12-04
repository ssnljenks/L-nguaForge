import type {LiveInputMode, OpiCallMode, OpiPhase, PttPhase} from './opiPushToTalkTypes.ts';

export type {LiveInputMode, OpiCallMode, OpiPhase, PttPhase};

/**
 * Merges a previous draft (from an earlier Push-to-Talk burst or manual edit) with the active
 * speech-recognition transcripts. Prevents a second Push-to-Talk burst from overwriting earlier sentences.
 */
export function mergePttDraft(baseDraft: string, finalTranscript: string, interimTranscript: string): string {
  const base = baseDraft.trim();
  const spoken = `${finalTranscript.trim()} ${interimTranscript.trim()}`.trim();
  if (!base) return spoken;
  if (!spoken) return base;
  return `${base} ${spoken}`;
}

/**
 * In Push-to-Talk mode, OPI never opens speech recognition automatically after an examiner turn so
 * background noise cannot pollute live transcription.
 */
export function shouldAutoListenInOpi(params: {
  inputMode: LiveInputMode;
  callActive: boolean;
  isMuted: boolean;
  sttSupported: boolean;
}): boolean {
  if (params.inputMode === 'push_to_talk') return false;
  return params.callActive && !params.isMuted && params.sttSupported;
}

/**
 * Computes the primary status headline on OpiCallScreen across Hands-Free and Push-to-Talk modes.
 */
export function resolveOpiCallStatusLine(params: {
  isConnecting?: boolean;
  isThinking: boolean;
  isTranscribing?: boolean;
  isExaminerSpeaking: boolean;
  isMuted: boolean;
  isListening: boolean;
  isPttMode: boolean;
  pttPhase: PttPhase;
  mode: OpiCallMode;
  phase: OpiPhase;
  messageCount: number;
  speakerLabel: string;
}): string {
  if (params.isConnecting) {
    return 'Connecting live voice…';
  }
  if (params.isThinking) {
    return `${params.speakerLabel} thinking…`;
  }
  if (params.isTranscribing) {
    return 'Transcribing your answer…';
  }
  if (params.isExaminerSpeaking) {
    return `${params.speakerLabel} speaking…`;
  }
  if (params.isPttMode) {
    if (params.pttPhase === 'locked') {
      return 'Mic locked · Tap to send';
    }
    if (params.pttPhase === 'holding' || params.pttPhase === 'pressing') {
      return 'Listening · Release to send';
    }
    if (params.mode === 'practice' && params.phase === 'wind_down' && params.messageCount > 0) {
      return 'Mic off · Hold or tap to wrap up';
    }
    return 'Mic off · Hold or tap to talk';
  }
  if (params.isMuted) {
    return 'Microphone muted';
  }
  if (params.mode === 'practice' && params.phase === 'wind_down' && params.messageCount > 0) {
    return params.isListening ? 'Listening to you… · Wrapping up' : 'Wrapping up the call…';
  }
  if (params.isListening) {
    return 'Listening to you…';
  }
  return 'Your turn to answer';
}
