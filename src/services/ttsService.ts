import type {GeminiLiveVoice, TargetLanguage} from '../types';
import {incrementApiSavedCount} from '../utils/lookupCacheStore';

export type TtsPersona = 'examiner' | 'roleplay' | 'briefing' | 'drill' | 'sample';

export interface NaturalSpeechRequest {
  text: string;
  lang: string;
  language?: TargetLanguage;
  dialect?: string;
  voiceName?: GeminiLiveVoice;
  persona?: TtsPersona;
  signal?: AbortSignal;
}

export const CLIENT_TTS_CACHE_MAX_ENTRIES = 40;
const TTS_FETCH_TIMEOUT_MS = 18_000;

export function normalizeClientTtsText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export function buildClientTtsCacheKey(req: Omit<NaturalSpeechRequest, 'signal'>): string {
  const text = normalizeClientTtsText(req.text);
  const voice = req.voiceName ?? 'Kore';
  const persona = req.persona ?? 'examiner';
  const lang = req.lang.trim().toLowerCase();
  const scope = lang.startsWith('en') ? 'en' : `${req.language ?? lang}:${req.dialect ?? ''}`;
  return `${voice}|${persona}|${scope}|${text}`;
}

/**
 * Bounded LRU cache of Blob Object URLs for instant, zero-cost replay of examiner turns,
 * role-play responses, briefings, and voice previews.
 */
export class BlobUrlLruCache {
  private readonly entries = new Map<string, string>();
  private readonly maxEntries: number;
  private readonly onEvict: (url: string) => void;

  constructor(maxEntries = CLIENT_TTS_CACHE_MAX_ENTRIES, onEvict: (url: string) => void = () => {}) {
    this.maxEntries = Math.max(1, maxEntries);
    this.onEvict = onEvict;
  }

  get(key: string): string | null {
    const url = this.entries.get(key);
    if (!url) return null;
    this.entries.delete(key);
    this.entries.set(key, url);
    return url;
  }

  set(key: string, url: string): void {
    const existing = this.entries.get(key);
    if (existing) {
      this.entries.delete(key);
      if (existing !== url) this.onEvict(existing);
    }
    this.entries.set(key, url);
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestUrl = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldestUrl) this.onEvict(oldestUrl);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    for (const url of this.entries.values()) {
      this.onEvict(url);
    }
    this.entries.clear();
  }
}

const blobUrlCache = new BlobUrlLruCache(CLIENT_TTS_CACHE_MAX_ENTRIES, (url) => {
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Ignore revoke failures
  }
});

const inFlightRequests = new Map<string, Promise<string>>();

/**
 * After natural voice fails, the device voice is used straight away for a while instead of waiting on another
 * failing request before every line. A configuration error (server code tts_unavailable) backs off longer.
 */
export const NATURAL_SPEECH_BACKOFF_MS = 60_000;
export const NATURAL_SPEECH_UNAVAILABLE_BACKOFF_MS = 10 * 60_000;
let naturalSpeechPausedUntil = 0;

export function isNaturalSpeechAvailable(now = Date.now()): boolean {
  return now >= naturalSpeechPausedUntil;
}

export function pauseNaturalSpeech(ms: number, now = Date.now()): void {
  naturalSpeechPausedUntil = Math.max(naturalSpeechPausedUntil, now + ms);
}

export function resetNaturalSpeechAvailabilityForTests(): void {
  naturalSpeechPausedUntil = 0;
}

class NaturalSpeechHttpError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, code: string | undefined) {
    super(`TTS request failed with status ${status}`);
    this.status = status;
    this.code = code;
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    signal.addEventListener('abort', onAbort, {once: true});
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Fetches neural Gemini TTS WAV audio from /api/tts/speak with two-tier caching:
 * 1) Client LRU Blob-URL cache (0 ms, 0 network, increments apiSavedCount)
 * 2) Server LRU WAV cache (returns X-TTS-Cache: HIT, increments apiSavedCount)
 */
