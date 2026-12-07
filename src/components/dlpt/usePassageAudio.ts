import {useCallback, useEffect, useRef, useState} from 'react';
import type {DlptAudioClip, TargetLanguage} from '../../types';
import {
  describeNaturalFetchError,
  describeNaturalPlaybackError,
  fetchNaturalSpeechAudio,
  installNaturalAudioUnlock,
  isNaturalSpeechAvailable,
  playBoundedAudioClip,
  playNaturalAudioBlob,
  primeNaturalAudioElement,
  stopNaturalAudio,
} from '../../services/ttsService';
import {
  type ChunkPlaybackResult,
  type PassageAudioStatus,
  type PassageAudioVoice,
  runPassageAudioPlayback,
  type SpeechSynthLike,
  speakWithDeviceVoice,
  type UtteranceLike,
} from '../../utils/dlptAudio';
import {playTone} from '../shared/audioTone';

export type {PassageAudioStatus};

export interface PassageAudioState {
  /** Passage whose audio this state describes. */
  passageId: string | null;
  status: PassageAudioStatus;
  /** 1-based play currently running (or last run). */
  playNumber: number;
  /** Completed plays per passage. */
  playsDone: Record<string, number>;
  /** Which audio source is playing or was heard last: real recording, Gemini natural voice, or device voice. */
  voice: PassageAudioVoice;
  error: string | null;
  /** Specific stage reason shown under an audio error (never contains keys or passage text). */
  errorDetails: string | null;
  elapsedSec: number;
  durationSec: number;
}

interface PlayRequest {
  passageId: string;
  text: string;
  language: TargetLanguage;
  dialect: string;
  /** Plays in a row for one press (Test-like: 2, with a tone between). */
  times: number;
  tone: boolean;
  /** Use Gemini's natural voice when it is available (else the device voice). */
  natural: boolean;
  /** Authentic bounded recording (broadcast feed or shared unit bank) when available. */
  audioClip?: DlptAudioClip;
  onFinished?: () => void;
}

/** Triggers mobile voice loading and clears a paused queue synchronously inside a user tap. */
function primeDeviceSpeechSynthesis(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const synth = window.speechSynthesis;
    synth.getVoices();
    if (synth.paused) synth.resume();
  } catch {
    // Ignore speechSynthesis priming failures
  }
}

/**
 * Plays a passage's text aloud: Gemini's natural voice through /api/tts/speak (server circuit breaker and client
 * back-off apply), falling back immediately to the device voice when natural voice is unavailable or fails.
 * One press plays the passage `times` times in a row. A play counts only when it reaches the end; if the browser
 * blocks audio, the learner taps to continue.
 */
