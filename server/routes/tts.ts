import {createHash} from 'node:crypto';
import type {Router} from 'express';
import {MODELS, VALID_LIVE_VOICES} from '../config.ts';
import {classifyGeminiError, handleAsync, UserFacingError} from '../errors.ts';
import {log} from '../logger.ts';
import {BUDGETS, createGeminiSpeechSynthesizer} from '../gemini.ts';
import {assertUnclassifiedText, resolveTrainingContext, sanitizeString} from '../validation.ts';
import type {RouteDeps} from './types.ts';

export type TtsPersona = 'examiner' | 'roleplay' | 'briefing' | 'drill' | 'sample';

const VALID_PERSONAS = new Set<TtsPersona>(['examiner', 'roleplay', 'briefing', 'drill', 'sample']);
const VALID_VOICE_SET = new Set<string>(VALID_LIVE_VOICES);

export const MAX_TTS_TEXT_CHARS = 1200;
const DEFAULT_MAX_CACHE_ENTRIES = 120;
const DEFAULT_MAX_CACHE_BYTES = 25 * 1024 * 1024; // 25 MB RAM cap
const DEFAULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
/** After a configuration error (unknown model, bad key, rejected request) stop calling Gemini TTS for a while. */
export const TTS_CIRCUIT_OPEN_MS = 10 * 60_000;
export const TTS_UNAVAILABLE_MESSAGE = 'Natural voice is unavailable right now. Using the device voice instead.';
const TTS_UNAVAILABLE_CODE = 'tts_unavailable';

interface CachedClip {
  audio: Buffer;
  mimeType: string;
  storedAt: number;
}

/**
 * Bounded LRU + byte-budget in-memory WAV cache so replaying examiner questions,
 * interpretation briefings, redo prompts, or voice tests costs 0 extra Gemini API calls.
 */
export class TtsAudioCache {
  private readonly entries = new Map<string, CachedClip>();
  private totalBytes = 0;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly ttlMs: number;

  constructor(options?: {maxEntries?: number; maxBytes?: number; ttlMs?: number}) {
    this.maxEntries = options?.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
    this.maxBytes = options?.maxBytes ?? DEFAULT_MAX_CACHE_BYTES;
    this.ttlMs = options?.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  get(key: string, now = Date.now()): {audio: Buffer; mimeType: string} | null {
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (now - hit.storedAt > this.ttlMs) {
      this.delete(key);
      return null;
    }
    // Refresh LRU recency
    this.entries.delete(key);
    this.entries.set(key, hit);
    return {audio: hit.audio, mimeType: hit.mimeType};
  }

  set(key: string, audio: Buffer, mimeType: string, now = Date.now()): void {
    if (audio.length === 0 || audio.length > this.maxBytes) return;
    if (this.entries.has(key)) {
      this.delete(key);
    }
    this.entries.set(key, {audio, mimeType, storedAt: now});
    this.totalBytes += audio.length;

    while (this.entries.size > this.maxEntries || this.totalBytes > this.maxBytes) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.delete(oldestKey);
    }
  }

  private delete(key: string): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - existing.audio.length);
  }

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  clear(): void {
    this.entries.clear();
    this.totalBytes = 0;
  }
}

/**
 * Gemini 3.8 TTS returns WAV by default; older TTS models return headerless 16-bit PCM ("audio/L16;rate=24000").
 * Browsers can't play raw PCM, so wrap it in a WAV header. Anything that isn't audio is refused.
 */
export function toPlayableAudio(audio: Buffer, mimeType: string): {audio: Buffer; mimeType: string} | null {
  const mime = mimeType.trim().toLowerCase();
  if (/^audio\/(l16|pcm)\b/.test(mime)) {
    const rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24_000);
    const sampleRate = Number.isFinite(rate) && rate >= 8_000 && rate <= 48_000 ? rate : 24_000;
    const header = Buffer.alloc(44);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(36 + audio.length, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write('data', 36, 'ascii');
    header.writeUInt32LE(audio.length, 40);
    return {audio: Buffer.concat([header, audio]), mimeType: 'audio/wav'};
  }
  if (/^audio\/(wav|x-wav|wave|mpeg|mp3|ogg|webm|aac|mp4)\b/.test(mime)) {
    return {audio, mimeType: mime.split(';')[0]};
  }
  return null;
}

export function normalizeTtsText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export function buildTtsCacheKey(params: {voiceName: string; style: string; text: string}): string {
  const normalized = normalizeTtsText(params.text);
  return createHash('sha256').update(`${params.voiceName}\n${params.style}\n${normalized}`).digest('hex');
}

