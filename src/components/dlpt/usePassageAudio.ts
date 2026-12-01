import {useCallback, useEffect, useRef, useState} from 'react';
import type {TargetLanguage} from '../../types';
import {
  fetchNaturalSpeechAudio,
  installNaturalAudioUnlock,
  isNaturalSpeechAvailable,
  playNaturalAudioBlob,
  primeNaturalAudioElement,
  stopNaturalAudio,
} from '../../services/ttsService';
import {splitIntoSpeechChunks} from '../../utils/dlptSession';

export type PassageAudioStatus = 'idle' | 'loading' | 'playing' | 'tone' | 'blocked' | 'error';

export interface PassageAudioState {
  /** Passage whose audio this state describes. */
  passageId: string | null;
  status: PassageAudioStatus;
  /** 1-based play currently running (or last run). */
  playNumber: number;
  /** Completed plays per passage. */
  playsDone: Record<string, number>;
  /** Which voice was heard last: Gemini natural voice or the device's built-in voice. */
  voice: 'natural' | 'device' | null;
  error: string | null;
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
  onFinished?: () => void;
}

const LANG_TAGS: Record<TargetLanguage, string> = {es: 'es-ES', pt: 'pt-BR'};

function speechLang(language: TargetLanguage, dialect: string): string {
  if (language === 'pt') return dialect === 'eu_portuguese' ? 'pt-PT' : 'pt-BR';
  if (dialect === 'neutral_latam' || dialect === 'rioplatense' || dialect === 'caribbean') return 'es-419';
  if (dialect === 'colombian_andean') return 'es-CO';
  return LANG_TAGS[language];
}

