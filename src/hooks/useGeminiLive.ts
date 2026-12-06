import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {IlrBaseLevel, IlrFunctionKey} from '../data/ilrSpeakingLevels';
import type {
  GeminiLiveVoice,
  LiveInputMode,
  MilitaryDomain,
  OpiFocusLevel,
  OpiPhase,
  OpiProbeLevel,
  OpiTopicSource,
  OpiWorkingLevel,
  RoleplayRegister,
  TalkCorrectionMode,
  TalkPickedUpItem,
  TargetLanguage,
  TurnAssessment,
} from '../types';
import {base64PcmToFloat32, computeRmsLevel, mergeTranscriptChunk, pcm16BytesToFloat32} from '../utils/liveAudio';
import {HANDS_FREE_MIC_PROFILE, LiveMicGate, normalizeLiveInputMode} from '../utils/liveMicGate';
import {describeMicError, getBrowserEnv} from '../audio/capabilities';
import {type MicCapture, startMicCapture} from '../audio/micCapture';
import {reportClientError, reportClientEvent} from '../services/errorReporter';

export type {GeminiLiveVoice};

export type GeminiLiveStatus = 'idle' | 'connecting' | 'listening' | 'speaking' | 'error';

export type LiveSessionMode = 'talk' | 'opi' | 'roleplay';

export interface LiveResumeTurn {
  role: 'examiner' | 'candidate';
  text: string;
}

export interface LiveOpiStartPayload {
  focusLevel: OpiFocusLevel;
  includeRoleplay: boolean;
  roleplayDone: boolean;
  topicSource: OpiTopicSource;
  briefStory?: {
    title: string;
    summary: string;
    orientationLine?: string;
    topic?: string;
  };
  targetFunctionKey?: IlrFunctionKey;
  durationTargetSeconds: number;
  phase: OpiPhase;
  workingLevel: OpiWorkingLevel;
  probeLevel: OpiProbeLevel;
  elapsedSeconds: number;
  candidateTurnCount: number;
  resumeHistory?: LiveResumeTurn[];
}

export interface LiveRoleplayStartPayload {
  scenarioId: string;
  scenarioToken?: string;
  level: IlrBaseLevel;
  situationEnglish: string;
  learnerGoal: string;
  register: RoleplayRegister;
  characterRole: string;
  elapsedSeconds: number;
  candidateTurnCount: number;
  complicationIntroduced: boolean;
  knownHiddenGoal?: string;
  knownComplication?: string;
  resumeHistory?: LiveResumeTurn[];
}

export interface LiveSessionStartOptions {
  mode?: LiveSessionMode;
  language: TargetLanguage;
  dialect: string;
  domain?: MilitaryDomain;
  voiceName: GeminiLiveVoice;
  inputMode?: LiveInputMode;
  tutorId?: string;
  sceneId?: string;
  workTalk?: boolean;
  slangLevel?: number;
  correctionMode?: TalkCorrectionMode;
  opi?: LiveOpiStartPayload;
  roleplay?: LiveRoleplayStartPayload;
}

export interface TalkNotePayload {
  recastNote?: string;
  pickedUp: TalkPickedUpItem[];
}

export interface LiveOpiStatePayload {
  phase: OpiPhase;
  workingLevel: OpiWorkingLevel;
  probeLevel: OpiProbeLevel;
  targetFunctionKey?: IlrFunctionKey;
  lastTurnAssessment?: TurnAssessment;
  nextReason?: string;
}

export interface LiveRoleplayStatePayload {
  stage: string;
  complicationIntroduced: boolean;
  resolved: boolean;
  assessment?: TurnAssessment;
}

export interface UseGeminiLiveCallbacks {
  onTurnComplete?: (role: 'user' | 'assistant', text: string) => void;
  onTalkNote?: (note: TalkNotePayload) => void;
  onOpiState?: (state: LiveOpiStatePayload) => void;
  onRoleplayState?: (state: LiveRoleplayStatePayload) => void;
  onErrorCode?: (code: string, message: string) => void;
}

/** How long to wait for the server's `ready` before giving up on a connection that never completes. */
export const LIVE_CONNECT_TIMEOUT_MS = 15_000;

/** After the app returns to the foreground, how long to wait for the microphone to come back before ending. */
const RESUME_GRACE_MS = 2_000;

