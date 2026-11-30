import {GoogleGenAI, type Schema, ThinkingLevel} from '@google/genai';
import {
  classifyGeminiError,
  ClientAbortedError,
  isTransientGeminiError,
  mapPublicError,
  UserFacingError,
} from './errors.ts';
import {describeError, log} from './logger.ts';
import {geminiBudget} from './quota.ts';

export {ThinkingLevel};

const MISSING_KEY_MESSAGE = 'GEMINI_API_KEY is not configured on the server. Configure it in Settings > Secrets.';

function readApiKey(): string {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new UserFacingError(503, MISSING_KEY_MESSAGE);
  return apiKey;
}

let cachedClient: {key: string; client: GoogleGenAI} | null = null;

export function getAiClient(): GoogleGenAI {
  const apiKey = readApiKey();
  if (cachedClient?.key !== apiKey) {
    cachedClient = {
      key: apiKey,
      client: new GoogleGenAI({apiKey, httpOptions: {headers: {'User-Agent': 'aistudio-build'}}}),
    };
  }
  return cachedClient.client;
}

export function getLiveAiClient(): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: readApiKey(),
    apiVersion: 'v1beta',
    httpOptions: {headers: {'User-Agent': 'aistudio-build'}},
  });
}

let cachedTtsClient: {key: string; client: GoogleGenAI} | null = null;

/** Gemini 3.8 TTS requires v1beta for speechConfig and speechMetadata fields. */
export function getTtsAiClient(): GoogleGenAI {
  const apiKey = readApiKey();
  if (cachedTtsClient?.key !== apiKey) {
    cachedTtsClient = {
      key: apiKey,
      client: new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: {headers: {'User-Agent': 'aistudio-build'}},
      }),
    };
  }
  return cachedTtsClient.client;
}

// ---------------------------------------------------------------------------
// Retry with timeout budget
// ---------------------------------------------------------------------------

export interface RetryBudget {
  /** Hard cap for a single attempt. */
  attemptTimeoutMs: number;
  /** Total wall-clock budget across all attempts and backoff delays. */
  totalBudgetMs: number;
  maxAttempts: number;
}

/**
 * Budgets are sized to finish before the browser gives up
 * (15 s for lookups and 45 s for everything else; see src/services/api.ts).
 */
export const BUDGETS = {
  fast: {attemptTimeoutMs: 8_000, totalBudgetMs: 13_000, maxAttempts: 3},
  background: {attemptTimeoutMs: 12_000, totalBudgetMs: 20_000, maxAttempts: 2},
  standard: {attemptTimeoutMs: 30_000, totalBudgetMs: 42_000, maxAttempts: 3},
} as const satisfies Record<string, RetryBudget>;

export const TIMEOUT_MESSAGE = 'The AI took too long to respond. Please try again.';

/** Minimum time worth starting another attempt with. */
const MIN_ATTEMPT_MS = 2_000;

export interface RetryDeps {
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  now: () => number;
  random: () => number;
}

const defaultRetryDeps: RetryDeps = {
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new ClientAbortedError());
        },
        {once: true}
      );
    }),
  now: Date.now,
  random: Math.random,
};

/** Exponential backoff with jitter: ~600 ms, ~1.2 s, ~2.4 s ... */
export function backoffDelayMs(attempt: number, random: () => number = Math.random): number {
  const base = 600 * 2 ** attempt;
  return Math.round(base + base * 0.5 * random());
}

/**
 * Runs `fn` with a per-attempt timeout, retrying transient failures (429/5xx/timeouts)
 * with exponential backoff while staying inside the total budget.
 * `signal` cancels everything (e.g. the HTTP client disconnected).
 */