export async function fetchNaturalSpeechAudio(req: NaturalSpeechRequest): Promise<string> {
  const cleanText = normalizeClientTtsText(req.text);
  if (!cleanText) {
    throw new Error('Cannot synthesize empty text.');
  }

  const cacheKey = buildClientTtsCacheKey({...req, text: cleanText});
  const cached = blobUrlCache.get(cacheKey);
  if (cached) {
    incrementApiSavedCount();
    return cached;
  }

  let sharedPromise = inFlightRequests.get(cacheKey);
  if (!sharedPromise) {
    sharedPromise = (async () => {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), TTS_FETCH_TIMEOUT_MS);
      try {
        const res = await fetch('/api/tts/speak', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({
            text: cleanText,
            lang: req.lang,
            language: req.language,
            dialect: req.dialect,
            voiceName: req.voiceName ?? 'Kore',
            persona: req.persona ?? 'examiner',
          }),
          signal: controller.signal,
        });
        if (!res.ok) {
          let code: string | undefined;
          try {
            code = ((await res.json()) as {code?: string})?.code;
          } catch {
            code = undefined;
          }
          throw new NaturalSpeechHttpError(res.status, code);
        }
        if (res.headers.get('X-TTS-Cache') === 'HIT') {
          incrementApiSavedCount();
        }
        const rawBlob = await res.blob();
        if (rawBlob.size === 0) {
          throw new Error('TTS returned an empty audio payload.');
        }
        const wavBlob = rawBlob.type ? rawBlob : new Blob([rawBlob], {type: 'audio/wav'});
        const blobUrl = URL.createObjectURL(wavBlob);
        blobUrlCache.set(cacheKey, blobUrl);
        return blobUrl;
      } catch (err) {
        // 4xx other than 429 is about this text (too long, guard), not the service: don't pause for it.
        if (err instanceof NaturalSpeechHttpError) {
          if (err.code === 'tts_unavailable') pauseNaturalSpeech(NATURAL_SPEECH_UNAVAILABLE_BACKOFF_MS);
          else if (err.status >= 500 || err.status === 429) pauseNaturalSpeech(NATURAL_SPEECH_BACKOFF_MS);
        } else {
          pauseNaturalSpeech(NATURAL_SPEECH_BACKOFF_MS); // network error or timeout
        }
        throw err;
      } finally {
        clearTimeout(timeoutId);
        inFlightRequests.delete(cacheKey);
      }
    })();
    inFlightRequests.set(cacheKey, sharedPromise);
  }

  return raceWithAbort(sharedPromise, req.signal);
}

// ---------------------------------------------------------------------------
// Shared HTMLAudioElement + Mobile Autoplay Unlock
// ---------------------------------------------------------------------------

let sharedAudioEl: HTMLAudioElement | null = null;
let silentWavUrl: string | null = null;
let naturalUnlockInstalled = false;

function buildSilentWavBlob(): Blob {
  const sampleRate = 8000;
  const numSamples = 160; // 20 ms of silence
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  return new Blob([buffer], {type: 'audio/wav'});
}

function getSharedAudioElement(): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  if (!sharedAudioEl) {
    sharedAudioEl = new Audio();
    sharedAudioEl.preload = 'auto';
  }
  return sharedAudioEl;
}

/**
 * iOS 17+ silences web audio when the hardware Ring/Silent switch is on unless navigator.audioSession.type
 * is declared. Keep 'play-and-record' untouched if a live call is active; otherwise declare 'playback'.
 */
function ensurePlaybackAudioSession(): void {
  if (typeof navigator === 'undefined') return;
  try {
    const session = (navigator as unknown as {audioSession?: {type: string}}).audioSession;
    if (session && session.type !== 'play-and-record') {
      session.type = 'playback';
    }
  } catch {
    // Not supported on this browser/OS version
  }
}

/**
 * Synchronously primes the shared HTMLAudioElement inside a user tap so mobile Safari/iPadOS
 * allows subsequent async AI voice playback without autoplay errors.
 */
export function primeNaturalAudioElement(): void {
  ensurePlaybackAudioSession();
  const audio = getSharedAudioElement();
  if (!audio) return;
  try {
    if (!silentWavUrl) {
      silentWavUrl = URL.createObjectURL(buildSilentWavBlob());
    }
    // Only prime when not already playing real speech
    if (!audio.paused && audio.src && audio.src !== silentWavUrl) return;
    audio.src = silentWavUrl;
    audio.muted = true;
    audio.volume = 0;
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      void playPromise
        .then(() => {
          if (audio.src === silentWavUrl) {
            audio.pause();
            audio.currentTime = 0;
          }
        })
        .catch(() => {
          // Autoplay fallback button covers browsers that still block playback
        });
    }
  } catch {
    // Ignore unlock failures
  }
}

