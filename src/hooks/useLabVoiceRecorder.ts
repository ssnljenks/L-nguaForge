import {useCallback, useEffect, useRef, useState} from 'react';
import {describeMicError, getBrowserEnv, pickRecorderMimeType} from '../audio/capabilities';
import {transcribeLabSpeech} from '../services/api';
import {reportClientError} from '../services/errorReporter';
import type {TargetLanguage} from '../types';
import {describeSilentVoiceCapture, MIC_SIGNAL_THRESHOLD, MIN_SPEECH_BURST_MS} from '../utils/opiVoiceCapture';

export function isLabVoiceRecordingSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined'
  );
}

export interface StartLabRecorderOptions {
  keepAudioPlayback?: boolean;
  onStartFailed?: () => void;
}

export interface StopLabRecorderOptions {
  cancel?: boolean;
  language: TargetLanguage;
  dialect: string;
  spokenLanguage?: 'target' | 'en';
  onTranscript: (transcript: string) => void;
}

export interface LabVoiceRecorderController {
  supported: boolean;
  isCapturing: boolean;
  isTranscribing: boolean;
  micLevel: number;
  hasLiveMicMeter: boolean;
  audioUrl: string | null;
  error: string | null;
  clearError: () => void;
  clearAudio: () => void;
  start: (options?: StartLabRecorderOptions) => boolean;
  stop: (options: StopLabRecorderOptions) => Promise<void>;
  cancel: () => void;
}

const SPEECH_AUDIO_BITS_PER_SECOND = 48_000;

function createSpeechMediaRecorder(stream: MediaStream, mimeType: string | undefined): MediaRecorder {
  if (mimeType) {
    try {
      return new MediaRecorder(stream, {mimeType, audioBitsPerSecond: SPEECH_AUDIO_BITS_PER_SECOND});
    } catch {
      return new MediaRecorder(stream, {mimeType});
    }
  }
  try {
    return new MediaRecorder(stream, {audioBitsPerSecond: SPEECH_AUDIO_BITS_PER_SECOND});
  } catch {
    return new MediaRecorder(stream);
  }
}

/**
 * Shared direct-microphone voice recorder for both Lab drills (90s Speaking & Translate a Briefing).
 *
 * Captures real microphone audio via `getUserMedia` + `MediaRecorder` at speech-optimized bitrate,
 * streams a live RMS signal bar for visual feedback, immediately releases hardware mic tracks on
 * stop so speaker volume recovers on iOS/Android, optionally keeps a local playback Blob URL for
 * self-review, and transcribes the clip verbatim via `POST /api/lab/transcribe` (`gemini-3.5-transcribe`).
 */
