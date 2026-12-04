import type {GenerateStructured, SynthesizeSpeech, TranscribeAudio, TranscribeSpeech} from '../gemini.ts';
import type {RoleplayTokenSealer} from '../roleplayToken.ts';

export interface RouteDeps {
  /** Structured-JSON model call; injected so routes can be tested without Gemini. */
  generate: GenerateStructured;
  /** Neural TTS model call; injected so routes can be tested without Gemini. */
  synthesizeSpeech?: SynthesizeSpeech;
  /** Authentic audio transcription call; injected so routes can be tested without Gemini. */
  transcribeAudio?: TranscribeAudio;
  /** Direct learner speech transcription call for OPI/Role-play voice capture. */
  transcribeSpeech?: TranscribeSpeech;
  /** Seals and opens role-play scenario tokens (REVIEW M-3). */
  roleplayTokens: RoleplayTokenSealer;
}