/**
 * iOS silences Web Audio when the ring/silent switch is on unless the page declares a playback session.
 * `play-and-record` keeps the call audible (and routes it like a call). No-op where the API doesn't exist.
 */
function declareCallAudioSession(): void {
  try {
    const session = (navigator as unknown as {audioSession?: {type: string}}).audioSession;
    if (session) session.type = 'play-and-record';
  } catch {
    // Not supported: nothing to do
  }
}

function createResilientAudioContext(AudioCtxCtor: typeof AudioContext, preferredSampleRate: number): AudioContext {
  try {
    return new AudioCtxCtor({sampleRate: preferredSampleRate});
  } catch {
    return new AudioCtxCtor();
  }
}

export function useGeminiLive(callbacks?: UseGeminiLiveCallbacks) {
  const [status, setStatus] = useState<GeminiLiveStatus>('idle');
  const [isMuted, setIsMuted] = useState(false);
  const [activeInputMode, setActiveInputMode] = useState<LiveInputMode>('hands_free');
  const [isPttSpeaking, setIsPttSpeaking] = useState(false);
  const [isAwaitingReply, setIsAwaitingReply] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [micLevel, setMicLevel] = useState(0);
  const [aiLevel, setAiLevel] = useState(0);
  const [liveUserTranscript, setLiveUserTranscript] = useState('');
  const [livePartnerTranscript, setLivePartnerTranscript] = useState('');
  const [noisyRoomDetected, setNoisyRoomDetected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const captureRef = useRef<MicCapture | null>(null);
  const connectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  const statusRef = useRef<GeminiLiveStatus>('idle');
  const sessionSeqRef = useRef(0);
  const sessionModeRef = useRef<LiveSessionMode>('talk');
  const expectsOpeningRef = useRef(false);
  const isMutedRef = useRef(false);
  const inputModeRef = useRef<LiveInputMode>('hands_free');
  const pttActiveRef = useRef(false);
  const isReadyRef = useRef(false);
  const userEndedRef = useRef(false);
  const modelTurnActiveRef = useRef(false);
  const suppressTurnOutputRef = useRef(false);
  const noisyRoomRef = useRef(false);
  const lastMicEmitAtRef = useRef(0);
  const lastAiEmitAtRef = useRef(0);

  const userDraftRef = useRef('');
  const partnerDraftRef = useRef('');
  const micGateRef = useRef<LiveMicGate>(new LiveMicGate());
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const reconnectHint = () =>
    sessionModeRef.current === 'talk'
      ? 'Tap Start Live Voice to reconnect.'
      : 'Tap Reconnect voice or type your answer below.';

  const updateStatus = useCallback((next: GeminiLiveStatus | ((prev: GeminiLiveStatus) => GeminiLiveStatus)) => {
    setStatus((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      statusRef.current = resolved;
      return resolved;
    });
  }, []);

  const stopQueuedPlayback = useCallback(() => {
    for (const src of activeSourcesRef.current) {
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
    activeSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
    setAiLevel(0);
  }, []);

  const flushUserDraft = useCallback(() => {
    const text = userDraftRef.current.trim();
    if (text) {
      userDraftRef.current = '';
      setLiveUserTranscript('');
      callbacksRef.current?.onTurnComplete?.('user', text);
    }
  }, []);

  const flushPartnerDraft = useCallback(() => {
    const text = partnerDraftRef.current.trim();
    if (text) {
      partnerDraftRef.current = '';
      setLivePartnerTranscript('');
      callbacksRef.current?.onTurnComplete?.('assistant', text);
    }
  }, []);

  const cleanupResources = useCallback(() => {
    isReadyRef.current = false;
    stopQueuedPlayback();
    if (connectTimerRef.current) {
      clearTimeout(connectTimerRef.current);
      connectTimerRef.current = null;
    }
    if (resumeTimerRef.current) {
      clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }

    captureRef.current?.stop();
    captureRef.current = null;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
      streamRef.current = null;
    }

    if (inputAudioCtxRef.current) {
      inputAudioCtxRef.current.onstatechange = null;
      inputAudioCtxRef.current.close().catch(() => {});
      inputAudioCtxRef.current = null;
    }

    if (outputAudioCtxRef.current) {
      outputAudioCtxRef.current.onstatechange = null;
      outputAudioCtxRef.current.close().catch(() => {});
      outputAudioCtxRef.current = null;
    }

    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({type: 'stop'}));
        } catch {
          // Ignore send errors on teardown
        }
      }
      try {
        ws.close();
      } catch {
        // Ignore
      }
    }

    pttActiveRef.current = false;
    modelTurnActiveRef.current = false;
    suppressTurnOutputRef.current = false;
    noisyRoomRef.current = false;
    micGateRef.current.reset();
    setNoisyRoomDetected(false);
    setIsPttSpeaking(false);
    setIsAwaitingReply(false);
    setMicLevel(0);
    setAiLevel(0);
  }, [stopQueuedPlayback]);

  /** Queues a chunk of 24 kHz model audio for gapless playback. */
  const scheduleAudioChunk = useCallback(
    (floats: Float32Array) => {
      const ctx = outputAudioCtxRef.current;
      if (!ctx || ctx.state === 'closed') return;

      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      if (floats.length === 0) return;

      const nowMs = performance.now();
      if (nowMs - lastAiEmitAtRef.current >= 90) {
        lastAiEmitAtRef.current = nowMs;
        setAiLevel(computeRmsLevel(floats));
      }
      if (statusRef.current !== 'speaking') {
        updateStatus('speaking');
      }

      try {
        const audioBuffer = ctx.createBuffer(1, floats.length, 24000);
        audioBuffer.getChannelData(0).set(floats);

        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(ctx.destination);

        const now = ctx.currentTime;
        const startAt = Math.max(now + 0.015, nextStartTimeRef.current);
        nextStartTimeRef.current = startAt + audioBuffer.duration;

        activeSourcesRef.current.add(source);
        source.onended = () => {
          activeSourcesRef.current.delete(source);
          if (activeSourcesRef.current.size === 0) {
            setAiLevel(0);
            if (!modelTurnActiveRef.current) {
              updateStatus((prev) => (prev === 'speaking' ? 'listening' : prev));
            }
          }
        };
        source.start(startAt);
      } catch {
        // Guard against transient closed/interrupted AudioContext states on mobile browsers
      }
    },
    [updateStatus]
  );

  const endSession = useCallback(() => {
    sessionSeqRef.current += 1;
    userEndedRef.current = true;
    flushUserDraft();
    flushPartnerDraft();
    cleanupResources();
    setIsMuted(false);
    isMutedRef.current = false;
    updateStatus('idle');
    setError(null);
    setErrorCode(null);
  }, [cleanupResources, flushPartnerDraft, flushUserDraft, updateStatus]);

  const startSession = useCallback(
    async (options: LiveSessionStartOptions) => {
      const seq = ++sessionSeqRef.current;
      userEndedRef.current = true;
      cleanupResources();
      userEndedRef.current = false;
      sessionModeRef.current = options.mode ?? 'talk';
      expectsOpeningRef.current =
        (options.mode === 'opi' && !(options.opi?.resumeHistory && options.opi.resumeHistory.length > 0)) ||
        (options.mode === 'roleplay' &&
          !(options.roleplay?.resumeHistory && options.roleplay.resumeHistory.length > 0));
      setError(null);
      setErrorCode(null);
      setIsAwaitingReply(false);
      setIsMuted(false);
      isMutedRef.current = false;
      userDraftRef.current = '';
      partnerDraftRef.current = '';
      setLiveUserTranscript('');
      setLivePartnerTranscript('');
      updateStatus('connecting');

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setError('Microphone access is not available in this browser.');
        updateStatus('error');
        return;
      }

      try {
        // 1. Create and unlock both AudioContexts first, while we are still inside the tap that started the
        //    call: iOS leaves a context created after the permission prompt suspended, and Chrome Android
        //    applies the same autoplay rule. Separate 16 kHz input and 24 kHz output contexts, with a safe
        //    fallback to the hardware rate.
        declareCallAudioSession();
        const AudioCtxCtor =
          window.AudioContext || (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
        const inputCtx = createResilientAudioContext(AudioCtxCtor, 16000);
        const outputCtx = createResilientAudioContext(AudioCtxCtor, 24000);
        inputAudioCtxRef.current = inputCtx;
        outputAudioCtxRef.current = outputCtx;
        const unlocking = Promise.all([inputCtx.resume(), outputCtx.resume()]).catch(() => {});

        const mode = normalizeLiveInputMode(options.inputMode);
        inputModeRef.current = mode;
        setActiveInputMode(mode);
        pttActiveRef.current = false;
        setIsPttSpeaking(false);
        micGateRef.current.reset();

        // 2. Capture microphone with echo cancellation and autoGainControl disabled so silent pauses
        //    do not boost speaker bleed or ambient room noise.
        const audioConstraints: MediaTrackConstraints = {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: mode === 'push_to_talk' ? false : HANDS_FREE_MIC_PROFILE.autoGainControl,
        };
        let stream: MediaStream | null = null;
        let lastMicErr: unknown = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const attemptConstraints: MediaTrackConstraints | boolean =
              attempt < 2 ? audioConstraints : {echoCancellation: true, noiseSuppression: true};
            stream = await navigator.mediaDevices.getUserMedia({audio: attemptConstraints});
            break;
          } catch (err) {
            lastMicErr = err;
            const errName = err instanceof DOMException ? err.name : '';
            const isTransientFocus =
              errName === 'NotReadableError' || errName === 'TrackStartError' || errName === 'AbortError';
            if (attempt < 2 && isTransientFocus && sessionSeqRef.current === seq && !userEndedRef.current) {
              await new Promise((r) => setTimeout(r, 220 * (attempt + 1)));
              if (sessionSeqRef.current !== seq || userEndedRef.current) return;
              continue;
            }
            throw err;
          }
        }
        if (!stream) throw lastMicErr ?? new Error('Unable to access microphone.');
        if (sessionSeqRef.current !== seq || userEndedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;

        const audioTrack = stream.getAudioTracks()[0];
        if (audioTrack) {
          audioTrack.onended = () => {
            if (!userEndedRef.current) {
              flushUserDraft();
              flushPartnerDraft();
              cleanupResources();
              setError(`Microphone input stopped unexpectedly. Your conversation so far is saved. ${reconnectHint()}`);
              updateStatus('error');
              reportClientEvent('live', 'microphone track ended unexpectedly');
            }
          };
        }

        const keepAwake = (ctx: AudioContext) => {
          ctx.onstatechange = () => {
            // iOS reports 'interrupted' (a call, Siri, an alarm) as well as 'suspended'.
            const state = ctx.state as AudioContextState | 'interrupted';
            if (!userEndedRef.current && (state === 'suspended' || state === 'interrupted')) {
              ctx.resume().catch(() => {});
            }
          };
        };
        keepAwake(inputCtx);
        keepAwake(outputCtx);

        await unlocking;
        if (sessionSeqRef.current !== seq || userEndedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (inputCtx.state === 'suspended') await inputCtx.resume();
        if (outputCtx.state === 'suspended') await outputCtx.resume();
        if (sessionSeqRef.current !== seq || userEndedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        // 3. Open WebSocket to our server-side Gemini Live bridge
        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${protocol}//${window.location.host}/ws/live`);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;
        // A connection that never completes (captive Wi-Fi, a dead tunnel) would sit on "Connecting…" forever.
        connectTimerRef.current = setTimeout(() => {
          connectTimerRef.current = null;
          if (isReadyRef.current || userEndedRef.current) return;
          userEndedRef.current = true;
          flushUserDraft();
          flushPartnerDraft();
          cleanupResources();
          setError(
            sessionModeRef.current === 'talk'
              ? "Couldn't connect to live voice. Check your connection and tap Start Live Voice to try again, or use the text box."
              : "Couldn't connect to live voice. Check your connection and tap Reconnect voice, or type your answer below."
          );
          updateStatus('error');
          reportClientEvent('live', 'connect timeout');
        }, LIVE_CONNECT_TIMEOUT_MS);

        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              type: 'start',
              ...(options.mode ? {mode: options.mode} : {}),
              language: options.language,
              dialect: options.dialect,
              ...(options.domain ? {domain: options.domain} : {}),
              voiceName: options.voiceName,
              inputMode: mode,
              ...(options.tutorId ? {tutorId: options.tutorId} : {}),
              ...(options.sceneId ? {sceneId: options.sceneId} : {}),
              ...(typeof options.workTalk === 'boolean' ? {workTalk: options.workTalk} : {}),
              ...(typeof options.slangLevel === 'number' ? {slangLevel: options.slangLevel} : {}),
              ...(options.correctionMode ? {correctionMode: options.correctionMode} : {}),
              ...(options.opi ? {opi: options.opi} : {}),
              ...(options.roleplay ? {roleplay: options.roleplay} : {}),
              // Ask the server for raw binary PCM frames instead of base64-in-JSON (~33% smaller).
              binaryAudio: true,
            })
          );
        };

        ws.onmessage = (event) => {
          if (event.data instanceof ArrayBuffer) {
            if (suppressTurnOutputRef.current) return;
            // Binary frame: model audio as 24 kHz Int16 PCM.
            modelTurnActiveRef.current = true;
            setIsAwaitingReply(false);
            flushUserDraft();
            scheduleAudioChunk(pcm16BytesToFloat32(new Uint8Array(event.data)));
            return;
          }

          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(String(event.data));
          } catch {
            return;
          }

          if (payload.type === 'ready') {
            if (connectTimerRef.current) {
              clearTimeout(connectTimerRef.current);
              connectTimerRef.current = null;
            }
            isReadyRef.current = true;
            if (payload.opiState && typeof payload.opiState === 'object') {
              callbacksRef.current?.onOpiState?.(payload.opiState as LiveOpiStatePayload);
            }
            if (payload.roleplayState && typeof payload.roleplayState === 'object') {
              callbacksRef.current?.onRoleplayState?.(payload.roleplayState as LiveRoleplayStatePayload);
            }
            if (expectsOpeningRef.current) {
              setIsAwaitingReply(true);
            }
            updateStatus('listening');
            return;
          }

          if (payload.type === 'audio' && typeof payload.data === 'string') {
            if (suppressTurnOutputRef.current) return;
            // Legacy JSON/base64 audio (servers without binary support).
            modelTurnActiveRef.current = true;
            setIsAwaitingReply(false);
            flushUserDraft();
            scheduleAudioChunk(base64PcmToFloat32(payload.data));
            return;
          }

          if (payload.type === 'input_transcript' && typeof payload.text === 'string') {
            suppressTurnOutputRef.current = false;
            micGateRef.current.noteUserTranscript();
            userDraftRef.current = mergeTranscriptChunk(userDraftRef.current, payload.text);
            setLiveUserTranscript(userDraftRef.current);
            return;
          }

          if (payload.type === 'output_transcript' && typeof payload.text === 'string') {
            if (suppressTurnOutputRef.current) return;
            modelTurnActiveRef.current = true;
            setIsAwaitingReply(false);
            flushUserDraft();
            partnerDraftRef.current = mergeTranscriptChunk(partnerDraftRef.current, payload.text);
            setLivePartnerTranscript(partnerDraftRef.current);
            return;
          }

          if (payload.type === 'interrupted') {
            const wasSuppressed = suppressTurnOutputRef.current;
            suppressTurnOutputRef.current = false;
            modelTurnActiveRef.current = false;
            setIsAwaitingReply(false);
            stopQueuedPlayback();
            if (!wasSuppressed) flushPartnerDraft();
            updateStatus('listening');
            return;
          }

          if (payload.type === 'turn_complete') {
            const wasSuppressed = suppressTurnOutputRef.current;
            suppressTurnOutputRef.current = false;
            modelTurnActiveRef.current = false;
            setIsAwaitingReply(false);
            flushUserDraft();
            if (!wasSuppressed) flushPartnerDraft();
            if (activeSourcesRef.current.size === 0) {
              updateStatus('listening');
            }
            return;
          }

          if (payload.type === 'opi_state') {
            callbacksRef.current?.onOpiState?.(payload as unknown as LiveOpiStatePayload);
            return;
          }

          if (payload.type === 'roleplay_state') {
            callbacksRef.current?.onRoleplayState?.(payload as unknown as LiveRoleplayStatePayload);
            return;
          }

          if (payload.type === 'talk_note') {
            const recastNote = typeof payload.recastNote === 'string' ? payload.recastNote.trim() : '';
            const pickedUp = Array.isArray(payload.pickedUp) ? (payload.pickedUp as TalkPickedUpItem[]) : [];
            if (recastNote || pickedUp.length > 0) {
              callbacksRef.current?.onTalkNote?.({
                ...(recastNote ? {recastNote} : {}),
                pickedUp,
              });
            }
            return;
          }

          if (payload.type === 'text_rejected' && typeof payload.error === 'string') {
            // Typed text blocked by the server's classification guard; the call keeps running.
            setIsAwaitingReply(false);
            setError(payload.error);
            return;
          }

          if (payload.type === 'error' && typeof payload.error === 'string') {
            userEndedRef.current = true;
            flushUserDraft();
            flushPartnerDraft();
            const code = typeof payload.code === 'string' ? payload.code : null;
            setErrorCode(code);
            setError(payload.error);
            if (code) callbacksRef.current?.onErrorCode?.(code, payload.error);
            cleanupResources();
            updateStatus('error');
            return;
          }

          if (payload.type === 'closed') {
            const wasUserEnded = userEndedRef.current;
            const reason = typeof payload.reason === 'string' && payload.reason.trim() ? payload.reason.trim() : '';
            flushUserDraft();
            flushPartnerDraft();
            cleanupResources();
            if (!wasUserEnded && statusRef.current !== 'error') {
              setError(
                reason
                  ? `Live voice session ended (${reason}). ${reconnectHint()}`
                  : `Live voice session closed by the server. ${reconnectHint()}`
              );
              updateStatus('error');
            } else {
              updateStatus((prev) => (prev === 'error' ? 'error' : 'idle'));
            }
          }
        };

        ws.onerror = () => {
          userEndedRef.current = true;
          flushUserDraft();
          flushPartnerDraft();
          setError(`Live voice connection interrupted. Your conversation so far is saved. ${reconnectHint()}`);
          cleanupResources();
          updateStatus('error');
          reportClientEvent('live', 'websocket error');
        };

        ws.onclose = (closeEvent) => {
          const wasUserEnded = userEndedRef.current;
          flushUserDraft();
          flushPartnerDraft();
          cleanupResources();
          if (!wasUserEnded && statusRef.current !== 'error') {
            const suffix = closeEvent.code && closeEvent.code !== 1000 ? ` (code ${closeEvent.code})` : '';
            setError(`Live voice connection dropped${suffix}. Your conversation so far is saved. ${reconnectHint()}`);
            updateStatus('error');
            reportClientEvent('live', `websocket closed unexpectedly (${closeEvent.code || 'no code'})`);
          } else {
            updateStatus((prev) => (prev === 'error' ? 'error' : 'idle'));
          }
        };

        // 4. Stream mic audio as binary 16 kHz Int16 PCM frames (AudioWorklet, off the main thread)
        const source = inputCtx.createMediaStreamSource(stream);
        const capture = await startMicCapture(inputCtx, source, (pcm, rms) => {
          if (inputModeRef.current === 'push_to_talk') {
            if (!pttActiveRef.current) return;
            const nowMs = performance.now();
            if (nowMs - lastMicEmitAtRef.current >= 90) {
              lastMicEmitAtRef.current = nowMs;
              setMicLevel(rms);
            }
            if (!isReadyRef.current || pcm.length === 0) return;
            const activeWs = wsRef.current;
            if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;
            if (activeWs.bufferedAmount > 256 * 1024) return;
            activeWs.send(pcm as Int16Array<ArrayBuffer>);
            return;
          }

          if (isMutedRef.current) return;
          const aiSpeaking =
            modelTurnActiveRef.current || statusRef.current === 'speaking' || activeSourcesRef.current.size > 0;
          const {output, passed, noisyRoom} = micGateRef.current.processFrame(pcm, rms, aiSpeaking);
          if (noisyRoom && !noisyRoomRef.current) {
            noisyRoomRef.current = true;
            setNoisyRoomDetected(true);
          }
          const nowMs = performance.now();
          if (nowMs - lastMicEmitAtRef.current >= 100) {
            lastMicEmitAtRef.current = nowMs;
            setMicLevel(passed ? rms : 0);
          }
          if (!isReadyRef.current || output.length === 0) return;
          const activeWs = wsRef.current;
          if (!activeWs || activeWs.readyState !== WebSocket.OPEN) return;
          // Drop audio rather than queue it if the network can't keep up (keeps latency bounded).
          if (activeWs.bufferedAmount > 256 * 1024) return;
          activeWs.send(output as Int16Array<ArrayBuffer>);
        });
        // The session may have been ended or superseded while the worklet module was loading.
        if (sessionSeqRef.current !== seq || userEndedRef.current || inputAudioCtxRef.current !== inputCtx) {
          capture.stop();
          return;
        }
        captureRef.current = capture;
      } catch (err) {
        // Ignore rejections from an older/cancelled startSession so they cannot tear down a newer session.
        if (sessionSeqRef.current !== seq || userEndedRef.current) return;
        userEndedRef.current = true;
        cleanupResources();
        setError(describeMicError(err, {...getBrowserEnv(), secureContext: window.isSecureContext}));
        updateStatus('error');
        if (!(err instanceof DOMException && err.name === 'NotAllowedError')) reportClientError('live', err);
      }
    },
    [cleanupResources, flushPartnerDraft, flushUserDraft, scheduleAudioChunk, stopQueuedPlayback, updateStatus]
  );

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      isMutedRef.current = next;
      if (next) setMicLevel(0);
      return next;
    });
  }, []);

  /**
   * Explicit Tap-to-Interrupt for Hands-Free mode: cuts partner playback immediately,
   * suppresses any in-flight trailing chunks from the aborted turn, unmutes if muted,
   * and opens the mic gate right away so the user can jump in.
   */
  const interruptPartner = useCallback((): boolean => {
    const activeWs = wsRef.current;
    if (
      inputModeRef.current !== 'hands_free' ||
      !isReadyRef.current ||
      !activeWs ||
      activeWs.readyState !== WebSocket.OPEN
    ) {
      return false;
    }
    const partnerBusy =
      modelTurnActiveRef.current || statusRef.current === 'speaking' || activeSourcesRef.current.size > 0;
    if (!partnerBusy) return false;

    const hadServerTurnInFlight = modelTurnActiveRef.current;
    modelTurnActiveRef.current = false;
    stopQueuedPlayback();
    flushPartnerDraft();
    micGateRef.current.releaseForInterrupt();
    if (isMutedRef.current) {
      isMutedRef.current = false;
      setIsMuted(false);
    }
    updateStatus('listening');

    if (hadServerTurnInFlight) {
      suppressTurnOutputRef.current = true;
      try {
        activeWs.send(JSON.stringify({type: 'interrupt'}));
      } catch {
        // Ignore send errors on teardown
      }
    }
    return true;
  }, [flushPartnerDraft, stopQueuedPlayback, updateStatus]);

  const beginPushToTalkTurn = useCallback((): boolean => {
    const activeWs = wsRef.current;
    if (
      inputModeRef.current !== 'push_to_talk' ||
      !isReadyRef.current ||
      !activeWs ||
      activeWs.readyState !== WebSocket.OPEN
    ) {
      return false;
    }
    // Interrupt partner playback immediately and keep whatever they said so far in the transcript.
    stopQueuedPlayback();
    flushPartnerDraft();
    updateStatus('listening');
    if (!pttActiveRef.current) {
      pttActiveRef.current = true;
      setIsPttSpeaking(true);
      try {
        activeWs.send(JSON.stringify({type: 'activity_start'}));
      } catch {
        pttActiveRef.current = false;
        setIsPttSpeaking(false);
        return false;
      }
    }
    return true;
  }, [flushPartnerDraft, stopQueuedPlayback, updateStatus]);

  const endPushToTalkTurn = useCallback((options?: {cancel?: boolean}) => {
    if (!pttActiveRef.current) return;
    pttActiveRef.current = false;
    setIsPttSpeaking(false);
    setMicLevel(0);
    const activeWs = wsRef.current;
    if (options?.cancel) {
      userDraftRef.current = '';
      setLiveUserTranscript('');
      setIsAwaitingReply(false);
      if (activeWs && activeWs.readyState === WebSocket.OPEN) {
        try {
          activeWs.send(JSON.stringify({type: 'activity_cancel'}));
        } catch {
          // Ignore send errors on teardown
        }
      }
      return;
    }
    if (activeWs && activeWs.readyState === WebSocket.OPEN) {
      setIsAwaitingReply(true);
      try {
        activeWs.send(JSON.stringify({type: 'activity_end'}));
      } catch {
        setIsAwaitingReply(false);
      }
    }
  }, []);

  const requestRepeat = useCallback((): boolean => {
    const activeWs = wsRef.current;
    if (!isReadyRef.current || !activeWs || activeWs.readyState !== WebSocket.OPEN) {
      return false;
    }
    if (pttActiveRef.current) {
      endPushToTalkTurn({cancel: true});
    }
    stopQueuedPlayback();
    flushPartnerDraft();
    setIsAwaitingReply(true);
    try {
      activeWs.send(JSON.stringify({type: 'repeat'}));
      return true;
    } catch {
      setIsAwaitingReply(false);
      return false;
    }
  }, [endPushToTalkTurn, flushPartnerDraft, stopQueuedPlayback]);

  const sendLiveText = useCallback(
    (text: string): boolean => {
      const clean = text.trim();
      const activeWs = wsRef.current;
      if (!clean || !isReadyRef.current || !activeWs || activeWs.readyState !== WebSocket.OPEN) {
        return false;
      }
      if (pttActiveRef.current) {
        endPushToTalkTurn({cancel: true});
      }
      stopQueuedPlayback();
      flushPartnerDraft();
      setIsAwaitingReply(true);
      try {
        activeWs.send(JSON.stringify({type: 'text', text: clean}));
      } catch {
        setIsAwaitingReply(false);
        return false;
      }
      callbacksRef.current?.onTurnComplete?.('user', clean);
      return true;
    },
    [endPushToTalkTurn, flushPartnerDraft, stopQueuedPlayback]
  );

  useEffect(() => {
    return () => {
      sessionSeqRef.current += 1;
      userEndedRef.current = true;
      cleanupResources();
    };
  }, [cleanupResources]);

  const isLive = status === 'connecting' || status === 'listening' || status === 'speaking';

  // Network loss and the phone being locked or backgrounded don't always close the socket promptly, so the
  // call can look alive while nothing is flowing. Detect both and say so, instead of leaving a dead call.
  useEffect(() => {
    if (!isLive) return;
    const endWith = (message: string, reason: string) => {
      if (userEndedRef.current) return;
      userEndedRef.current = true;
      flushUserDraft();
      flushPartnerDraft();
      cleanupResources();
      setError(message);
      updateStatus('error');
      reportClientEvent('live', reason);
    };
    const onOffline = () =>
      endWith(
        sessionModeRef.current === 'talk'
          ? "You went offline, so live voice stopped. Your conversation so far is saved. Tap Start Live Voice when you're back online, or use the text box."
          : "You went offline, so live voice stopped. Your conversation so far is saved. Tap Reconnect voice when you're back online, or type your answer below.",
        'went offline during live call'
      );
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      for (const ctx of [inputAudioCtxRef.current, outputAudioCtxRef.current]) {
        if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') ctx.resume().catch(() => {});
      }
      // A locked or backgrounded phone usually pauses or ends the microphone; give it a moment to come back.
      if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = setTimeout(() => {
        resumeTimerRef.current = null;
        const track = streamRef.current?.getAudioTracks()[0];
        const socketOpen = wsRef.current?.readyState === WebSocket.OPEN;
        if (!socketOpen || !track || track.readyState === 'ended' || track.muted) {
          endWith(
            `Live voice paused while the app was in the background. Your conversation so far is saved. ${reconnectHint()}`,
            'live call paused by background or screen lock'
          );
        }
      }, RESUME_GRACE_MS);
    };
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isLive, cleanupResources, flushPartnerDraft, flushUserDraft, updateStatus]);

  return useMemo(
    () => ({
      status,
      isLive,
      isMuted,
      activeInputMode,
      isPttSpeaking,
      isAwaitingReply,
      noisyRoomDetected,
      error,
      errorCode,
      micLevel,
      aiLevel,
      liveUserTranscript,
      livePartnerTranscript,
      startSession,
      endSession,
      toggleMute,
      interruptPartner,
      beginPushToTalkTurn,
      endPushToTalkTurn,
      requestRepeat,
      sendLiveText,
    }),
    [
      activeInputMode,
      aiLevel,
      beginPushToTalkTurn,
      endPushToTalkTurn,
      endSession,
      error,
      errorCode,
      interruptPartner,
      isAwaitingReply,
      isLive,
      isMuted,
      isPttSpeaking,
      livePartnerTranscript,
      liveUserTranscript,
      micLevel,
      noisyRoomDetected,
      requestRepeat,
      sendLiveText,
      startSession,
      status,
      toggleMute,
    ]
  );
}
