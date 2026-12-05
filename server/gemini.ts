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

/**
 * Gemini 4 models (`gemini-4-*`) do not support `ThinkingLevel.MINIMAL` and reject it with HTTP 400.
 * Promote `MINIMAL` to `LOW` (the lowest supported Gemini 4 thinking level) as a safety guard.
 */
export function resolveThinkingLevelForModel(model: string, thinkingLevel: ThinkingLevel): ThinkingLevel {
  if (model.startsWith('gemini-4-') && thinkingLevel === ThinkingLevel.MINIMAL) {
    return ThinkingLevel.LOW;
  }
  return thinkingLevel;
}

export function createGeminiGenerator(getClient: () => GoogleGenAI = getAiClient): GenerateStructured {
  return async (request) => {
    const ai = getClient();
    geminiBudget.assertAvailable();
    const startedAt = Date.now();
    let attempts = 0;
    let response;
    const thinkingLevel = resolveThinkingLevelForModel(request.model, request.thinkingLevel);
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
                thinkingConfig: {thinkingLevel},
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

    const parts = response.candidates?.[0]?.content?.parts ?? [];
    const inline = parts.find(
      (p) => typeof p?.inlineData?.data === 'string' && p.inlineData.data.length > 0
    )?.inlineData;
    const base64Audio = inline?.data;
    if (!base64Audio) {
      throw new UserFacingError(502, 'Voice synthesis returned empty audio. Please try again.');
    }
    const audio = Buffer.from(base64Audio, 'base64');
    const mimeType = typeof inline?.mimeType === 'string' ? inline.mimeType.trim() : '';
    log.info('gemini_tts_call', {
      model: request.model,
      voiceName: request.voiceName,
      attempts,
      ms: Date.now() - startedAt,
      bytes: audio.length,
      mimeType: mimeType || '(empty)',
      ...usageFields(response),
    });
    return {audio, mimeType};
  };
}

// ---------------------------------------------------------------------------
// Audio Transcription + Segment Windowing (gemini-3.5-transcribe)
// ---------------------------------------------------------------------------

export interface TranscribeAudioRequest {
  model: string;
  audio: Buffer;
  mimeType: string;
  language: 'es' | 'pt';
  sourceName?: string;
  budget: RetryBudget;
  signal?: AbortSignal;
}

export interface TranscribeAudioResult {
  transcript: string;
  startSec: number;
  endSec: number;
  ilrLevel: string;
  genre: string;
  topic: string;
  orientationLine: string;
}

/** Transcribes a bounded authentic audio slice into a verbatim target-language transcript and clean speech bounds. */
export type TranscribeAudio = (request: TranscribeAudioRequest) => Promise<TranscribeAudioResult>;

const TRANSCRIBE_SCHEMA: Schema = {
  type: 'OBJECT' as unknown as Schema['type'],
  properties: {
    transcript: {type: 'STRING' as unknown as Schema['type']},
    startSec: {type: 'NUMBER' as unknown as Schema['type']},
    endSec: {type: 'NUMBER' as unknown as Schema['type']},
    ilrLevel: {type: 'STRING' as unknown as Schema['type']},
    genre: {type: 'STRING' as unknown as Schema['type']},
    topic: {type: 'STRING' as unknown as Schema['type']},
    orientationLine: {type: 'STRING' as unknown as Schema['type']},
  },
  required: ['transcript', 'startSec', 'endSec', 'ilrLevel', 'genre', 'topic', 'orientationLine'],
};

