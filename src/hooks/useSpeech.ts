import {useCallback, useEffect, useRef, useState} from 'react';
import {
  describeMicError,
  describeSpeechRecognitionError,
  getBrowserEnv,
  pickRecorderMimeType,
} from '../audio/capabilities';
import {reportClientError, reportClientEvent} from '../services/errorReporter';
import {
  fetchNaturalSpeechAudio,
  installNaturalAudioUnlock,
  isNaturalSpeechAvailable,
  pauseNaturalAudio,
  playNaturalAudioBlob,
  resumeNaturalAudio,
  setNaturalPlaybackRate,
  stopNaturalAudio,
  type TtsPersona,
} from '../services/ttsService';
import type {GeminiLiveVoice, TargetLanguage} from '../types';

interface BrowserSpeechRecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [altIndex: number]: {transcript: string};
    };
  };
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: {error: string}) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

// iOS Safari only lets speechSynthesis speak after a speak() made during a tap. The examiner's lines arrive
// after a network request, outside any tap, so the first tap anywhere "unlocks" speech with a silent utterance.
let speechUnlockInstalled = false;
function installSpeechUnlock(): void {
  if (speechUnlockInstalled || typeof document === 'undefined' || !('speechSynthesis' in window)) return;
  speechUnlockInstalled = true;
  const events = ['touchend', 'click', 'keydown'] as const;
  const unlock = () => {
    for (const name of events) document.removeEventListener(name, unlock, true);
    try {
      const silent = new SpeechSynthesisUtterance('');
      silent.volume = 0;
      window.speechSynthesis.speak(silent);
    } catch {
      // Speech is optional; the tap-to-hear fallback covers a browser that refuses.
    }
  };
  for (const name of events) document.addEventListener(name, unlock, {capture: true});
}

/** How long to wait for an utterance to begin before deciding the browser blocked it. */
const SPEECH_START_TIMEOUT_MS = 3000;
/** Upper bound for one utterance: some browsers never fire `end`, which would stall a call waiting on it. */
export function estimateSpeechTimeoutMs(text: string, rate: number): number {
  const charsPerSecond = 12 * Math.max(0.5, rate);
  return Math.max(8000, Math.round((text.length / charsPerSecond) * 1000) + 4000);
}

export interface SpeakOptions {
  lang: string;
  rate?: number;
  voiceURI?: string;
  /** When true, synthesize natural neural speech via /api/tts/speak (with client+server caching & browser fallback). */
  natural?: boolean;
  liveVoice?: GeminiLiveVoice;
  language?: TargetLanguage;
  dialect?: string;
  persona?: TtsPersona;
  onEnd?: () => void;
}

/** Whether this browser has speech recognition at all (it may still fail at runtime). */
export function isSpeechRecognitionSupported(): boolean {
  return Boolean(getSpeechRecognitionCtor());
}