export function useLabVoiceRecorder(): LabVoiceRecorderController {
  const [supported] = useState(() => isLabVoiceRecordingSupported());
  const [isCapturing, setIsCapturing] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [hasLiveMicMeter, setHasLiveMicMeter] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sessionSeqRef = useRef(0);
  const activeRef = useRef(false);
  const startedAtRef = useRef(0);
  const peakLevelRef = useRef(0);
  const keepAudioPlaybackRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const mimeTypeRef = useRef<string>('audio/webm');
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const setupPromiseRef = useRef<Promise<boolean> | null>(null);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  const revokeAudioUrl = useCallback(() => {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setAudioUrl(null);
  }, []);

  const stopAnalyser = useCallback(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    analyserRef.current = null;
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setHasLiveMicMeter(false);
    setMicLevel(0);
  }, []);

  const stopTracks = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const clearAudio = useCallback(() => {
    revokeAudioUrl();
    setError(null);
  }, [revokeAudioUrl]);

  const cancel = useCallback(() => {
    sessionSeqRef.current += 1;
    activeRef.current = false;
    setupPromiseRef.current = null;
    if (transcribeAbortRef.current) {
      transcribeAbortRef.current.abort();
      transcribeAbortRef.current = null;
    }
    stopAnalyser();
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (rec && rec.state !== 'inactive') {
      rec.ondataavailable = null;
      rec.onstop = null;
      try {
        rec.stop();
      } catch {
        // Ignore stop errors on cancel
      }
    }
    chunksRef.current = [];
    stopTracks();
    setIsCapturing(false);
    setIsTranscribing(false);
  }, [stopAnalyser, stopTracks]);

  const start = useCallback(
    (options?: StartLabRecorderOptions): boolean => {
      if (!supported) {
        setError('Microphone recording is not available in this browser. Type your response below.');
        return false;
      }

      cancel();
      revokeAudioUrl();

      const seq = ++sessionSeqRef.current;
      activeRef.current = true;
      startedAtRef.current = Date.now();
      peakLevelRef.current = 0;
      keepAudioPlaybackRef.current = Boolean(options?.keepAudioPlayback);
      chunksRef.current = [];
      setError(null);
      setIsCapturing(true);

      let ctx: AudioContext | null = null;
      try {
        const AudioCtx =
          window.AudioContext || (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
        if (AudioCtx) {
          ctx = new AudioCtx();
          void ctx.resume().catch(() => {});
        }
      } catch {
        ctx = null;
      }

      const setup = (async (): Promise<boolean> => {
        let stream: MediaStream | null = null;
        try {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
              },
            });
          } catch (constraintErr) {
            if (constraintErr instanceof DOMException && constraintErr.name === 'OverconstrainedError') {
              stream = await navigator.mediaDevices.getUserMedia({audio: true});
            } else {
              throw constraintErr;
            }
          }

          if (!activeRef.current || sessionSeqRef.current !== seq) {
            stream.getTracks().forEach((t) => t.stop());
            if (ctx) ctx.close().catch(() => {});
            return false;
          }

          streamRef.current = stream;

          try {
            if (ctx) {
              if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
              if (!activeRef.current || sessionSeqRef.current !== seq) {
                ctx.close().catch(() => {});
                return false;
              }
              const source = ctx.createMediaStreamSource(stream);
              const analyser = ctx.createAnalyser();
              analyser.fftSize = 256;
              source.connect(analyser);
              audioCtxRef.current = ctx;
              analyserRef.current = analyser;
              setHasLiveMicMeter(true);

              const buffer = new Uint8Array(analyser.frequencyBinCount);
              const sample = () => {
                if (!analyserRef.current || sessionSeqRef.current !== seq) return;
                analyserRef.current.getByteTimeDomainData(buffer);
                let sumSq = 0;
                for (let i = 0; i < buffer.length; i++) {
                  const centered = (buffer[i] - 128) / 128;
                  sumSq += centered * centered;
                }
                const rms = Math.sqrt(sumSq / buffer.length);
                const scaled = Math.min(1, rms * 4.5);
                if (scaled > peakLevelRef.current) peakLevelRef.current = scaled;
                setMicLevel(scaled);
                rafRef.current = window.requestAnimationFrame(sample);
              };
              rafRef.current = window.requestAnimationFrame(sample);
            }
          } catch {
            if (ctx && ctx !== audioCtxRef.current) ctx.close().catch(() => {});
          }

          const preferredType = pickRecorderMimeType(MediaRecorder.isTypeSupported?.bind(MediaRecorder));
          const recorder = createSpeechMediaRecorder(stream, preferredType);
          mimeTypeRef.current = recorder.mimeType || preferredType || 'audio/webm';
          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0 && sessionSeqRef.current === seq) {
              chunksRef.current.push(ev.data);
            }
          };
          recorderRef.current = recorder;
          recorder.start(250);
          return true;
        } catch (err) {
          if (stream) stream.getTracks().forEach((t) => t.stop());
          if (ctx && ctx !== audioCtxRef.current) ctx.close().catch(() => {});
          if (sessionSeqRef.current !== seq) return false;
          activeRef.current = false;
          stopAnalyser();
          stopTracks();
          setIsCapturing(false);
          setError(describeMicError(err, {...getBrowserEnv(), secureContext: window.isSecureContext}));
          options?.onStartFailed?.();
          if (!(err instanceof DOMException && err.name === 'NotAllowedError')) {
            reportClientError('audio', err);
          }
          return false;
        }
      })();

      setupPromiseRef.current = setup;
      return true;
    },
    [cancel, revokeAudioUrl, stopAnalyser, stopTracks, supported]
  );

  const stop = useCallback(
    async ({
      cancel: shouldCancel,
      language,
      dialect,
      spokenLanguage = 'target',
      onTranscript,
    }: StopLabRecorderOptions): Promise<void> => {
      if (shouldCancel) {
        cancel();
        return;
      }

      const seq = sessionSeqRef.current;
      const durationMs = Math.max(0, Date.now() - startedAtRef.current);
      activeRef.current = false;

      const pendingSetup = setupPromiseRef.current;
      setupPromiseRef.current = null;
      if (pendingSetup) {
        await pendingSetup.catch(() => false);
      }
      if (sessionSeqRef.current !== seq) return;

      const hadAudioSignal = peakLevelRef.current >= MIC_SIGNAL_THRESHOLD;
      const rec = recorderRef.current;
      recorderRef.current = null;
      stopAnalyser();

      let blob: Blob | null = null;
      if (rec && rec.state !== 'inactive') {
        blob = await new Promise<Blob | null>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(safetyTimer);
            const parts = chunksRef.current;
            chunksRef.current = [];
            if (parts.length === 0) {
              resolve(null);
              return;
            }
            const type = rec.mimeType || mimeTypeRef.current || 'audio/webm';
            const combined = new Blob(parts, {type});
            resolve(combined.size > 0 ? combined : null);
          };
          const safetyTimer = setTimeout(finish, 1500);
          rec.onstop = finish;
          try {
            rec.stop();
          } catch {
            finish();
          }
        });
      }

      stopTracks();
      setIsCapturing(false);

      if (sessionSeqRef.current !== seq) return;

      if (!blob || blob.size < 100 || durationMs < MIN_SPEECH_BURST_MS) {
        setError((prev) => prev ?? describeSilentVoiceCapture({hadAudioSignal, durationMs}));
        return;
      }

      if (keepAudioPlaybackRef.current) {
        revokeAudioUrl();
        const url = URL.createObjectURL(blob);
        audioUrlRef.current = url;
        setAudioUrl(url);
      }

      const controller = new AbortController();
      transcribeAbortRef.current = controller;
      setIsTranscribing(true);
      setError(null);

      try {
        const {transcript} = await transcribeLabSpeech({
          blob,
          language,
          dialect,
          spokenLanguage,
          signal: controller.signal,
        });
        if (sessionSeqRef.current !== seq || controller.signal.aborted) return;
        const clean = transcript.trim();
        if (!clean) {
          setError(describeSilentVoiceCapture({hadAudioSignal, durationMs}));
          return;
        }
        onTranscript(clean);
      } catch (err) {
        if (sessionSeqRef.current !== seq || controller.signal.aborted) return;
        setError(
          err instanceof Error ? err.message : 'Could not transcribe your voice right now. Try again or type below.'
        );
      } finally {
        if (transcribeAbortRef.current === controller) {
          transcribeAbortRef.current = null;
        }
        if (sessionSeqRef.current === seq) {
          setIsTranscribing(false);
        }
      }
    },
    [cancel, revokeAudioUrl, stopAnalyser, stopTracks]
  );

  useEffect(() => {
    return () => {
      cancel();
      revokeAudioUrl();
    };
  }, [cancel, revokeAudioUrl]);

  return {
    supported,
    isCapturing,
    isTranscribing,
    micLevel,
    hasLiveMicMeter,
    audioUrl,
    error,
    clearError,
    clearAudio,
    start,
    stop,
    cancel,
  };
}