export function createGeminiAudioTranscriber(getClient: () => GoogleGenAI = getAiClient): TranscribeAudio {
  return async (request) => {
    const ai = getClient();
    geminiBudget.assertAvailable();
    const startedAt = Date.now();
    let attempts = 0;
    const langName = request.language === 'es' ? 'Spanish' : 'Portuguese';
    const prompt = `Listen to this ${langName} audio recording${request.sourceName ? ` from "${request.sourceName}"` : ''} and prepare it for a DLPT-style listening comprehension passage.

Return ONLY valid JSON with these fields:
- transcript: A faithful, verbatim ${langName} transcript of ONE clean, self-contained spoken segment (roughly 35 to 120 seconds long, skipping any opening intro music, jingles, or brief station ID). Keep the speaker's exact words and punctuation in ${langName}. Never translate or summarize the transcript.
- startSec: The timestamp in seconds (number >= 0) where that clean spoken segment begins in the audio file.
- endSec: The timestamp in seconds (number > startSec) where that clean spoken segment ends cleanly at a sentence boundary.
- ilrLevel: Estimate the true ILR listening level of the spoken passage as one of '1', '1+', '2', '2+', '3'. (1 = brief simple announcement/notice; 1+ = simple everyday factual statement; 2 = straightforward concrete news/report; 2+ = multi-part factual report with some analysis or contrasting views; 3 = abstract policy/opinion/nuanced discussion or fast authentic commentary).
- genre: One of 'news_broadcast', 'radio_report', 'interview', 'dialogue', 'announcement', 'commentary'.
- topic: One of 'society', 'politics', 'economy', 'culture', 'scitech', 'security'.
- orientationLine: One concise DLPT-style English orientation sentence (e.g. "This passage is from a Spanish radio news broadcast about public transit.").`;

    let response;
    try {
      response = await withRetry(
        async (abortSignal) => {
          attempts += 1;
          geminiBudget.record();
          try {
            return await ai.models.generateContent({
              model: request.model,
              contents: {
                parts: [
                  {
                    inlineData: {
                      mimeType: request.mimeType,
                      data: request.audio.toString('base64'),
                    },
                  },
                  {text: prompt},
                ],
              },
              config: {
                responseMimeType: 'application/json',
                responseSchema: TRANSCRIBE_SCHEMA,
                abortSignal,
              },
            });
          } catch (err) {
            if (!request.signal?.aborted) {
              log.warn('gemini_transcribe_attempt_failed', {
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
        log.error('gemini_transcribe_failure', {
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

    const parsed = parseModelJson(response.text, 'Could not transcribe this audio recording.');
    const transcript = typeof parsed.transcript === 'string' ? parsed.transcript.trim() : '';
    if (!transcript) {
      throw new UserFacingError(502, 'Audio transcription returned an empty transcript.');
    }
    const rawStart = Number(parsed.startSec);
    const rawEnd = Number(parsed.endSec);
    const startSec = Number.isFinite(rawStart) && rawStart >= 0 ? Math.round(rawStart * 10) / 10 : 0;
    const endSec = Number.isFinite(rawEnd) && rawEnd > startSec ? Math.round(rawEnd * 10) / 10 : 0;

    log.info('gemini_transcribe_call', {
      model: request.model,
      attempts,
      ms: Date.now() - startedAt,
      audioBytes: request.audio.length,
      mimeType: request.mimeType,
      transcriptChars: transcript.length,
      startSec,
      endSec,
      ...usageFields(response),
    });

    return {
      transcript,
      startSec,
      endSec,
      ilrLevel: typeof parsed.ilrLevel === 'string' ? parsed.ilrLevel : '2',
      genre: typeof parsed.genre === 'string' ? parsed.genre : 'radio_report',
      topic: typeof parsed.topic === 'string' ? parsed.topic : 'society',
      orientationLine:
        typeof parsed.orientationLine === 'string' && parsed.orientationLine.trim()
          ? parsed.orientationLine.trim()
          : `This passage is from a ${langName} audio recording.`,
    };
  };
}

// ---------------------------------------------------------------------------
// Direct Learner Speech Transcription (OPI / Role-play Push-to-Talk)
// ---------------------------------------------------------------------------

export interface TranscribeSpeechRequest {
  model: string;
  audio: Buffer;
  mimeType: string;
  language: 'es' | 'pt';
  dialectLabel: string;
  spokenLanguage?: 'target' | 'en';
  budget: RetryBudget;
  signal?: AbortSignal;
}

export type TranscribeSpeech = (request: TranscribeSpeechRequest) => Promise<{transcript: string}>;

const SPEECH_TRANSCRIBE_SCHEMA: Schema = {
  type: 'OBJECT' as Schema['type'],
  properties: {
    transcript: {type: 'STRING' as Schema['type']},
  },
  required: ['transcript'],
};

/**
 * Transcribes a learner voice recording verbatim using Gemini Transcribe.
 * Never corrects grammar, never translates, and returns an empty string for silence or background noise.
 */
export function createGeminiSpeechTranscriber(getClient: () => GoogleGenAI = getAiClient): TranscribeSpeech {
  return async (request) => {
    const ai = getClient();
    geminiBudget.assertAvailable();
    const startedAt = Date.now();
    let attempts = 0;
    const langName = request.language === 'es' ? 'Spanish' : 'Portuguese';
    const speakerContext =
      request.spokenLanguage === 'en'
        ? `a language learner delivering an English consecutive interpretation (mostly English, possibly with occasional ${langName} proper nouns or borrowed terms)`
        : `a language learner speaking in ${langName} (${request.dialectLabel} dialect, possibly with brief English code-switching)`;
    const prompt = `Listen to this voice recording of ${speakerContext}.

Return ONLY valid JSON: {"transcript": "..."}.
Rules:
- Transcribe verbatim what the speaker actually said, keeping natural punctuation and any code-switched words as spoken.
- Do NOT correct grammar, do NOT paraphrase, do NOT translate, and do NOT add commentary.
- If the recording contains only silence, static, breathing, or unintelligible background noise with no clear spoken words, return {"transcript": ""}.`;

    let response;
    try {
      response = await withRetry(
        async (abortSignal) => {
          attempts += 1;
          geminiBudget.record();
          try {
            return await ai.models.generateContent({
              model: request.model,
              contents: {
                parts: [
                  {
                    inlineData: {
                      mimeType: request.mimeType,
                      data: request.audio.toString('base64'),
                    },
                  },
                  {text: prompt},
                ],
              },
              config: {
                responseMimeType: 'application/json',
                responseSchema: SPEECH_TRANSCRIBE_SCHEMA,
                abortSignal,
              },
            });
          } catch (err) {
            if (!request.signal?.aborted) {
              log.warn('gemini_speech_transcribe_attempt_failed', {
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
        log.error('gemini_speech_transcribe_failure', {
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

    const parsed = parseModelJson(response.text, 'Could not transcribe your voice recording.');
    const transcript = typeof parsed.transcript === 'string' ? parsed.transcript.trim() : '';

    log.info('gemini_speech_transcribe_call', {
      model: request.model,
      attempts,
      ms: Date.now() - startedAt,
      audioBytes: request.audio.length,
      mimeType: request.mimeType,
      transcriptChars: transcript.length,
      ...usageFields(response),
    });

    return {transcript};
  };
}
