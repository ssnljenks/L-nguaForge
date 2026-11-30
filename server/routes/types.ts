import type {GenerateGroundedSearch, GenerateStructured} from '../gemini.ts';
import type {RoleplayTokenSealer} from '../roleplayToken.ts';

export interface RouteDeps {
  /** Structured-JSON model call; injected so routes can be tested without Gemini. */
  generate: GenerateStructured;
  /** Google Search grounded model call; injected so routes can be tested without Gemini. */
  searchGrounded?: GenerateGroundedSearch;
  /** Seals and opens role-play scenario tokens (REVIEW M-3). */
  roleplayTokens: RoleplayTokenSealer;
}