export async function withRetry<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  budget: RetryBudget,
  signal?: AbortSignal,
  deps: RetryDeps = defaultRetryDeps
): Promise<T> {
  const startedAt = deps.now();
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new ClientAbortedError();
    const remaining = budget.totalBudgetMs - (deps.now() - startedAt);
    const timeoutSignal = AbortSignal.timeout(Math.max(1, Math.min(budget.attemptTimeoutMs, remaining)));
    const attemptSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    try {
      return await fn(attemptSignal);
    } catch (err) {
      if (signal?.aborted) throw new ClientAbortedError();
      const timedOut = timeoutSignal.aborted;
      const retryable = timedOut || isTransientGeminiError(err);
      const delay = backoffDelayMs(attempt, deps.random);
      const elapsed = deps.now() - startedAt;
      const canRetry =
        retryable && attempt + 1 < budget.maxAttempts && elapsed + delay + MIN_ATTEMPT_MS <= budget.totalBudgetMs;
      if (!canRetry) {
        if (timedOut) throw new UserFacingError(504, TIMEOUT_MESSAGE, {cause: err});
        throw err;
      }
      await deps.sleep(delay, signal);
    }
  }
}

// ---------------------------------------------------------------------------
// Structured JSON prompts
// ---------------------------------------------------------------------------

export function parseModelJson(raw: string | undefined, emptyMessage: string): Record<string, unknown> {
  const cleaned = (raw ?? '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/```$/i, '')
    .trim();
  if (!cleaned) throw new UserFacingError(502, emptyMessage);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    throw new UserFacingError(502, 'The AI returned an unreadable response. Please try again.', {cause: err});
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new UserFacingError(502, 'The AI returned an unexpected response. Please try again.');
  }
  return parsed as Record<string, unknown>;
}

export interface StructuredPromptRequest {
  model: string;
  contents: string;
  systemInstruction?: string;
  thinkingLevel: ThinkingLevel;
  responseSchema: Schema;
  /** Message shown if the model returns nothing. */
  emptyMessage: string;
  budget: RetryBudget;
  signal?: AbortSignal;
  /** Non-interactive background enrichment that has a local fallback: log failures at INFO instead of WARNING/ERROR. */
  bestEffort?: boolean;
}

/** Sends a prompt that must return JSON matching `responseSchema`; returns the parsed object. */
export type GenerateStructured = (request: StructuredPromptRequest) => Promise<Record<string, unknown>>;

/** Token counts the SDK reports for a call; numbers only, so they are safe to log. */
function usageFields(response: unknown): Record<string, number | undefined> {
  const usage = (response as {usageMetadata?: Record<string, unknown>} | undefined)?.usageMetadata;
  const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
  return {
    promptTokens: num(usage?.promptTokenCount),
    outputTokens: num(usage?.candidatesTokenCount),
    thoughtTokens: num(usage?.thoughtsTokenCount),
    totalTokens: num(usage?.totalTokenCount),
  };
}

export function createGeminiGenerator(getClient: () => GoogleGenAI = getAiClient): GenerateStructured {
  return async (request) => {
    const ai = getClient();
    geminiBudget.assertAvailable();
    const startedAt = Date.now();
    let attempts = 0;
    let response;
    try {
      response = await withRetry(
        async (abortSignal) => {
          attempts += 1;
          geminiBudget.record();
          try {
            return await ai.models.generateContent({
              model: request.model,
              contents: request.contents,
              config: {
                systemInstruction: request.systemInstruction,
                thinkingConfig: {thinkingLevel: request.thinkingLevel},
                responseMimeType: 'application/json',
                responseSchema: request.responseSchema,
                abortSignal,
              },
            });
          } catch (err) {
            if (!request.signal?.aborted) {
              const logAttempt = request.bestEffort ? log.info : log.warn;
              logAttempt('gemini_attempt_failed', {
                model: request.model,
                attempt: attempts,
                kind: abortSignal.aborted ? 'timeout' : classifyGeminiError(err),
                ...describeError(err),
              });
            }
            throw err;
          }
        },
        request.budget,
        request.signal
      );
    } catch (err) {
      if (!(err instanceof ClientAbortedError)) {
        const logFailure = request.bestEffort ? log.info : log.error;
        logFailure('gemini_failure', {
          model: request.model,
          attempts,
          ms: Date.now() - startedAt,
          kind: err instanceof UserFacingError && err.status === 504 ? 'timeout' : classifyGeminiError(err),
          publicStatus: mapPublicError(err).status,
          ...describeError(err),
        });
      }
      throw err;
    }
    log.info('gemini_call', {
      model: request.model,
      attempts,
      ms: Date.now() - startedAt,
      ...usageFields(response),
    });
    return parseModelJson(response.text, request.emptyMessage);
  };
}

