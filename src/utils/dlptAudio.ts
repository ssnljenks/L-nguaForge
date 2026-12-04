import type {DlptAudioClip, TargetLanguage} from '../types.ts';
import {speechLangFor} from './dlptPassage.ts';
import {splitIntoSpeechChunks} from './dlptSession.ts';

export type PassageAudioStatus = 'idle' | 'loading' | 'playing' | 'tone' | 'blocked' | 'error';

export type PassageAudioVoice = 'real' | 'natural' | 'device' | null;

export interface PassageAudioStateUpdate {
  status: PassageAudioStatus;
  playNumber: number;
  voice: PassageAudioVoice;
  error: string | null;
  errorDetails: string | null;
  elapsedSec?: number;
  durationSec?: number;
}

export function formatClipClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export type ChunkPlaybackResult =
  | {outcome: 'ended'}
  | {outcome: 'blocked'; detail: string}
  | {outcome: 'error'; detail: string; code?: string};

export interface DeviceVoiceLike {
  lang: string;
  localService?: boolean;
  name?: string;
}

export interface UtteranceLike {
  lang: string;
  voice?: unknown;
  onstart: ((e?: unknown) => void) | null;
  onend: ((e?: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

export interface SpeechSynthLike {
  speaking?: boolean;
  pending?: boolean;
  paused?: boolean;
  onvoiceschanged?: ((e?: unknown) => void) | null;
  getVoices: () => readonly DeviceVoiceLike[];
  cancel: () => void;
  resume?: () => void;
  speak: (utterance: UtteranceLike) => void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

/** Max characters per natural TTS chunk (under the server's 1,200-char limit). */
export const NATURAL_SPEECH_CHUNK_MAX_CHARS = 1100;

/**
 * Max characters per browser speechSynthesis utterance.
 * Android Chrome's TTS engine frequently throws `synthesis-failed` on long passages (> ~300-400 chars).
 */
export const DEVICE_SPEECH_CHUNK_MAX_CHARS = 220;

/** Normalizes BCP 47 tags across Android (`es_MX`) and standard (`es-MX`) formats. */
export function normalizeBcp47(tag: string): string {
  return tag.trim().toLowerCase().replace(/_/g, '-');
}

export function languageDisplayName(language: TargetLanguage): string {
  return language === 'pt' ? 'Portuguese' : 'Spanish';
}

/**
 * Resolves the dialect used to read a DLPT listening passage: honors the learner's chosen dialect
 * (e.g. `mexican` -> `es-MX`) when the passage itself is generic/neutral LatAm, while preserving
 * explicitly regional passages (e.g. Rioplatense or Castilian).
 */
export function resolvePassageDialect(passageDialect: string | undefined, learnerDialect?: string): string {
  const raw = passageDialect?.trim() ?? '';
  const learner = learnerDialect?.trim() ?? '';
  if (learner && (!raw || raw === 'neutral_latam' || raw === 'neutral')) {
    return learner;
  }
  return raw || learner || 'neutral_latam';
}

/**
 * Selects the best installed speechSynthesis voice for a passage:
 * 1) Exact dialect match (`es-MX`, normalizing `es_MX`) with `localService: true` (works offline & behind VPN)
 * 2) Exact dialect match (any)
 * 3) Same base language (`es` / `es-*`) with `localService: true`
 * 4) Same base language (any)
 * Returns `null` when no voice for that language exists in `voices`.
 */
export function pickDeviceVoice<T extends DeviceVoiceLike>(
  voices: readonly T[],
  preferredLang: string,
  language: TargetLanguage
): T | null {
  if (voices.length === 0) return null;
  const preferred = normalizeBcp47(preferredLang);
  const base = language.toLowerCase();
  const isExact = (v: T) => normalizeBcp47(v.lang) === preferred;
  const isBase = (v: T) => {
    const norm = normalizeBcp47(v.lang);
    return norm === base || norm.startsWith(`${base}-`);
  };

  return (
    voices.find((v) => isExact(v) && v.localService === true) ??
    voices.find((v) => isExact(v)) ??
    voices.find((v) => isBase(v) && v.localService === true) ??
    voices.find((v) => isBase(v)) ??
    null
  );
}

function safeGetVoices(synth: SpeechSynthLike): DeviceVoiceLike[] {
  try {
    return Array.from(synth.getVoices() ?? []);
  } catch {
    return [];
  }
}

/**
 * Waits briefly for mobile browsers (especially Chrome on Android) that populate `speechSynthesis.getVoices()`
 * asynchronously after the first call. Returns immediately when voices are already present.
 */
export function waitForDeviceVoices(synth: SpeechSynthLike, timeoutMs = 350): Promise<DeviceVoiceLike[]> {
  const initial = safeGetVoices(synth);
  if (initial.length > 0 || timeoutMs <= 0) return Promise.resolve(initial);

  return new Promise((resolve) => {
    let settled = false;
    let pollTimer: ReturnType<typeof setInterval> | undefined;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const prevOnVoicesChanged = synth.onvoiceschanged;

    const cleanup = () => {
      if (pollTimer) clearInterval(pollTimer);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      try {
        synth.removeEventListener?.('voiceschanged', onChanged);
      } catch {
        // Ignore cleanup failures
      }
      if (synth.onvoiceschanged === onChanged) {
        synth.onvoiceschanged = prevOnVoicesChanged ?? null;
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(safeGetVoices(synth));
    };

    const onChanged = () => {
      if (safeGetVoices(synth).length > 0) finish();
    };

    try {
      synth.addEventListener?.('voiceschanged', onChanged);
    } catch {
      // Fallback to property handler + polling
    }
    if (!synth.addEventListener) {
      synth.onvoiceschanged = onChanged;
    }

    pollTimer = setInterval(onChanged, 50);
    deadlineTimer = setTimeout(finish, timeoutMs);
  });
}

/**
 * Maps a `SpeechSynthesisErrorEvent.error` code to a short, safe stage description.
 * Never includes API keys or passage text.
 */
export function describeDeviceSpeechError(code: string | undefined, language: TargetLanguage): string {
  const langName = languageDisplayName(language);
  const normalized = (code ?? '').trim().toLowerCase();
  if (
    normalized === 'language-unavailable' ||
    normalized === 'voice-unavailable' ||
    normalized === 'synthesis-unavailable'
  ) {
    return `no ${langName} voice found on this device`;
  }
  if (normalized === 'not-allowed' || normalized === 'interrupted' || normalized === 'canceled') {
    return 'playback blocked by the browser';
  }
  if (normalized === 'network') {
    return 'device voice unavailable offline or behind VPN';
  }
  if (normalized === 'audio-busy' || normalized === 'audio-hardware') {
    return 'device audio output is busy or unavailable';
  }
  if (!normalized) {
    return 'device voice failed';
  }
  return `device voice failed (${normalized})`;
}

/** Joins stage details into one concise line for the Details footer without duplicates or secrets. */
export function formatAudioFailureDetails(naturalDetail: string | null, deviceDetail: string | null): string {
  const parts: string[] = [];
  for (const item of [naturalDetail, deviceDetail]) {
    const clean = item?.trim();
    if (clean && !parts.includes(clean)) parts.push(clean);
  }
  return parts.length > 0 ? parts.join('; ') : 'audio playback failed';
}

export interface DeviceSpeechOptions {
  voiceWaitMs?: number;
  cancelDelayMs?: number;
  startTimeoutMs?: number;
  maxChunkChars?: number;
  onLogError?: (stage: string, info: Record<string, unknown>) => void;
}

function delay(ms: number): Promise<void> {
  return ms <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Speaks a passage chunk using the browser's `speechSynthesis`:
 * - Waits for late-loading Android voices (`voiceschanged`)
 * - Prefers dialect-matched local voices (`es-MX` / `es_MX`, then any `es-*`)
 * - Fails cleanly with "no Spanish/Portuguese voice found on this device" if voices loaded without a match
 * - Splits long text into short utterances (<= 220 chars) so Android TTS engines don't throw `synthesis-failed`
 * - Avoids calling `cancel()` unconditionally right before `speak()` (prevents Chrome Android cancel race)
 */
export async function speakWithDeviceVoice(
  synth: SpeechSynthLike,
  createUtterance: (text: string) => UtteranceLike,
  text: string,
  preferredLang: string,
  language: TargetLanguage,
  alive: () => boolean,
  options: DeviceSpeechOptions = {}
): Promise<ChunkPlaybackResult> {
  const voices = await waitForDeviceVoices(synth, options.voiceWaitMs ?? 350);
  if (!alive()) return {outcome: 'ended'};

  const picked = pickDeviceVoice(voices, preferredLang, language);
  if (voices.length > 0 && !picked) {
    const detail = `no ${languageDisplayName(language)} voice found on this device`;
    options.onLogError?.('device_voice_missing', {
      language,
      preferredLang,
      installedVoiceCount: voices.length,
    });
    return {outcome: 'error', detail, code: 'language-unavailable'};
  }

  // Only cancel if speechSynthesis is actively speaking or queued; unconditional cancel() right before speak()
  // triggers spurious `canceled` / `synthesis-failed` errors on Chrome for Android.
  if (synth.speaking || synth.pending) {
    try {
      synth.cancel();
    } catch {
      // Ignore cancel errors
    }
    await delay(options.cancelDelayMs ?? 30);
    if (!alive()) return {outcome: 'ended'};
  }
  if (synth.paused) {
    try {
      synth.resume?.();
    } catch {
      // Ignore resume errors
    }
  }

  const subChunks = splitIntoSpeechChunks(text, options.maxChunkChars ?? DEVICE_SPEECH_CHUNK_MAX_CHARS);
  const startTimeoutMs = options.startTimeoutMs ?? 4000;

  for (const subChunk of subChunks) {
    if (!alive()) return {outcome: 'ended'};
    const subResult = await new Promise<ChunkPlaybackResult>((resolve) => {
      let utterance: UtteranceLike;
      try {
        utterance = createUtterance(subChunk);
      } catch (err) {
        const detail = 'device voice failed';
        options.onLogError?.('device_utterance_init_failed', {
          language,
          preferredLang,
          errorName: err instanceof Error ? err.name : 'unknown',
        });
        resolve({outcome: 'error', detail});
        return;
      }

      utterance.lang = preferredLang;
      if (picked) utterance.voice = picked;

      let started = false;
      let settled = false;
      let startTimer: ReturnType<typeof setTimeout> | undefined;
      let endTimer: ReturnType<typeof setTimeout> | undefined;

      const settle = (res: ChunkPlaybackResult) => {
        if (settled) return;
        settled = true;
        if (startTimer) clearTimeout(startTimer);
        if (endTimer) clearTimeout(endTimer);
        utterance.onstart = null;
        utterance.onend = null;
        utterance.onerror = null;
        resolve(res);
      };

      utterance.onstart = () => {
        started = true;
        if (startTimer) {
          clearTimeout(startTimer);
          startTimer = undefined;
        }
      };

      utterance.onend = () => settle({outcome: 'ended'});

      utterance.onerror = (e) => {
        if (!alive()) {
          settle({outcome: 'ended'});
          return;
        }
        const code =
          e && typeof e === 'object' && 'error' in e ? String((e as {error?: unknown}).error ?? '') : '';
        const normalized = code.trim().toLowerCase();
        if (normalized === 'not-allowed' || normalized === 'interrupted' || normalized === 'canceled') {
          settle({outcome: 'blocked', detail: 'playback blocked by the browser'});
          return;
        }
        const detail = describeDeviceSpeechError(normalized, language);
        options.onLogError?.('device_speech_error', {
          code: normalized || 'unknown',
          language,
          preferredLang,
          voiceName: picked?.name ?? 'system-default',
          localService: picked?.localService ?? null,
        });
        settle({outcome: 'error', detail, code: normalized || undefined});
      };

      // A voice that never starts is treated as blocked (tap to continue).
      startTimer = setTimeout(() => {
        if (!started && !synth.speaking) {
          settle({outcome: 'blocked', detail: 'playback blocked by the browser'});
        }
      }, startTimeoutMs);

      // Some browsers never fire `end`: stop waiting after a generous estimate.
      endTimer = setTimeout(() => settle({outcome: 'ended'}), Math.max(10_000, subChunk.length * 140));

      try {
        synth.speak(utterance);
      } catch (err) {
        options.onLogError?.('device_speak_throw', {
          language,
          preferredLang,
          errorName: err instanceof Error ? err.name : 'unknown',
        });
        settle({outcome: 'error', detail: 'device voice failed'});
      }
    });

    if (subResult.outcome !== 'ended') {
      return subResult;
    }
  }

  return {outcome: 'ended'};
}

export interface PassageAudioRunRequest {
  passageId: string;
  text: string;
  language: TargetLanguage;
  dialect: string;
  times: number;
  tone: boolean;
  natural: boolean;
  baseDone: number;
  /** Present when this Listening passage has an authentic recorded clip instead of synthesized TTS. */
  audioClip?: DlptAudioClip;
  onFinished?: () => void;
}

export interface PassageAudioDeps {
  alive: () => boolean;
  isNaturalAvailable: () => boolean;
  isOnline: () => boolean;
  hasDeviceVoice: boolean;
  fetchNatural: (chunkText: string, lang: string) => Promise<string>;
  describeFetchError: (err: unknown) => string;
  playNatural: (url: string) => Promise<ChunkPlaybackResult>;
  playAudioClip?: (
    clip: DlptAudioClip,
    onProgress: (elapsedSec: number, durationSec: number) => void
  ) => Promise<ChunkPlaybackResult>;
  speakDevice: (chunkText: string, lang: string) => Promise<ChunkPlaybackResult>;
  playTone: () => Promise<void>;
  waitForResume: () => Promise<void>;
  onState: (patch: Partial<PassageAudioStateUpdate>) => void;
  onPlayCompleted: (completedCount: number) => void;
  onLogError?: (stage: string, info: Record<string, unknown>) => void;
}

/**
 * Orchestrates DLPT listening audio playback:
 * 0) If `req.audioClip` is present, streams the authentic bounded recording directly (zero TTS calls),
 *    preserving Test-like 2-play + tone rules and reporting live elapsed/total clip time.
 * 1) Otherwise fetches Gemini natural voice chunks if enabled, online, and not backed off.
 * 2) If natural voice is unavailable, fails to fetch, or fails to decode/play, falls back immediately to the
 *    device voice with `voice: 'device'` (no error banner while device voice works).
 * 3) Pauses cleanly in `'blocked'` state with tap-to-continue when autoplay is refused.
 * 4) Emits `'error'` with a concise, safe `errorDetails` line ONLY when playback fails.
 */
export async function runPassageAudioPlayback(
  req: PassageAudioRunRequest,
  deps: PassageAudioDeps
): Promise<void> {
  if (req.audioClip && deps.playAudioClip) {
    const clip = req.audioClip;
    const initialDuration =
      clip.endSec > clip.startSec ? clip.endSec - clip.startSec : (clip.durationSec ?? 0);

    for (let n = 1; n <= req.times; n++) {
      const currentPlayNumber = req.baseDone + n;
      if (n > 1 && req.tone) {
        deps.onState({status: 'tone', playNumber: currentPlayNumber, voice: 'real'});
        await deps.playTone();
        if (!deps.alive()) return;
      }

      for (;;) {
        deps.onState({
          status: 'playing',
          playNumber: currentPlayNumber,
          voice: 'real',
          error: null,
          errorDetails: null,
          elapsedSec: 0,
          durationSec: initialDuration,
        });

        const result = await deps.playAudioClip(clip, (elapsedSec, durationSec) => {
          if (!deps.alive()) return;
          deps.onState({voice: 'real', elapsedSec, durationSec});
        });
        if (!deps.alive()) return;

        if (result.outcome === 'blocked') {
          deps.onState({status: 'blocked', voice: 'real', errorDetails: result.detail});
          await deps.waitForResume();
          if (!deps.alive()) return;
          continue;
        }

        if (result.outcome === 'error') {
          deps.onLogError?.('real_audio_playback_failed', {
            passageId: req.passageId,
            origin: clip.origin,
            language: req.language,
            detail: result.detail,
          });
          deps.onState({
            status: 'error',
            voice: 'real',
            error: 'The real audio recording could not play on this device.',
            errorDetails: result.detail,
          });
          return;
        }

        break;
      }

      deps.onPlayCompleted(req.baseDone + n);
    }

    if (!deps.alive()) return;
    deps.onState({status: 'idle', error: null, errorDetails: null});
    req.onFinished?.();
    return;
  }

  const chunks = splitIntoSpeechChunks(req.text, NATURAL_SPEECH_CHUNK_MAX_CHARS);
  const lang = speechLangFor(req.language, req.dialect);

  let naturalDetail: string | null = null;
  let urls: (string | null)[] = chunks.map(() => null);

  if (req.natural) {
    if (!deps.isOnline()) {
      naturalDetail = 'offline (natural voice unavailable)';
    } else if (!deps.isNaturalAvailable()) {
      naturalDetail = 'natural voice unavailable';
    } else {
      urls = await Promise.all(
        chunks.map((text, idx) =>
          deps.fetchNatural(text, lang).catch((err: unknown) => {
            const detail = deps.describeFetchError(err);
            if (!naturalDetail) naturalDetail = detail;
            deps.onLogError?.('natural_fetch_failed', {
              passageId: req.passageId,
              chunkIndex: idx,
              language: req.language,
              dialect: req.dialect,
              detail,
              errorName: err instanceof Error ? err.name : 'unknown',
              status:
                err && typeof err === 'object' && 'status' in err ? (err as {status?: unknown}).status : undefined,
              code: err && typeof err === 'object' && 'code' in err ? (err as {code?: unknown}).code : undefined,
            });
            return null;
          })
        )
      );
    }
  }

  if (!deps.alive()) return;

  if (urls.some((u) => u === null) && !deps.hasDeviceVoice) {
    const details = formatAudioFailureDetails(naturalDetail, 'device voice is not supported in this browser');
    deps.onLogError?.('device_voice_unsupported', {
      passageId: req.passageId,
      language: req.language,
      dialect: req.dialect,
      details,
    });
    deps.onState({
      status: 'error',
      error: 'Audio is not available on this device right now.',
      errorDetails: details,
    });
    return;
  }

  const allDevice = urls.every((u) => u === null);
  if (allDevice) {
    deps.onState({voice: 'device'});
  }

  for (let n = 1; n <= req.times; n++) {
    const currentPlayNumber = req.baseDone + n;
    if (n > 1 && req.tone) {
      deps.onState({status: 'tone', playNumber: currentPlayNumber});
      await deps.playTone();
      if (!deps.alive()) return;
    }

    deps.onState({
      status: 'playing',
      playNumber: currentPlayNumber,
      error: null,
      errorDetails: null,
      ...(allDevice ? {voice: 'device' as const} : {}),
    });

    for (let i = 0; i < chunks.length; i++) {
      let result: ChunkPlaybackResult;
      const url = urls[i];

      if (url) {
        deps.onState({voice: 'natural'});
        result = await deps.playNatural(url);
        if (!deps.alive()) return;
        if (result.outcome === 'error') {
          naturalDetail = result.detail;
          urls[i] = null;
          deps.onLogError?.('natural_playback_failed', {
            passageId: req.passageId,
            chunkIndex: i,
            language: req.language,
            dialect: req.dialect,
            detail: result.detail,
          });
          deps.onState({voice: 'device'});
          result = await deps.speakDevice(chunks[i], lang);
        }
      } else {
        deps.onState({voice: 'device'});
        result = await deps.speakDevice(chunks[i], lang);
      }

      if (!deps.alive()) return;

      if (result.outcome === 'blocked') {
        deps.onState({status: 'blocked', errorDetails: result.detail});
        await deps.waitForResume();
        if (!deps.alive()) return;
        deps.onState({status: 'playing', errorDetails: null});
        i -= 1;
        continue;
      }

      if (result.outcome === 'error') {
        const details = formatAudioFailureDetails(naturalDetail, result.detail);
        deps.onLogError?.('passage_audio_failed', {
          passageId: req.passageId,
          language: req.language,
          dialect: req.dialect,
          details,
        });
        deps.onState({
          status: 'error',
          error: 'The audio could not play on this device.',
          errorDetails: details,
        });
        return;
      }
    }

    deps.onPlayCompleted(req.baseDone + n);
  }

  if (!deps.alive()) return;
  deps.onState({status: 'idle', error: null, errorDetails: null});
  req.onFinished?.();
}