export function useSpeechSynthesis() {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [browserTtsSupported] = useState(() => typeof window !== 'undefined' && 'speechSynthesis' in window);
  const [naturalAudioSupported] = useState(() => typeof window !== 'undefined' && typeof Audio !== 'undefined');
  const supported = browserTtsSupported || naturalAudioSupported;
  // Set when the browser refused to speak (autoplay policy, silent failure): the UI offers "tap to hear".
  const [blockedText, setBlockedText] = useState<string | null>(null);
  const blockedOptionsRef = useRef<SpeakOptions | null>(null);
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeEngineRef = useRef<'none' | 'natural' | 'browser'>('none');
  const activeSpeechRef = useRef<{text: string; options: SpeakOptions; seq: number} | null>(null);
  const naturalSafetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimers = useCallback(() => {
    for (const t of timersRef.current) clearTimeout(t);
    timersRef.current.clear();
    if (naturalSafetyTimerRef.current) {
      clearTimeout(naturalSafetyTimerRef.current);
      naturalSafetyTimerRef.current = null;
    }
  }, []);

  const clearNaturalSafety = useCallback(() => {
    if (naturalSafetyTimerRef.current) {
      clearTimeout(naturalSafetyTimerRef.current);
      timersRef.current.delete(naturalSafetyTimerRef.current);
      naturalSafetyTimerRef.current = null;
    }
  }, []);

  const armNaturalSafety = useCallback(
    (safeText: string, options: SpeakOptions, seq: number) => {
      clearNaturalSafety();
      const timer = setTimeout(
        () => {
          if (requestSeqRef.current !== seq) return;
          stopNaturalAudio();
          activeEngineRef.current = 'none';
          activeSpeechRef.current = null;
          setIsLoading(false);
          setIsPaused(false);
          setIsSpeaking(false);
          options.onEnd?.();
        },
        Math.max(15_000, estimateSpeechTimeoutMs(safeText, options.rate ?? 1.0) + 6000)
      );
      naturalSafetyTimerRef.current = timer;
      timersRef.current.add(timer);
    },
    [clearNaturalSafety]
  );

  const stop = useCallback(() => {
    requestSeqRef.current += 1;
    activeEngineRef.current = 'none';
    activeSpeechRef.current = null;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    clearTimers();
    stopNaturalAudio();
    if (browserTtsSupported) {
      window.speechSynthesis.cancel();
    }
    setIsLoading(false);
    setIsPaused(false);
    setIsSpeaking(false);
  }, [browserTtsSupported, clearTimers]);

  useEffect(() => {
    if (naturalAudioSupported) {
      installNaturalAudioUnlock();
    }
    if (browserTtsSupported) {
      installSpeechUnlock();
      const loadVoices = () => {
        const list = window.speechSynthesis.getVoices();
        if (list.length > 0) setVoices(list);
      };
      loadVoices();
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
    return () => {
      if (browserTtsSupported) {
        window.speechSynthesis.onvoiceschanged = null;
      }
      stop();
    };
  }, [browserTtsSupported, naturalAudioSupported, stop]);

  const speakWithBrowserSynthesis = useCallback(
    (safeText: string, options: SpeakOptions, seq: number) => {
      if (requestSeqRef.current !== seq) return;
      if (!browserTtsSupported) {
        activeEngineRef.current = 'none';
        activeSpeechRef.current = null;
        setIsLoading(false);
        setIsPaused(false);
        setIsSpeaking(false);
        options.onEnd?.();
        return;
      }

      activeEngineRef.current = 'browser';
      activeSpeechRef.current = {text: safeText, options: {...options}, seq};
      setIsLoading(false);
      setIsPaused(false);
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(safeText);
      utterance.lang = options.lang;
      utterance.rate = options.rate ?? 1.0;

      const available = window.speechSynthesis.getVoices();
      const chosen =
        (options.voiceURI ? available.find((v) => v.voiceURI === options.voiceURI) : undefined) ??
        available.find((v) => v.lang.toLowerCase() === options.lang.toLowerCase()) ??
        available.find((v) => v.lang.toLowerCase().startsWith(options.lang.slice(0, 2).toLowerCase()));

      if (chosen) utterance.voice = chosen;

      let started = false;
      let finished = false;
      const pending = new Set<ReturnType<typeof setTimeout>>();
      const later = (fn: () => void, ms: number) => {
        const t = setTimeout(fn, ms);
        pending.add(t);
        timersRef.current.add(t);
      };
      const finish = () => {
        if (finished || requestSeqRef.current !== seq) return;
        finished = true;
        for (const t of pending) {
          clearTimeout(t);
          timersRef.current.delete(t);
        }
        activeEngineRef.current = 'none';
        activeSpeechRef.current = null;
        setIsPaused(false);
        setIsSpeaking(false);
        options.onEnd?.();
      };
      const markBlocked = () => {
        if (requestSeqRef.current !== seq) return;
        // The call flow must not wait on audio that will never play: carry on (finish) and offer tap-to-hear.
        blockedOptionsRef.current = {...options, onEnd: undefined};
        setBlockedText(safeText);
        reportClientEvent('audio', 'speech synthesis blocked or silent');
      };

      utterance.onstart = () => {
        if (requestSeqRef.current !== seq) return;
        started = true;
        setIsSpeaking(true);
        // Some browsers never fire `end`; stop waiting after a generous estimate of the utterance length.
        later(
          () => {
            if (window.speechSynthesis.paused) return;
            window.speechSynthesis.cancel();
            finish();
          },
          estimateSpeechTimeoutMs(safeText, utterance.rate)
        );
      };
      utterance.onend = finish;
      utterance.onerror = (event) => {
        const code = (event as SpeechSynthesisErrorEvent).error;
        if (code === 'not-allowed') markBlocked();
        finish();
      };
      later(() => {
        if (requestSeqRef.current !== seq || started || window.speechSynthesis.speaking) return;
        window.speechSynthesis.cancel();
        markBlocked();
        finish();
      }, SPEECH_START_TIMEOUT_MS);
      window.speechSynthesis.speak(utterance);
    },
    [browserTtsSupported]
  );

  const speak = useCallback(
    (text: string | undefined | null, options: SpeakOptions) => {
      const safeText = typeof text === 'string' ? text.trim() : '';
      stop();
      setBlockedText(null);
      if (!supported || !safeText) {
        options.onEnd?.();
        return;
      }

      const seq = requestSeqRef.current;
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      const shouldUseNatural =
        Boolean(options.natural) && naturalAudioSupported && isOnline && isNaturalSpeechAvailable();

      if (!shouldUseNatural) {
        speakWithBrowserSynthesis(safeText, options, seq);
        return;
      }

      activeEngineRef.current = 'natural';
      activeSpeechRef.current = {text: safeText, options: {...options}, seq};
      setIsSpeaking(true);
      setIsLoading(true);
      setIsPaused(false);
      const controller = new AbortController();
      abortControllerRef.current = controller;

      void fetchNaturalSpeechAudio({
        text: safeText,
        lang: options.lang,
        language: options.language,
        dialect: options.dialect,
        voiceName: options.liveVoice,
        persona: options.persona,
        signal: controller.signal,
      })
        .then((blobUrl) => {
          if (requestSeqRef.current !== seq) return;
          setIsLoading(false);
          const currentRate = activeSpeechRef.current?.options.rate ?? options.rate;
          armNaturalSafety(safeText, {...options, rate: currentRate}, seq);

          playNaturalAudioBlob(blobUrl, currentRate, {
            onStart: () => {
              if (requestSeqRef.current !== seq) return;
              setIsLoading(false);
              setIsPaused(false);
              setIsSpeaking(true);
            },
            onEnd: () => {
              clearNaturalSafety();
              if (requestSeqRef.current !== seq) return;
              activeEngineRef.current = 'none';
              activeSpeechRef.current = null;
              setIsLoading(false);
              setIsPaused(false);
              setIsSpeaking(false);
              options.onEnd?.();
            },
            onBlocked: () => {
              clearNaturalSafety();
              if (requestSeqRef.current !== seq) return;
              activeEngineRef.current = 'none';
              activeSpeechRef.current = null;
              blockedOptionsRef.current = {...options, onEnd: undefined};
              setBlockedText(safeText);
              reportClientEvent('audio', 'natural speech blocked by autoplay');
              setIsLoading(false);
              setIsPaused(false);
              setIsSpeaking(false);
              options.onEnd?.();
            },
            onError: () => {
              clearNaturalSafety();
              if (requestSeqRef.current !== seq) return;
              reportClientEvent('audio', 'natural speech playback failed; falling back to browser voice');
              speakWithBrowserSynthesis(safeText, options, seq);
            },
          });
        })
        .catch(() => {
          if (requestSeqRef.current !== seq || controller.signal.aborted) return;
          setIsLoading(false);
          reportClientEvent('audio', 'natural speech request failed; falling back to browser voice');
          speakWithBrowserSynthesis(safeText, options, seq);
        });
    },
    [armNaturalSafety, clearNaturalSafety, naturalAudioSupported, speakWithBrowserSynthesis, stop, supported]
  );

  const pause = useCallback(() => {
    if (!isSpeaking || isPaused) return;
    if (activeEngineRef.current === 'natural') {
      if (isLoading) {
        // Still fetching audio before playback started: cancel cleanly.
        stop();
        return;
      }
      clearNaturalSafety();
      if (pauseNaturalAudio()) {
        setIsPaused(true);
      }
      return;
    }
    if (activeEngineRef.current === 'browser' && browserTtsSupported) {
      try {
        window.speechSynthesis.pause();
        setIsPaused(true);
      } catch {
        stop();
      }
    }
  }, [browserTtsSupported, clearNaturalSafety, isLoading, isPaused, isSpeaking, stop]);

  const resume = useCallback(() => {
    if (!isPaused) return;
    const meta = activeSpeechRef.current;
    if (activeEngineRef.current === 'natural') {
      if (resumeNaturalAudio()) {
        setIsPaused(false);
        if (meta) {
          armNaturalSafety(meta.text, meta.options, meta.seq);
        }
        return;
      }
      if (meta) {
        speak(meta.text, meta.options);
      }
      return;
    }
    if (activeEngineRef.current === 'browser' && browserTtsSupported) {
      setIsPaused(false);
      try {
        window.speechSynthesis.resume();
        if (!window.speechSynthesis.speaking && meta) {
          speakWithBrowserSynthesis(meta.text, meta.options, meta.seq);
        }
      } catch {
        if (meta) speakWithBrowserSynthesis(meta.text, meta.options, meta.seq);
      }
    }
  }, [armNaturalSafety, browserTtsSupported, isPaused, speak, speakWithBrowserSynthesis]);

  const setRate = useCallback((rate: number) => {
    if (activeSpeechRef.current) {
      activeSpeechRef.current.options = {...activeSpeechRef.current.options, rate};
    }
    if (activeEngineRef.current === 'natural') {
      setNaturalPlaybackRate(rate);
    }
  }, []);

  /** Speaks the line the browser blocked. Call it from a tap handler. */
  const playBlocked = useCallback(() => {
    const text = blockedText;
    const options = blockedOptionsRef.current;
    if (!text || !options) return;
    setBlockedText(null);
    speak(text, options);
  }, [blockedText, speak]);

  return {
    voices,
    isSpeaking,
    isPaused,
    isLoading,
    supported,
    blocked: blockedText !== null,
    speak,
    pause,
    resume,
    setRate,
    stop,
    playBlocked,
  };
}

/** Fatal for voice input: retrying won't help, so the UI should move typing to the front. */
const FATAL_RECOGNITION_ERRORS = new Set([
  'not-allowed',
  'service-not-allowed',
  'audio-capture',
  'language-not-supported',
]);

export function useSpeechRecognition() {
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [finalTranscript, setFinalTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  // True after a failure that retrying won't fix (permission, service off, no mic).
  const [failed, setFailed] = useState(false);
  const [supported] = useState(() => Boolean(getSpeechRecognitionCtor()));
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const onFinalCallbackRef = useRef<((text: string) => void) | null>(null);
  const interimTranscriptRef = useRef('');
  // Recognition ends by itself after a pause (Android Chrome after a few seconds, iOS after each phrase).
  // While the caller still wants it, a new session is started so the learner isn't left talking to nothing.
  const wantListeningRef = useRef(false);
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rapidEndsRef = useRef(0);

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const stopListening = useCallback(() => {
    wantListeningRef.current = false;
    clearRestartTimer();
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore already-stopped errors
      }
    }
    setIsListening(false);
  }, [clearRestartTimer]);

  const abortListening = useCallback(() => {
    wantListeningRef.current = false;
    clearRestartTimer();
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    onFinalCallbackRef.current = null;
    interimTranscriptRef.current = '';
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore already-stopped errors
      }
    }
    setInterimTranscript('');
    setFinalTranscript('');
    setIsListening(false);
  }, [clearRestartTimer]);

  const resetTranscript = useCallback(() => {
    interimTranscriptRef.current = '';
    setFinalTranscript('');
    setInterimTranscript('');
    setError(null);
  }, []);

  const startListening = useCallback(
    (options: {lang: string; continuous?: boolean; onFinalSegment?: (segment: string) => void}) => {
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) {
        setError(
          'Voice input is not available in this browser. Type your response below' +
            (getBrowserEnv().platform === 'ios' ? ', or use the microphone key on your keyboard.' : '.')
        );
        return false;
      }

      // Detach and abort any lingering recognizer synchronously before creating a fresh one so an
      // asynchronous onend/aborted event from the prior session cannot clobber the new session.
      clearRestartTimer();
      const prevRec = recognitionRef.current;
      recognitionRef.current = null;
      if (prevRec) {
        prevRec.onresult = null;
        prevRec.onerror = null;
        prevRec.onend = null;
        try {
          prevRec.abort();
        } catch {
          // Ignore already-stopped errors
        }
      }

      setError(null);
      interimTranscriptRef.current = '';
      setInterimTranscript('');
      onFinalCallbackRef.current = options.onFinalSegment ?? null;
      wantListeningRef.current = true;
      rapidEndsRef.current = 0;

      const env = getBrowserEnv();

      const begin = (): boolean => {
        const startedAt = Date.now();
        try {
          const recognition = new Ctor();
          recognition.lang = options.lang;
          // iOS Safari's webkitSpeechRecognition drops results or stalls when continuous=true;
          // keep continuous=false on iOS and rely on clean auto-restart while wantListeningRef is true.
          recognition.continuous = env.platform === 'ios' ? false : Boolean(options.continuous);
          recognition.interimResults = true;

          recognition.onresult = (event) => {
            let interim = '';
            let finalAddition = '';
            for (let i = event.resultIndex; i < event.results.length; i++) {
              const res = event.results[i];
              if (res.isFinal) {
                finalAddition += res[0].transcript + ' ';
              } else {
                interim += res[0].transcript;
              }
            }
            setFailed(false);
            interimTranscriptRef.current = interim;
            setInterimTranscript(interim);
            if (finalAddition.trim()) {
              const cleanSegment = finalAddition.trim();
              setFinalTranscript((prev) => (prev ? `${prev} ${cleanSegment}` : cleanSegment));
              onFinalCallbackRef.current?.(cleanSegment);
            }
          };

          recognition.onerror = (event) => {
            if (recognitionRef.current !== recognition) return;
            const message = describeSpeechRecognitionError(event.error, getBrowserEnv());
            if (message) {
              setError(message);
              reportClientEvent('speech', `recognition error: ${event.error}`);
            }
            if (FATAL_RECOGNITION_ERRORS.has(event.error)) {
              wantListeningRef.current = false;
              setFailed(true);
            }
            setIsListening(false);
          };

          recognition.onend = () => {
            if (recognitionRef.current !== recognition) return;
            // Promote any unfinalized interim words before clearing so releasing Push-to-Talk never
            // discards speech that the browser hadn't marked isFinal yet.
            const pendingInterim = interimTranscriptRef.current.trim();
            interimTranscriptRef.current = '';
            setInterimTranscript('');
            if (pendingInterim) {
              setFinalTranscript((prev) => (prev ? `${prev} ${pendingInterim}` : pendingInterim));
              onFinalCallbackRef.current?.(pendingInterim);
            }
            // Ending immediately, over and over, means it can't run here: stop instead of spinning.
            rapidEndsRef.current = Date.now() - startedAt < 800 ? rapidEndsRef.current + 1 : 0;
            if (wantListeningRef.current && options.continuous && rapidEndsRef.current < 3) {
              restartTimerRef.current = setTimeout(() => {
                restartTimerRef.current = null;
                if (wantListeningRef.current && !begin()) setIsListening(false);
              }, 250);
              return;
            }
            if (wantListeningRef.current && options.continuous) {
              wantListeningRef.current = false;
              setFailed(true);
              setError('Voice input keeps stopping on this device. Type your answer instead.');
              reportClientEvent('speech', 'recognition restarted too fast and was stopped');
            }
            setIsListening(false);
          };

          recognitionRef.current = recognition;
          recognition.start();
          setIsListening(true);
          return true;
        } catch (e) {
          wantListeningRef.current = false;
          setError(e instanceof Error ? e.message : 'Unable to start voice input. Type your response instead.');
          setIsListening(false);
          reportClientError('speech', e);
          return false;
        }
      };
      return begin();
    },
    [clearRestartTimer]
  );

  useEffect(() => {
    return () => {
      wantListeningRef.current = false;
      clearRestartTimer();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort();
        } catch {
          // Ignore cleanup errors
        }
      }
    };
  }, [clearRestartTimer]);

  return {
    isListening,
    interimTranscript,
    finalTranscript,
    setFinalTranscript,
    error,
    failed,
    supported,
    startListening,
    stopListening,
    abortListening,
    resetTranscript,
  };
}