// ---------------------------------------------------------------------------
// Google Search grounded prompts
// ---------------------------------------------------------------------------

export interface GroundedSearchChunk {
  title: string;
  uri: string;
}

export interface GroundedSearchRequest {
  model: string;
  contents: string;
  systemInstruction?: string;
  thinkingLevel?: ThinkingLevel;
  /** Message shown if the model returns nothing. */
  emptyMessage: string;
  budget: RetryBudget;
  signal?: AbortSignal;
}

export interface GroundedSearchResult {
  text: string;
  groundingChunks: GroundedSearchChunk[];
  webSearchQueries: string[];
  /**
   * groundingMetadata.searchEntryPoint.renderedContent: Google's Search Suggestions (HTML + CSS). Google's terms
   * require showing it, unmodified, with the grounded results. Empty when the model returned none.
   */
  searchEntryPointHtml?: string;
}

/** Search Suggestions HTML is a few kB; anything far bigger is not passed on. */
export const MAX_SEARCH_ENTRY_POINT_CHARS = 64 * 1024;

/** Sends a prompt grounded with Google Search (`tools: [{ googleSearch: {} }]`). */
export type GenerateGroundedSearch = (request: GroundedSearchRequest) => Promise<GroundedSearchResult>;

function sanitizeHttpUri(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.href;
  } catch {
    return '';
  }
}

export function extractGroundingMetadata(response: unknown): {
  groundingChunks: GroundedSearchChunk[];
  webSearchQueries: string[];
  searchEntryPointHtml: string;
} {
  const candidates = (response as {candidates?: Array<{groundingMetadata?: Record<string, unknown>}>} | undefined)
    ?.candidates;
  const meta = candidates?.[0]?.groundingMetadata;
  const rawChunks = Array.isArray(meta?.groundingChunks) ? meta.groundingChunks : [];
  const seen = new Set<string>();
  const groundingChunks: GroundedSearchChunk[] = [];

  for (const chunk of rawChunks) {
    const web = (chunk as {web?: {uri?: unknown; title?: unknown}} | undefined)?.web;
    const uri = sanitizeHttpUri(web?.uri);
    if (!uri || seen.has(uri)) continue;
    seen.add(uri);
    const title =
      typeof web?.title === 'string' && web.title.trim() ? web.title.trim().slice(0, 140) : new URL(uri).hostname;
    groundingChunks.push({title, uri});
  }

  const rawQueries = Array.isArray(meta?.webSearchQueries) ? meta.webSearchQueries : [];
  const webSearchQueries = rawQueries
    .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
    .slice(0, 10)
    .map((q) => q.trim().slice(0, 160));

  const rendered = (meta?.searchEntryPoint as {renderedContent?: unknown} | undefined)?.renderedContent;
  const searchEntryPointHtml =
    typeof rendered === 'string' && rendered.length <= MAX_SEARCH_ENTRY_POINT_CHARS ? rendered : '';

  return {groundingChunks: groundingChunks.slice(0, 20), webSearchQueries, searchEntryPointHtml};
}