/**
 * Unlocks the shared HTMLAudioElement on the user's first gesture so mobile Safari/Chrome
 * allow neural TTS clips to play right after an async OPI/Role-play turn completes.
 */
export function installNaturalAudioUnlock(): void {
  if (naturalUnlockInstalled || typeof document === 'undefined' || typeof Audio === 'undefined') return;
  naturalUnlockInstalled = true;
  const events = ['touchend', 'click', 'keydown'] as const;
  const unlock = () => {
    for (const name of events) document.removeEventListener(name, unlock, true);
    primeNaturalAudioElement();
  };
  for (const name of events) document.addEventListener(name, unlock, {capture: true});
}

export function stopNaturalAudio(): void {
  const audio = sharedAudioEl;
  if (!audio) return;
  audio.onended = null;
  audio.onerror = null;
  audio.onplay = null;
  try {
    audio.pause();
    audio.currentTime = 0;
  } catch {
    // Ignore pause errors
  }
}

export interface NaturalAudioCallbacks {
  onStart?: () => void;
  onEnd?: () => void;
  onBlocked?: () => void;
  onError?: (err: unknown) => void;
}

export function clampNaturalPlaybackRate(rate: number | undefined): number {
  if (typeof rate !== 'number' || !Number.isFinite(rate)) return 1.0;
  return Math.min(1.35, Math.max(0.75, rate));
}

/**
 * Watchdog limits: a clip that hasn't started playing, or started but hasn't advanced, is treated like an autoplay
 * refusal (tap-to-hear, and the call carries on) instead of leaving the learner waiting on the safety timer.
 * Seen on WebKit, where play() can stay pending with no error; a phone can stall the same way.
 */
export const NATURAL_START_TIMEOUT_MS = 4000;
export const NATURAL_PROGRESS_CHECK_MS = 2500;
let playToken = 0;

export function playNaturalAudioBlob(
  blobUrl: string,
  rate: number | undefined,
  callbacks: NaturalAudioCallbacks,
  limits: {startTimeoutMs?: number; progressCheckMs?: number} = {}
): void {
  const audio = getSharedAudioElement();
  if (!audio) {
    callbacks.onError?.(new Error('HTMLAudioElement is unavailable.'));
    return;
  }

  stopNaturalAudio();
  const token = ++playToken;

  let settled = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const settle = (fn?: () => void) => {
    if (settled) return;
    settled = true;
    if (watchdog) clearTimeout(watchdog);
    audio.onended = null;
    audio.onerror = null;
    audio.onplay = null;
    fn?.();
  };
  const stalled = () => {
    if (settled || token !== playToken) return;
    try {
      audio.pause();
    } catch {
      // Ignore pause errors
    }
    settle(callbacks.onBlocked);
  };

  ensurePlaybackAudioSession();
  audio.src = blobUrl;
  audio.muted = false;
  audio.volume = 1;
  audio.playbackRate = clampNaturalPlaybackRate(rate);

  audio.onended = () => settle(callbacks.onEnd);
  audio.onerror = () => settle(() => callbacks.onError?.(new Error('Natural audio playback failed.')));

  const onPlaying = () => {
    if (settled) return;
    callbacks.onStart?.();
    if (watchdog) clearTimeout(watchdog);
    const startedAt = audio.currentTime;
    watchdog = setTimeout(() => {
      if (!audio.ended && audio.currentTime <= startedAt) stalled();
    }, limits.progressCheckMs ?? NATURAL_PROGRESS_CHECK_MS);
  };

  const refused = (err: unknown) => {
    const name = err && typeof err === 'object' && 'name' in err ? String((err as {name: unknown}).name) : '';
    if (name === 'NotAllowedError') {
      settle(callbacks.onBlocked);
    } else {
      settle(() => callbacks.onError?.(err));
    }
  };

  watchdog = setTimeout(stalled, limits.startTimeoutMs ?? NATURAL_START_TIMEOUT_MS);
  try {
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise.then(onPlaying, refused);
    } else {
      onPlaying();
    }
  } catch (err) {
    refused(err);
  }
}

export function clearClientTtsCacheForTests(): void {
  blobUrlCache.clear();
  inFlightRequests.clear();
}