export function useAudioRecorder() {
  const [isRecording, setIsRecording] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [recorderError, setRecorderError] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);

  const clearAudio = useCallback(() => {
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setRecorderError(null);
  }, [audioUrl]);

  const startRecording = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setRecorderError('Audio recording is not supported in this browser.');
      return false;
    }
    try {
      setRecorderError(null);
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
        setAudioUrl(null);
      }
      if (typeof MediaRecorder === 'undefined') {
        setRecorderError('Audio recording is not supported in this browser. Speech-to-text and typing still work.');
        return false;
      }
      const stream = await navigator.mediaDevices.getUserMedia({audio: true});
      streamRef.current = stream;
      chunksRef.current = [];
      // iOS Safari records audio/mp4, Chrome and Firefox webm: ask for what this browser can actually record.
      const mimeType = pickRecorderMimeType(MediaRecorder.isTypeSupported?.bind(MediaRecorder));
      const recorder = mimeType ? new MediaRecorder(stream, {mimeType}) : new MediaRecorder(stream);
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, {type: recorder.mimeType || mimeType || 'audio/mp4'});
        const url = URL.createObjectURL(blob);
        setAudioUrl(url);
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      return true;
    } catch (err) {
      // Don't leave the microphone open (and the browser's recording indicator on) after a failed start.
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setRecorderError(describeMicError(err, getBrowserEnv()));
      setIsRecording(false);
      reportClientError('audio', err);
      return false;
    }
  }, [audioUrl]);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    setIsRecording(false);
  }, []);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  return {isRecording, audioUrl, recorderError, startRecording, stopRecording, clearAudio};
}
