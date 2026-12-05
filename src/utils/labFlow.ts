export type PrepWorkflowStep = 'ready' | 'thinking' | 'recording' | 'transcribing' | 'ready_to_check' | 'reviewed';

export type InterpWorkflowStep =
  | 'ready_to_listen'
  | 'listening'
  | 'ready_to_speak'
  | 'recording'
  | 'transcribing'
  | 'ready_for_next_chunk'
  | 'ready_to_check'
  | 'reviewed';

export function resolvePrepStepState(params: {
  isThinking?: boolean;
  isRecording: boolean;
  isTranscribing: boolean;
  hasTranscript: boolean;
  hasEvaluation: boolean;
}): PrepWorkflowStep {
  if (params.isRecording) return 'recording';
  if (params.isTranscribing) return 'transcribing';
  if (params.isThinking) return 'thinking';
  if (params.hasEvaluation) return 'reviewed';
  if (params.hasTranscript) return 'ready_to_check';
  return 'ready';
}

export function resolveInterpStepState(params: {
  isPlayingAudio: boolean;
  hasListened: boolean;
  isRecording: boolean;
  isTranscribing: boolean;
  hasRendition: boolean;
  hasEvaluation: boolean;
  hasNextChunk?: boolean;
}): InterpWorkflowStep {
  if (params.isRecording) return 'recording';
  if (params.isTranscribing) return 'transcribing';
  if (params.isPlayingAudio) return 'listening';
  if (params.hasEvaluation) return 'reviewed';
  if (params.hasRendition) return params.hasNextChunk ? 'ready_for_next_chunk' : 'ready_to_check';
  if (params.hasListened) return 'ready_to_speak';
  return 'ready_to_listen';
}

export function getPrepStepNumber(step: PrepWorkflowStep): 1 | 2 | 3 {
  if (step === 'recording' || step === 'transcribing') return 2;
  if (step === 'ready_to_check' || step === 'reviewed') return 3;
  return 1;
}

export function getInterpStepNumber(step: InterpWorkflowStep): 1 | 2 | 3 {
  if (
    step === 'ready_to_speak' ||
    step === 'recording' ||
    step === 'transcribing' ||
    step === 'ready_for_next_chunk'
  ) {
    return 2;
  }
  if (step === 'ready_to_check' || step === 'reviewed') return 3;
  return 1;
}