export function buildTtsStyleInstruction(params: {
  language: 'es' | 'pt' | 'en';
  dialectLabel: string;
  persona: TtsPersona;
}): string {
  if (params.language === 'en') {
    return 'Calm, natural American English oral proficiency examiner giving clear spoken instructions at a steady conversational pace.';
  }
  const langName = params.language === 'pt' ? 'Portuguese' : 'Spanish';
  switch (params.persona) {
    case 'examiner':
      return `Natural, authentic ${params.dialectLabel} ${langName} oral proficiency examiner speaking clearly and warmly at a realistic conversational pace.`;
    case 'roleplay':
      return `Natural, realistic ${params.dialectLabel} ${langName} native speaker in an everyday phone conversation with authentic intonation and pacing.`;
    case 'briefing':
      return `Clear, authoritative ${params.dialectLabel} ${langName} official speaker delivering a concise spoken briefing at a natural broadcast pace.`;
    case 'drill':
      return `Clear, encouraging ${params.dialectLabel} ${langName} language coach speaking naturally.`;
    case 'sample':
    default:
      return `Natural, clear ${params.dialectLabel} ${langName} native speaker.`;
  }
}

export function registerTtsRoutes(
  router: Router,
  deps: RouteDeps,
  cache: TtsAudioCache = new TtsAudioCache(),
  now: () => number = Date.now
): void {
  const synthesize = deps.synthesizeSpeech ?? createGeminiSpeechSynthesizer();
  // Circuit breaker: an invalid model ID or key fails the same way every time. Without this every examiner line
  // would spend a Gemini call (and a daily-cap unit) plus a round trip before the browser voice takes over.
  let disabledUntil = 0;

  router.post(
    '/tts/speak',
    handleAsync(async (req, res, signal) => {
      const text = normalizeTtsText(typeof req.body?.text === 'string' ? req.body.text : '');
      if (!text) {
        throw new UserFacingError(400, 'Text is required for speech synthesis.');
      }
      // Too long is refused rather than cut mid-sentence (and cached that way); the client uses the device voice.
      if (text.length > MAX_TTS_TEXT_CHARS) {
        throw new UserFacingError(413, `Text for natural voice is limited to ${MAX_TTS_TEXT_CHARS} characters.`);
      }
      assertUnclassifiedText(text);

      const requestedVoice = sanitizeString(req.body?.voiceName, 32);
      const voiceName = VALID_VOICE_SET.has(requestedVoice) ? requestedVoice : 'Kore';

      const requestedPersona = sanitizeString(req.body?.persona, 32) as TtsPersona;
      const persona: TtsPersona = VALID_PERSONAS.has(requestedPersona) ? requestedPersona : 'examiner';

      const rawLang = sanitizeString(req.body?.lang, 16).toLowerCase();
      const isEnglishCue = rawLang.startsWith('en');

      let style: string;
      if (isEnglishCue) {
        style = buildTtsStyleInstruction({language: 'en', dialectLabel: 'American English', persona});
      } else {
        const ctx = resolveTrainingContext(req.body);
        style = buildTtsStyleInstruction({
          language: ctx.language,
          dialectLabel: ctx.dialectLabel,
          persona,
        });
      }

      const cacheKey = buildTtsCacheKey({voiceName, style, text});
      const cached = cache.get(cacheKey);
      if (cached) {
        res.setHeader('Content-Type', cached.mimeType);
        res.setHeader('Cache-Control', 'private, max-age=86400');
        res.setHeader('X-TTS-Cache', 'HIT');
        res.send(cached.audio);
        return;
      }

      if (now() < disabledUntil) {
        throw new UserFacingError(503, TTS_UNAVAILABLE_MESSAGE, {code: TTS_UNAVAILABLE_CODE});
      }

      let raw;
      try {
        raw = await synthesize({
          model: MODELS.tts,
          text,
          voiceName,
          style,
          budget: BUDGETS.fast,
          signal,
        });
      } catch (err) {
        const kind = classifyGeminiError(err);
        const status = (err as {status?: unknown})?.status;
        if (kind === 'model_not_found' || kind === 'auth' || status === 400) {
          disabledUntil = now() + TTS_CIRCUIT_OPEN_MS;
          log.error('tts_disabled', {model: MODELS.tts, kind: status === 400 ? 'bad_request' : kind, minutes: 10});
          throw new UserFacingError(503, TTS_UNAVAILABLE_MESSAGE, {code: TTS_UNAVAILABLE_CODE});
        }
        throw err;
      }

      const result = toPlayableAudio(raw.audio, raw.mimeType);
      if (!result || result.audio.length === 0) {
        log.error('tts_unplayable_audio', {model: MODELS.tts, mimeType: raw.mimeType.slice(0, 60)});
        throw new UserFacingError(502, TTS_UNAVAILABLE_MESSAGE, {code: TTS_UNAVAILABLE_CODE});
      }

      cache.set(cacheKey, result.audio, result.mimeType);
      res.setHeader('Content-Type', result.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.setHeader('X-TTS-Cache', 'MISS');
      res.send(result.audio);
    })
  );
}
