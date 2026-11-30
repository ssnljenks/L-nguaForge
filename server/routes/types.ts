import type {GenerateGroundedSearch, GenerateStructured, SynthesizeSpeech} from '../gemini.ts';
import type {RoleplayTokenSealer} from '../roleplayToken.ts';

export interface RouteDeps {
  /** Structured-JSON model call; injected so routes can be tested without Gemini. */
  generate: GenerateStructured;
  /** Google Search grounded model call; injected so routes can be tested without Gemini. */
  searchGrounded?: GenerateGroundedSearch;
  /** Neural TTS model call; injected so routes can be tested without Gemini. */
  synthesizeSpeech?: SynthesizeSpeech;
  /** Per-feature daily caps (from ServerConfig). Missing = unlimited, for tests that don't exercise them. */
  limits?: {groundedSearchDailyPerIp: number; groundedSearchDailyCap: number};
  /** Seals and opens role-play scenario tokens (REVIEW M-3). */
  roleplayTokens: RoleplayTokenSealer;
}