export function createGeminiSearchGenerator(getClient: () => GoogleGenAI = getAiClient): GenerateGroundedSearch {
  return async (request) => {
    const ai = getClient();
    geminiBudget.assertAvailable();
    const startedAt = Date.now();
    let attempts = 0;
    let response;
    try {
      response = await withRetry(
        async (abortSignal) => {
          attempts += 1;
          geminiBudget.record();
          try {
            return await ai.models.generateContent({
              model: request.model,
              contents: request.contents,
              config: {
                systemInstruction: request.systemInstruction,
                ...(request.thinkingLevel ? {thinkingConfig: {thinkingLevel: request.thinkingLevel}} : {}),
                tools: [{googleSearch: {}}],
                abortSignal,
              },
            });
          } catch (err) {
            if (!request.signal?.aborted) {
              log.warn('gemini_search_attempt_failed', {
                model: request.model,
                attempt: attempts,
                kind: abortSignal.aborted ? 'timeout' : classifyGeminiError(err),
                ...describeError(err),
              });
            }
            throw err;
          }
        },
        request.budget,
        request.signal
      );
    } catch (err) {
      if (!(err instanceof ClientAbortedError)) {
        log.error('gemini_search_failure', {
          model: request.model,
          attempts,
          ms: Date.now() - startedAt,
          kind: err instanceof UserFacingError && err.status === 504 ? 'timeout' : classifyGeminiError(err),
          publicStatus: mapPublicError(err).status,
          ...describeError(err),
        });
      }
      throw err;
    }

    const text = (response.text ?? '').trim();
    if (!text) {
      throw new UserFacingError(502, request.emptyMessage);
    }
    const {groundingChunks, webSearchQueries, searchEntryPointHtml} = extractGroundingMetadata(response);
    log.info('gemini_search_call', {
      model: request.model,
      attempts,
      ms: Date.now() - startedAt,
      groundingChunks: groundingChunks.length,
      searchQueries: webSearchQueries.length,
      hasSearchEntryPoint: searchEntryPointHtml.length > 0,
      ...usageFields(response),
    });
    return {text, groundingChunks, webSearchQueries, searchEntryPointHtml};
  };
}

// ---------------------------------------------------------------------------
// Neural Text-to-Speech (gemini-3.8-flash-lite-tts -> WAV)
// ---------------------------------------------------------------------------

export interface SynthesizeSpeechRequest {
  model: string;
  text: string;
  voiceName: string;
  style?: string;
  budget: RetryBudget;
  signal?: AbortSignal;
}

export interface SynthesizeSpeechResult {
  audio: Buffer;
  mimeType: string;
}

/** Synthesizes spoken audio (complete WAV file from unary Gemini 3.8 TTS). */
export type SynthesizeSpeech = (request: SynthesizeSpeechRequest) => Promise<SynthesizeSpeechResult>;

export function createGeminiSpeechSynthesizer(getClient: () => GoogleGenAI = getTtsAiClient): SynthesizeSpeech {
  return async (request) => {
    const ai = getClient();
    geminiBudget.assertAvailable();
    const startedAt = Date.now();
    let attempts = 0;
    let response;
    try {
      response = await withRetry(
        async (abortSignal) => {
          attempts += 1;
          geminiBudget.record();
          try {
            const textPart = request.style
              ? {text: request.text, speechMetadata: {style: request.style}}
              : {text: request.text};
            return await ai.models.generateContent({
              model: request.model,
              contents: [{role: 'user', parts: [textPart]}],
              config: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: {voiceName: request.voiceName},
                  },
                },
                abortSignal,
              },
            });
          } catch (err) {
            if (!request.signal?.aborted) {
              log.warn('gemini_tts_attempt_failed', {
                model: request.model,
                voiceName: request.voiceName,
                attempt: attempts,
                kind: abortSignal.aborted ? 'timeout' : classifyGeminiError(err),
                ...describeError(err),
              });
            }
            throw err;
          }
        },
        request.budget,
        request.signal
      );
    } catch (err) {
      if (!(err instanceof ClientAbortedError)) {
        log.error('gemini_tts_failure', {
          model: request.model,
          voiceName: request.voiceName,
          attempts,
          ms: Date.now() - startedAt,
          kind: err instanceof UserFacingError && err.status === 504 ? 'timeout' : classifyGeminiError(err),
          publicStatus: mapPublicError(err).status,
          ...describeError(err),
        });
      }
      throw err;
    }

    const inline = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    const base64Audio = inline?.data;
    if (!base64Audio) {
      throw new UserFacingError(502, 'Voice synthesis returned empty audio. Please try again.');
    }
    const audio = Buffer.from(base64Audio, 'base64');
    const mimeType = typeof inline?.mimeType === 'string' && inline.mimeType.trim() ? inline.mimeType : 'audio/wav';
    log.info('gemini_tts_call', {
      model: request.model,
      voiceName: request.voiceName,
      attempts,
      ms: Date.now() - startedAt,
      bytes: audio.length,
      ...usageFields(response),
    });
    return {audio, mimeType};
  };
}