export function usePassageAudio(initialPlaysDone?: Record<string, number>) {
  const [state, setState] = useState<PassageAudioState>(() => ({
    passageId: null,
    status: 'idle',
    playNumber: 0,
    playsDone: initialPlaysDone ? {...initialPlaysDone} : {},
    voice: null,
    error: null,
    errorDetails: null,
    elapsedSec: 0,
    durationSec: 0,
  }));
  const runRef = useRef(0);
  const resumeRef = useRef<(() => void) | null>(null);
  const playsDoneRef = useRef<Record<string, number>>(initialPlaysDone ? {...initialPlaysDone} : {});

  const stop = useCallback(() => {
    runRef.current += 1;
    resumeRef.current = null;
    stopNaturalAudio();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    setState((prev) => ({...prev, status: 'idle', error: null, errorDetails: null, elapsedSec: 0}));
  }, []);

  const clearError = useCallback(() => {
    setState((prev) => (prev.status === 'error' ? {...prev, status: 'idle', error: null, errorDetails: null} : prev));
  }, []);

  useEffect(() => {
    installNaturalAudioUnlock();
    return () => {
      runRef.current += 1;
      stopNaturalAudio();
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    };
  }, []);

  const play = useCallback((req: PlayRequest) => {
    const run = ++runRef.current;
    const alive = () => runRef.current === run;
    // Synchronously unlock both AudioContext + HTMLAudioElement and trigger voice loading inside the tap.
    primeNaturalAudioElement();
    primeDeviceSpeechSynthesis();

    const hasDeviceVoice =
      typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
    const baseDone = playsDoneRef.current[req.passageId] ?? 0;

    setState((prev) => ({
      ...prev,
      passageId: req.passageId,
      status: 'loading',
      playNumber: baseDone + 1,
      voice: req.audioClip ? 'real' : null,
      error: null,
      errorDetails: null,
      elapsedSec: 0,
      durationSec:
        req.audioClip && req.audioClip.endSec > req.audioClip.startSec
          ? req.audioClip.endSec - req.audioClip.startSec
          : (req.audioClip?.durationSec ?? 0),
    }));

    const logError = (stage: string, info: Record<string, unknown>) => {
      console.error(`[DLPT audio] ${stage}`, info);
    };

    const playNatural = (url: string): Promise<ChunkPlaybackResult> =>
      new Promise((resolve) => {
        playNaturalAudioBlob(url, 1, {
          onEnd: () => resolve({outcome: 'ended'}),
          onBlocked: () => resolve({outcome: 'blocked', detail: 'playback blocked by the browser'}),
          onError: (err) => {
            const mediaCode =
              err && typeof err === 'object' && 'mediaErrorCode' in err
                ? Number((err as {mediaErrorCode?: unknown}).mediaErrorCode)
                : undefined;
            resolve({
              outcome: 'error',
              detail: describeNaturalPlaybackError(err, Number.isFinite(mediaCode) ? mediaCode : undefined),
            });
          },
        });
      });

    const playAudioClip = (
      clip: DlptAudioClip,
      onProgress: (elapsedSec: number, durationSec: number) => void
    ): Promise<ChunkPlaybackResult> =>
      new Promise((resolve) => {
        playBoundedAudioClip(
          clip.url,
          {startSec: clip.startSec, endSec: clip.endSec},
          {
            onProgress,
            onEnd: () => resolve({outcome: 'ended'}),
            onBlocked: () => resolve({outcome: 'blocked', detail: 'playback blocked by the browser'}),
            onError: (err) => {
              const mediaCode =
                err && typeof err === 'object' && 'mediaErrorCode' in err
                  ? Number((err as {mediaErrorCode?: unknown}).mediaErrorCode)
                  : undefined;
              resolve({
                outcome: 'error',
                detail: describeNaturalPlaybackError(err, Number.isFinite(mediaCode) ? mediaCode : undefined),
              });
            },
          }
        );
      });

    const speakDevice = (text: string, lang: string): Promise<ChunkPlaybackResult> => {
      if (!hasDeviceVoice) {
        return Promise.resolve({outcome: 'error', detail: 'device voice is not supported in this browser'});
      }
      const synth = window.speechSynthesis as unknown as SpeechSynthLike;
      return speakWithDeviceVoice(
        synth,
        (chunkText) => new SpeechSynthesisUtterance(chunkText) as unknown as UtteranceLike,
        text,
        lang,
        req.language,
        alive,
        {onLogError: logError}
      );
    };

    void runPassageAudioPlayback(
      {
        passageId: req.passageId,
        text: req.text,
        language: req.language,
        dialect: req.dialect,
        times: req.times,
        tone: req.tone,
        natural: req.natural,
        baseDone,
        audioClip: req.audioClip,
        onFinished: req.onFinished,
      },
      {
        alive,
        isNaturalAvailable: () => isNaturalSpeechAvailable(),
        isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
        hasDeviceVoice,
        fetchNatural: (text, lang) =>
          fetchNaturalSpeechAudio({
            text,
            lang,
            language: req.language,
            dialect: req.dialect,
            persona: 'briefing',
          }),
        describeFetchError: describeNaturalFetchError,
        playNatural,
        playAudioClip,
        speakDevice,
        playTone,
        waitForResume: () =>
          new Promise<void>((resolve) => {
            resumeRef.current = resolve;
          }),
        onState: (patch) => {
          if (!alive()) return;
          setState((prev) => ({...prev, ...patch}));
        },
        onPlayCompleted: (completed) => {
          if (!alive()) return;
          playsDoneRef.current = {...playsDoneRef.current, [req.passageId]: completed};
          setState((prev) => ({
            ...prev,
            playsDone: {...playsDoneRef.current},
          }));
        },
        onLogError: logError,
      }
    );
  }, []);

  /** Continues after the browser blocked audio (call from a tap). */
  const resume = useCallback(() => {
    primeNaturalAudioElement();
    primeDeviceSpeechSynthesis();
    const r = resumeRef.current;
    resumeRef.current = null;
    r?.();
  }, []);

  return {state, play, stop, resume, clearError};
}

export type PassageAudio = ReturnType<typeof usePassageAudio>;
