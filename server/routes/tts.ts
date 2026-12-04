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

function wrapPcm16AsWav(pcm: Buffer, sampleRate = 24_000, channels = 1): Buffer {
  const safeRate = Number.isFinite(sampleRate) && sampleRate >= 8_000 && sampleRate <= 48_000 ? sampleRate : 24_000;
  const safeChannels = channels === 2 ? 2 : 1;
  const blockAlign = safeChannels * 2;
  const byteRate = safeRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(safeChannels, 22);
  header.writeUInt32LE(safeRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function hasRiffWaveHeader(buf: Buffer): boolean {
  return (
    buf.length >= 44 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  );
}

/** Reject obvious HTML/JSON error bodies that might be mislabeled as audio. */
function looksLikeTextBody(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 32)).toString('utf8').trimStart();
  return sample.startsWith('<') || sample.startsWith('{') || sample.startsWith('[');
}

/**
 * Patches streaming placeholder chunk sizes (0 or 0xFFFFFFFF) in RIFF/WAVE headers so Chrome for Android
 * and Safari decode the file reliably instead of throwing MEDIA_ERR_DECODE or stalling at duration 0.
 */
function repairWavHeader(wav: Buffer): Buffer {
  if (!hasRiffWaveHeader(wav)) return wav;
  const expectedRiffSize = wav.length - 8;
  const currentRiffSize = wav.readUInt32LE(4);
  let needsCopy = currentRiffSize === 0 || currentRiffSize === 0xffffffff || currentRiffSize > expectedRiffSize;

  let dataSizeOffset = -1;
  let expectedDataSize = 0;
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = wav.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = wav.readUInt32LE(offset + 4);
    if (id === 'data') {
      const remaining = wav.length - (offset + 8);
      if (chunkSize === 0 || chunkSize === 0xffffffff || chunkSize > remaining) {
        dataSizeOffset = offset + 4;
        expectedDataSize = remaining;
        needsCopy = true;
      }
      break;
    }
    if (chunkSize === 0xffffffff || offset + 8 + chunkSize > wav.length) break;
    // RIFF chunks are padded to even byte boundaries.
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (!needsCopy) return wav;
  const fixed = Buffer.from(wav);
  fixed.writeUInt32LE(expectedRiffSize, 4);
  if (dataSizeOffset >= 0) {
    fixed.writeUInt32LE(expectedDataSize, dataSizeOffset);
  }
  return fixed;
}

/**
 * Gemini 3.8 TTS returns WAV by default; older or streaming TTS outputs can return headerless 16-bit PCM
 * ("audio/L16;rate=24000") or WAV headers with placeholder sizes (0xFFFFFFFF / 0). Browsers on Android and iOS
 * reject raw PCM or broken WAV headers, so normalize to a clean RIFF/WAVE container and refuse non-audio bodies.
 */
export function toPlayableAudio(audio: Buffer, mimeType: string): {audio: Buffer; mimeType: string} | null {
  if (audio.length === 0) return null;
  const mime = mimeType.trim().toLowerCase();
  if (/^audio\/(l16|pcm)\b/.test(mime)) {
    const rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24_000);
    const channels = Number(/channels=(\d+)/.exec(mime)?.[1] ?? 1);
    return {audio: wrapPcm16AsWav(audio, rate, channels), mimeType: 'audio/wav'};
  }
  if (/^audio\/(wav|x-wav|wave)\b/.test(mime)) {
    if (hasRiffWaveHeader(audio)) {
      return {audio: repairWavHeader(audio), mimeType: 'audio/wav'};
    }
    if (looksLikeTextBody(audio)) return null;
    // Mislabeled headerless PCM16: wrap in a standard 24 kHz mono WAV container so mobile browsers can play it.
    return {audio: wrapPcm16AsWav(audio, 24_000, 1), mimeType: 'audio/wav'};
  }
  if (!mime) {
    if (hasRiffWaveHeader(audio)) {
      return {audio: repairWavHeader(audio), mimeType: 'audio/wav'};
    }
    if (looksLikeTextBody(audio)) return null;
    return {audio: wrapPcm16AsWav(audio, 24_000, 1), mimeType: 'audio/wav'};
  }
  if (/^audio\/(mpeg|mp3|ogg|webm|aac|mp4)\b/.test(mime)) {
    if (looksLikeTextBody(audio)) return null;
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
          budget: BUDGETS.background,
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