/** The short tone the DLPT plays before a passage's second play. Silent pause where Web Audio is missing. */
function playTone(): Promise<void> {
  return new Promise((resolve) => {
    try {
      const Ctx =
        (window as unknown as {AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext})
          .AudioContext ?? (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
      if (!Ctx) {
        setTimeout(resolve, 600);
        return;
      }
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.15;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
      const done = () => {
        void ctx.close().catch(() => undefined);
        setTimeout(resolve, 400);
      };
      osc.onended = done;
      // Some browsers never fire `ended` on a suspended context.
      setTimeout(done, 900);
    } catch {
      setTimeout(resolve, 600);
    }
  });
}

/**
 * Plays a passage's text aloud: Gemini's natural voice through /api/tts/speak (server circuit breaker and client
 * back-off apply), falling back to the device voice per chunk. One press plays the passage `times` times in a row.
 * A play counts only when it reaches the end; if the browser blocks audio, the learner taps to continue.
 */
export function usePassageAudio() {
  const [state, setState] = useState<PassageAudioState>({
    passageId: null,
    status: 'idle',
    playNumber: 0,
    playsDone: {},
    voice: null,
    error: null,
  });
  const runRef = useRef(0);
  const resumeRef = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    runRef.current += 1;
    resumeRef.current = null;
    stopNaturalAudio();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    setState((prev) => ({...prev, status: prev.status === 'error' ? 'error' : 'idle'}));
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
    primeNaturalAudioElement(); // inside the tap, so phones allow the clip that follows
    const chunks = splitIntoSpeechChunks(req.text);
    const lang = speechLang(req.language, req.dialect);
    const hasDeviceVoice = typeof window !== 'undefined' && 'speechSynthesis' in window;
    setState((prev) => ({...prev, passageId: req.passageId, status: 'loading', playNumber: 1, error: null}));

    const fail = (message: string) => {
      if (!alive()) return;
      setState((prev) => ({...prev, status: 'error', error: message}));
    };

    /** Speaks one chunk with the device voice. Resolves true when it ends, false when blocked. */
    const speakDevice = (text: string): Promise<'ended' | 'blocked' | 'error'> =>
      new Promise((resolve) => {
        if (!hasDeviceVoice) {
          resolve('error');
          return;
        }
        const synth = window.speechSynthesis;
        synth.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = lang;
        const voice =
          synth.getVoices().find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ??
          synth.getVoices().find((v) => v.lang.toLowerCase().startsWith(req.language));
        if (voice) utterance.voice = voice;
        let started = false;
        let settled = false;
        const settle = (r: 'ended' | 'blocked' | 'error') => {
          if (settled) return;
          settled = true;
          resolve(r);
        };
        utterance.onstart = () => {
          started = true;
        };
        utterance.onend = () => settle('ended');
        utterance.onerror = (e) =>
          settle((e as SpeechSynthesisErrorEvent).error === 'not-allowed' ? 'blocked' : 'error');
        // A voice that never starts is treated as blocked (tap to continue).
        setTimeout(() => {
          if (!started && !synth.speaking) settle('blocked');
        }, 4000);
        // Some browsers never fire `end`: stop waiting after a generous estimate.
        setTimeout(() => settle('ended'), Math.max(10_000, text.length * 120));
        synth.speak(utterance);
      });

    const playNatural = (url: string): Promise<'ended' | 'blocked' | 'error'> =>
      new Promise((resolve) => {
        playNaturalAudioBlob(url, 1, {
          onEnd: () => resolve('ended'),
          onBlocked: () => resolve('blocked'),
          onError: () => resolve('error'),
        });
      });

    void (async () => {
      // Fetch every chunk first so the passage plays without gaps; any failure falls back to the device voice.
      let urls: (string | null)[] = chunks.map(() => null);
      if (req.natural && isNaturalSpeechAvailable() && navigator.onLine !== false) {
        urls = await Promise.all(
          chunks.map((text) =>
            fetchNaturalSpeechAudio({
              text,
              lang,
              language: req.language,
              dialect: req.dialect,
              persona: 'briefing',
            }).catch(() => null)
          )
        );
      }
      if (!alive()) return;
      if (urls.some((u) => u === null) && !hasDeviceVoice) {
        fail('Audio is not available on this device right now.');
        return;
      }

      for (let n = 1; n <= req.times; n++) {
        if (n > 1 && req.tone) {
          setState((prev) => ({...prev, status: 'tone', playNumber: n}));
          await playTone();
          if (!alive()) return;
        }
        setState((prev) => ({...prev, status: 'playing', playNumber: n}));
        for (let i = 0; i < chunks.length; i++) {
          let result: 'ended' | 'blocked' | 'error';
          let voice: 'natural' | 'device';
          const url = urls[i];
          if (url) {
            voice = 'natural';
            result = await playNatural(url);
            if (result === 'error') {
              voice = 'device';
              result = await speakDevice(chunks[i]);
            }
          } else {
            voice = 'device';
            result = await speakDevice(chunks[i]);
          }
          if (!alive()) return;
          if (result === 'blocked') {
            // Wait for a tap, then replay this chunk; the play is still in progress.
            await new Promise<void>((resolve) => {
              resumeRef.current = resolve;
              setState((prev) => ({...prev, status: 'blocked'}));
            });
            if (!alive()) return;
            setState((prev) => ({...prev, status: 'playing'}));
            i -= 1;
            continue;
          }
          if (result === 'error') {
            fail('The audio could not play on this device.');
            return;
          }
          setState((prev) => ({...prev, voice}));
        }
        setState((prev) => ({
          ...prev,
          playsDone: {...prev.playsDone, [req.passageId]: (prev.playsDone[req.passageId] ?? 0) + 1},
        }));
      }
      if (!alive()) return;
      setState((prev) => ({...prev, status: 'idle'}));
      req.onFinished?.();
    })();
  }, []);

  /** Continues after the browser blocked audio (call from a tap). */
  const resume = useCallback(() => {
    primeNaturalAudioElement();
    const r = resumeRef.current;
    resumeRef.current = null;
    r?.();
  }, []);

  return {state, play, stop, resume};
}

export type PassageAudio = ReturnType<typeof usePassageAudio>;
