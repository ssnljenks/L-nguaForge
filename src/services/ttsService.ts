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
const TTS_FETCH_TIMEOUT_MS = 22_000;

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

const blobArrayBuffers = new Map<string, ArrayBuffer>();

const blobUrlCache = new BlobUrlLruCache(CLIENT_TTS_CACHE_MAX_ENTRIES, (url) => {
  blobArrayBuffers.delete(url);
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

export class NaturalSpeechHttpError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, code: string | undefined) {
    super(`TTS request failed with status ${status}`);
    this.name = 'NaturalSpeechHttpError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Turns a natural-voice fetch failure into a short, safe stage description for the Details line.
 * Never includes API keys, URLs, or passage content.
 */
export function describeNaturalFetchError(err: unknown): string {
  if (err instanceof NaturalSpeechHttpError) {
    if (err.code === 'tts_unavailable' || err.status === 503) return 'natural voice unavailable';
    if (err.status === 504) return 'natural voice timed out';
    if (err.status === 429) return 'natural voice rate limited';
    if (err.status === 413) return 'passage too long for natural voice';
    if (err.status === 502) return 'audio format not supported';
    return `natural voice error (${err.status})`;
  }
  const name = err && typeof err === 'object' && 'name' in err ? String((err as {name: unknown}).name) : '';
  if (name === 'AbortError' || name === 'TimeoutError') return 'natural voice timed out';
  const message = err instanceof Error ? err.message.toLowerCase() : '';
  if (message.includes('empty audio')) return 'natural voice returned empty audio';
  return 'natural voice unavailable';
}

/**
 * Turns an HTMLAudioElement / Web Audio playback error into a short, safe stage description.
 */
export function describeNaturalPlaybackError(err: unknown, mediaErrorCode?: number): string {
  if (mediaErrorCode === 4) return 'audio format not supported';
  if (mediaErrorCode === 3) return 'audio decoding failed';
  if (mediaErrorCode === 2) return 'network error loading audio';
  if (mediaErrorCode === 1) return 'audio playback interrupted';
  const name = err && typeof err === 'object' && 'name' in err ? String((err as {name: unknown}).name) : '';
  if (name === 'NotAllowedError') return 'playback blocked by the browser';
  if (name === 'NotSupportedError') return 'audio format not supported';
  if (name === 'EncodingError' || name === 'DecodeError') return 'audio decoding failed';
  if (name === 'AbortError') return 'audio playback interrupted';
  return 'audio playback failed';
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
        if (typeof wavBlob.arrayBuffer === 'function') {
          try {
            blobArrayBuffers.set(blobUrl, await wavBlob.arrayBuffer());
          } catch {
            // Optional Web Audio decode backup; HTMLAudioElement still works with blobUrl.
          }
        }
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
let sharedAudioCtx: AudioContext | null = null;
let activeBufferSource: AudioBufferSourceNode | null = null;
let silentWavUrl: string | null = null;
let naturalUnlockInstalled = false;

function getAudioContextCtor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Synchronously creates or resumes a shared AudioContext inside a user tap.
 * Once resumed during a gesture, Chrome for Android and iOS Safari keep Web Audio unlocked even
 * after a slow LTE/VPN network fetch finishes.
 */
export function unlockPlaybackAudioContext(): AudioContext | null {
  ensurePlaybackAudioSession();
  const Ctx = getAudioContextCtor();
  if (!Ctx) return null;
  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new Ctx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => undefined);
    }
    // Schedule a 1-sample silent buffer synchronously inside the tap to satisfy Safari/Android unlock rules.
    const silent = sharedAudioCtx.createBuffer(1, 1, 22_050);
    const src = sharedAudioCtx.createBufferSource();
    src.buffer = silent;
    src.connect(sharedAudioCtx.destination);
    src.start(0);
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function getUnlockedAudioContext(): AudioContext | null {
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') return sharedAudioCtx;
  return unlockPlaybackAudioContext();
}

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
 * Synchronously primes both the shared AudioContext and HTMLAudioElement inside a user tap so
 * Chrome for Android and mobile Safari allow subsequent async AI voice playback without autoplay errors.
 */
export function primeNaturalAudioElement(): void {
  ensurePlaybackAudioSession();
  unlockPlaybackAudioContext();
  const audio = getSharedAudioElement();
  if (!audio) return;
  try {
    if (!silentWavUrl) {
      silentWavUrl = URL.createObjectURL(buildSilentWavBlob());
    }
    // Only prime when not already playing real speech
    if (!audio.paused && audio.src && audio.src !== silentWavUrl) return;
    audio.src = silentWavUrl;
    // On real HTMLAudioElement, playing a zero-filled silent WAV UNMUTED unlocks unmuted autoplay on Chrome Android
    // (muted play() takes Chrome's muted fast-path and does not unlock later unmuted playback after an async delay).
    const isNativeAudioEl = typeof HTMLAudioElement !== 'undefined' && audio instanceof HTMLAudioElement;
    if (isNativeAudioEl) {
      audio.muted = false;
      audio.volume = 1;
    } else {
      audio.muted = true;
      audio.volume = 0;
    }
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

function stopActiveBufferSource(): void {
  if (!activeBufferSource) return;
  const src = activeBufferSource;
  activeBufferSource = null;
  src.onended = null;
  try {
    src.stop();
  } catch {
    // Already stopped
  }
  try {
    src.disconnect();
  } catch {
    // Already disconnected
  }
}

let activeClipTimer: ReturnType<typeof setInterval> | null = null;

function clearActiveClipTimer(): void {
  if (activeClipTimer) {
    clearInterval(activeClipTimer);
    activeClipTimer = null;
  }
}

interface ActiveNaturalPlayback {
  token: number;
  pause: () => boolean;
  resume: () => boolean;
  setRate: (rate: number) => void;
  isPaused: () => boolean;
}

let activeNaturalPlayback: ActiveNaturalPlayback | null = null;

export function stopNaturalAudio(): void {
  playToken += 1;
  activeNaturalPlayback = null;
  clearActiveClipTimer();
  stopActiveBufferSource();
  const audio = sharedAudioEl;
  if (!audio) return;
  audio.onended = null;
  audio.onerror = null;
  audio.onplay = null;
  audio.ontimeupdate = null;
  audio.onloadedmetadata = null;
  try {
    audio.pause();
    audio.currentTime = 0;
  } catch {
    // Ignore pause errors
  }
}

export function pauseNaturalAudio(): boolean {
  if (!activeNaturalPlayback || activeNaturalPlayback.token !== playToken) return false;
  return activeNaturalPlayback.pause();
}

export function resumeNaturalAudio(): boolean {
  if (!activeNaturalPlayback || activeNaturalPlayback.token !== playToken) return false;
  return activeNaturalPlayback.resume();
}

export function setNaturalPlaybackRate(rate: number): void {
  if (!activeNaturalPlayback || activeNaturalPlayback.token !== playToken) return;
  activeNaturalPlayback.setRate(clampNaturalPlaybackRate(rate));
}

export function isNaturalAudioPaused(): boolean {
  if (!activeNaturalPlayback || activeNaturalPlayback.token !== playToken) return false;
  return activeNaturalPlayback.isPaused();
}

export interface NaturalAudioCallbacks {
  onStart?: () => void;
  onEnd?: () => void;
  onBlocked?: () => void;
  onError?: (err: unknown) => void;
}

export interface BoundedClipCallbacks extends NaturalAudioCallbacks {
  onProgress?: (elapsedSec: number, durationSec: number) => void;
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
  let paused = false;
  let usingWebAudio = false;
  let currentRate = clampNaturalPlaybackRate(rate);
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  const clearWatchdog = () => {
    if (watchdog) {
      clearTimeout(watchdog);
      watchdog = undefined;
    }
  };

  const settle = (fn?: () => void) => {
    if (settled) return;
    settled = true;
    paused = false;
    clearWatchdog();
    if (activeNaturalPlayback?.token === token) {
      activeNaturalPlayback = null;
    }
    audio.onended = null;
    audio.onerror = null;
    audio.onplay = null;
    fn?.();
  };
  const stalled = () => {
    if (settled || paused || token !== playToken) return;
    try {
      audio.pause();
    } catch {
      // Ignore pause errors
    }
    settle(callbacks.onBlocked);
  };

  const armProgressWatchdog = () => {
    clearWatchdog();
    const startedAt = audio.currentTime;
    watchdog = setTimeout(() => {
      if (!paused && !audio.ended && audio.currentTime <= startedAt) stalled();
    }, limits.progressCheckMs ?? NATURAL_PROGRESS_CHECK_MS);
  };

  ensurePlaybackAudioSession();
  audio.src = blobUrl;
  audio.muted = false;
  audio.volume = 1;
  audio.playbackRate = currentRate;

  activeNaturalPlayback = {
    token,
    isPaused: () => paused,
    setRate: (nextRate: number) => {
      currentRate = clampNaturalPlaybackRate(nextRate);
      if (usingWebAudio && activeBufferSource) {
        try {
          activeBufferSource.playbackRate.value = currentRate;
        } catch {
          // Ignore rate update errors on stopped buffer source
        }
      } else {
        try {
          audio.playbackRate = currentRate;
        } catch {
          // Ignore rate update errors
        }
      }
    },
    pause: () => {
      if (settled || token !== playToken || paused) return false;
      clearWatchdog();
      if (usingWebAudio && sharedAudioCtx && sharedAudioCtx.state === 'running') {
        paused = true;
        void sharedAudioCtx.suspend().catch(() => undefined);
        return true;
      }
      try {
        audio.pause();
        paused = true;
        return true;
      } catch {
        return false;
      }
    },
    resume: () => {
      if (settled || token !== playToken || !paused) return false;
      paused = false;
      if (usingWebAudio && sharedAudioCtx) {
        void sharedAudioCtx.resume().catch(() => undefined);
        return true;
      }
      try {
        audio.playbackRate = currentRate;
        const playPromise = audio.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise.then(
            () => {
              if (!settled && !paused && token === playToken) {
                armProgressWatchdog();
              }
            },
            (err) => refused(err)
          );
        } else {
          armProgressWatchdog();
        }
        return true;
      } catch (err) {
        refused(err);
        return false;
      }
    },
  };

  const tryWebAudioRescue = (fallbackErr: unknown, mediaErrorCode?: number): boolean => {
    const raw = blobArrayBuffers.get(blobUrl);
    if (!raw || !sharedAudioCtx || sharedAudioCtx.state === 'closed') return false;
    const ctx = sharedAudioCtx;
    clearWatchdog();
    audio.onended = null;
    audio.onerror = null;
    audio.onplay = null;
    void (async () => {
      try {
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        if (settled || token !== playToken) return;
        const decoded = await ctx.decodeAudioData(raw.slice(0));
        if (settled || token !== playToken) return;
        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.playbackRate.value = currentRate;
        src.connect(ctx.destination);
        activeBufferSource = src;
        usingWebAudio = true;
        src.onended = () => {
          if (activeBufferSource === src) activeBufferSource = null;
          settle(callbacks.onEnd);
        };
        callbacks.onStart?.();
        src.start(0);
      } catch (decodeErr) {
        if (settled || token !== playToken) return;
        const reason = describeNaturalPlaybackError(decodeErr ?? fallbackErr, mediaErrorCode);
        settle(() => callbacks.onError?.(Object.assign(new Error(reason), {cause: decodeErr ?? fallbackErr})));
      }
    })();
    return true;
  };

  audio.onended = () => settle(callbacks.onEnd);
  audio.onerror = () => {
    const mediaCode = audio.error?.code;
    const mediaMsg = audio.error?.message;
    const detail = describeNaturalPlaybackError(null, mediaCode);
    const err = Object.assign(new Error(mediaMsg ? `${detail} (${mediaMsg})` : detail), {mediaErrorCode: mediaCode});
    if ((mediaCode === 3 || mediaCode === 4) && tryWebAudioRescue(err, mediaCode)) {
      return;
    }
    settle(() => callbacks.onError?.(err));
  };

  const onPlaying = () => {
    if (settled || paused) return;
    callbacks.onStart?.();
    armProgressWatchdog();
  };

  const refused = (err: unknown) => {
    const name = err && typeof err === 'object' && 'name' in err ? String((err as {name: unknown}).name) : '';
    if (name === 'NotAllowedError') {
      // On real mobile HTMLAudioElement where an async fetch outlived user gesture activation,
      // try the already-unlocked AudioContext if it is running before surfacing a blocked tap prompt.
      const isNativeAudioEl = typeof HTMLAudioElement !== 'undefined' && audio instanceof HTMLAudioElement;
      if (isNativeAudioEl && sharedAudioCtx?.state === 'running' && tryWebAudioRescue(err)) {
        return;
      }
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

/**
 * Plays a bounded window `[startSec, endSec]` of a same-origin authentic audio recording (e.g. `/api/dlpt/audio/:id`)
 * using the shared tap-unlocked HTMLAudioElement. Seeks safely on mobile Safari/Chrome, stops cleanly at `endSec`,
 * and reports elapsed/total seconds for UI display.
 */
export function playBoundedAudioClip(
  url: string,
  bounds: {startSec: number; endSec: number},
  callbacks: BoundedClipCallbacks,
  limits: {startTimeoutMs?: number} = {}
): void {
  const audio = getSharedAudioElement();
  if (!audio) {
    callbacks.onError?.(new Error('HTMLAudioElement is unavailable.'));
    return;
  }

  stopNaturalAudio();
  const token = ++playToken;
  const startSec = Number.isFinite(bounds.startSec) && bounds.startSec > 0 ? bounds.startSec : 0;
  const endSec = Number.isFinite(bounds.endSec) && bounds.endSec > startSec ? bounds.endSec : 0;

  let settled = false;
  let seekApplied = startSec === 0;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  const settle = (fn?: () => void) => {
    if (settled) return;
    settled = true;
    if (watchdog) clearTimeout(watchdog);
    clearActiveClipTimer();
    audio.onended = null;
    audio.onerror = null;
    audio.onplay = null;
    audio.ontimeupdate = null;
    audio.onloadedmetadata = null;
    fn?.();
  };

  const applyInitialSeek = () => {
    if (seekApplied || settled || token !== playToken) return;
    try {
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      const target = dur > 0 ? Math.min(startSec, Math.max(0, dur - 0.1)) : startSec;
      audio.currentTime = target;
      seekApplied = true;
    } catch {
      // Wait for metadata / playing before seeking on mobile Safari
    }
  };

  const computeTotalDuration = (): number => {
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    if (endSec > startSec) {
      return dur > 0 ? Math.max(0, Math.min(endSec, dur) - startSec) : endSec - startSec;
    }
    return dur > 0 ? Math.max(0, dur - startSec) : 0;
  };

  const checkProgress = () => {
    if (settled || token !== playToken) return;
    const current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const total = computeTotalDuration();
    const elapsed = Math.max(0, current - startSec);
    callbacks.onProgress?.(total > 0 ? Math.min(elapsed, total) : elapsed, total);
    if (endSec > startSec && current >= endSec) {
      try {
        audio.pause();
      } catch {
        // Ignore pause errors
      }
      settle(callbacks.onEnd);
    }
  };

  ensurePlaybackAudioSession();
  audio.src = url;
  audio.muted = false;
  audio.volume = 1;
  audio.playbackRate = 1;

  audio.onloadedmetadata = () => {
    applyInitialSeek();
    checkProgress();
  };
  audio.ontimeupdate = checkProgress;
  audio.onended = () => {
    const total = computeTotalDuration();
    callbacks.onProgress?.(total, total);
    settle(callbacks.onEnd);
  };
  audio.onerror = () => {
    const mediaCode = audio.error?.code;
    const mediaMsg = audio.error?.message;
    const detail = describeNaturalPlaybackError(null, mediaCode);
    const err = Object.assign(new Error(mediaMsg ? `${detail} (${mediaMsg})` : detail), {mediaErrorCode: mediaCode});
    settle(() => callbacks.onError?.(err));
  };

  const onPlaying = () => {
    if (settled || token !== playToken) return;
    if (watchdog) clearTimeout(watchdog);
    applyInitialSeek();
    callbacks.onStart?.();
    checkProgress();
    clearActiveClipTimer();
    activeClipTimer = setInterval(checkProgress, 150);
  };

  const refused = (err: unknown) => {
    const name = err && typeof err === 'object' && 'name' in err ? String((err as {name: unknown}).name) : '';
    if (name === 'NotAllowedError') {
      settle(callbacks.onBlocked);
    } else {
      settle(() => callbacks.onError?.(err));
    }
  };

  watchdog = setTimeout(() => {
    if (settled || token !== playToken) return;
    try {
      audio.pause();
    } catch {
      // Ignore pause errors
    }
    settle(callbacks.onBlocked);
  }, limits.startTimeoutMs ?? 8000);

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
  blobArrayBuffers.clear();
  inFlightRequests.clear();
}

export function resetSharedAudioForTests(): void {
  stopNaturalAudio();
  sharedAudioEl = null;
}
