import type {IncomingMessage, Server} from 'http';
import {
  ActivityHandling,
  EndSensitivity,
  type GoogleGenAI,
  type LiveServerMessage,
  Modality,
  StartSensitivity,
} from '@google/genai';
import {type RawData, WebSocket, WebSocketServer} from 'ws';
import type {ChatRegisterMode, LiveInputMode, LiveMicSensitivity} from '../src/types.ts';
import {CLASSIFICATION_REJECT_MESSAGE, findClassificationMarkingInTexts} from '../src/utils/classificationGuard.ts';
import {mergeTranscriptChunk} from '../src/utils/liveAudio.ts';
import {getServerVadConfig, normalizeLiveInputMode, normalizeLiveMicSensitivity} from '../src/utils/liveMicGate.ts';
import {LIVE_WS_MAX_PAYLOAD_BYTES, MODELS, type ServerConfig, VALID_LIVE_VOICES} from './config.ts';
import {toPublicError} from './errors.ts';
import {createGeminiGenerator, type GenerateStructured, getAiClient, getLiveAiClient} from './gemini.ts';
import {describeError, log, scrubText} from './logger.ts';
import {
  assessLiveOpiTurn,
  assessLiveRoleplayTurn,
  buildOpiLiveSystemInstruction,
  buildOpiOpeningTrigger,
  buildRepeatControlTrigger,
  buildRoleplayLiveSystemInstruction,
  buildRoleplayOpeningTrigger,
  type OpiLiveSessionState,
  resolveOpiLiveState,
  resolveRoleplayLiveState,
  type RoleplayLiveSessionState,
} from './opiLivePrompt.ts';
import {createDailyKeyedCounter} from './quota.ts';
import {createRoleplayTokenSealerFromEnv, type RoleplayTokenSealer} from './roleplayToken.ts';
import {getClientIp, isAllowedWebSocketOrigin, rejectUpgrade} from './security.ts';
import {
  analyzeLiveTalkTurn,
  buildTalkSystemPrompt,
  type LiveTalkTurnNote,
  resolveTalkSessionContext,
  type TalkSessionContext,
} from './talkPrompt.ts';
import {resolveTrainingContext, sanitizeString, validateRegisterMode} from './validation.ts';

/**
 * Real-time Gemini Live bidirectional voice bridge on /ws/live.
 *
 * Protocol (client -> server):
 *   {type:'start', mode?:'talk'|'opi'|'roleplay', language, dialect, domain?, tutorId?, sceneId?, workTalk?, slangLevel?, correctionMode?, registerMode?, voiceName, micSensitivity?, inputMode?, binaryAudio?, opi?, roleplay?}
 *   binary frame                     16 kHz mono Int16 little-endian PCM (mic audio)
 *   {type:'audio', data:<base64>}    legacy mic audio (older cached clients)
 *   {type:'activity_start'}          manual push-to-talk turn start (interrupts model if speaking)
 *   {type:'activity_end'}            manual push-to-talk turn end (commits learner turn)
 *   {type:'activity_cancel'}         aborts a locked push-to-talk burst without committing a turn
 *   {type:'repeat'}                  asks the examiner or role-play character to repeat their last line
 *   {type:'text', text}              typed turn
 *   {type:'stop'}
 * Protocol (server -> client):
 *   {type:'ready'|'input_transcript'|'output_transcript'|'talk_note'|'opi_state'|'roleplay_state'|'interrupted'|'turn_complete'|'error'|'closed', ...}
 *   binary frame (if start.binaryAudio) or {type:'audio', data:<base64>}: 24 kHz mono Int16 PCM
 */

type LiveSession = Awaited<ReturnType<GoogleGenAI['live']['connect']>>;

const LIVE_REGISTER_GUIDANCE: Record<ChatRegisterMode, string> = {
  everyday:
    'Keep your speech relaxed, warm, and natural for everyday back-and-forth conversation, using authentic regional phrasing.',
  debate: 'Engage in natural, thought-provoking discussion with nuanced perspectives and hypothetical follow-ups.',
  professional: 'Maintain a natural, collegial conversational tone, like talking with a fluent partner.',
};

const START_TIMEOUT_MS = 30_000;

/**
 * Talk notes are an extra `generate` call per tutor turn that the REST rate limiter never sees, so
 * each connection gets its own budget (REVIEW M-8): a small burst that refills slowly, a hard cap per
 * session, one note in flight at a time, and no note for very short learner turns ("Sí.", "Ok").
 */
export interface TalkNoteLimits {
  minUserWords: number;
  burst: number;
  refillMs: number;
  maxPerSession: number;
}

export const TALK_NOTE_LIMITS: Readonly<TalkNoteLimits> = {
  /** Learner turns with fewer words than this get no note. */
  minUserWords: 3,
  /** Notes available at once. */
  burst: 4,
  /** One more note becomes available every refillMs. */
  refillMs: 15_000,
  /** Hard cap per connection. */
  maxPerSession: 40,
};

export class TalkNoteBudget {
  private readonly limits: Pick<TalkNoteLimits, 'burst' | 'refillMs' | 'maxPerSession'>;
  private readonly now: () => number;
  private tokens: number;
  private used = 0;
  private lastRefill: number;

  // Plain fields, no parameter properties: production runs `node server.ts` with type stripping only.
  constructor(
    limits: Pick<TalkNoteLimits, 'burst' | 'refillMs' | 'maxPerSession'> = TALK_NOTE_LIMITS,
    now: () => number = Date.now
  ) {
    this.limits = limits;
    this.now = now;
    this.tokens = limits.burst;
    this.lastRefill = now();
  }

  /** Takes one note from the budget; false when none is available. */
  tryTake(): boolean {
    if (this.used >= this.limits.maxPerSession) return false;
    const t = this.now();
    const refilled = Math.floor((t - this.lastRefill) / this.limits.refillMs);
    if (refilled > 0) {
      this.tokens = Math.min(this.limits.burst, this.tokens + refilled);
      this.lastRefill += refilled * this.limits.refillMs;
    }
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    this.used += 1;
    return true;
  }
}

function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export interface LiveBridgeDeps {
  getClient: () => GoogleGenAI;
  generate?: GenerateStructured;
  roleplayTokens?: RoleplayTokenSealer;
  analyzeTalkTurn?: (ctx: TalkSessionContext, userText: string, tutorText: string) => Promise<LiveTalkTurnNote>;
  /** Per-connection Talk note / background assessment budget; defaults to TALK_NOTE_LIMITS. */
  createTalkNoteBudget?: () => TalkNoteBudget;
}

function buildSessionInstruction(
  msg: Record<string, unknown>,
  roleplayTokens: RoleplayTokenSealer
): {
  systemInstruction: string;
  voiceName: string;
  micSensitivity: LiveMicSensitivity;
  inputMode: LiveInputMode;
  talkContext: TalkSessionContext | null;
  opiState: OpiLiveSessionState | null;
  roleplayState: RoleplayLiveSessionState | null;
  openingTrigger: string | null;
} {
  const rawVoice = sanitizeString(msg.voiceName, 40);
  const requestedVoice = (VALID_LIVE_VOICES as readonly string[]).includes(rawVoice) ? rawVoice : 'Zephyr';
  const micSensitivity = normalizeLiveMicSensitivity(msg.micSensitivity);
  const inputMode = normalizeLiveInputMode(msg.inputMode);
  const sessionMode = msg.mode === 'opi' ? 'opi' : msg.mode === 'roleplay' ? 'roleplay' : 'talk';

  if (sessionMode === 'opi') {
    const opiState = resolveOpiLiveState(msg);
    return {
      systemInstruction: buildOpiLiveSystemInstruction(opiState),
      voiceName: requestedVoice,
      micSensitivity,
      inputMode,
      talkContext: null,
      opiState,
      roleplayState: null,
      openingTrigger: opiState.resumeHistory.length === 0 ? buildOpiOpeningTrigger(opiState) : null,
    };
  }

  if (sessionMode === 'roleplay') {
    const roleplayState = resolveRoleplayLiveState(msg, roleplayTokens);
    return {
      systemInstruction: buildRoleplayLiveSystemInstruction(roleplayState),
      voiceName: requestedVoice,
      micSensitivity,
      inputMode,
      talkContext: null,
      opiState: null,
      roleplayState,
      openingTrigger: roleplayState.resumeHistory.length === 0 ? buildRoleplayOpeningTrigger(roleplayState) : null,
    };
  }

  if (typeof msg.tutorId === 'string' && msg.tutorId.trim()) {
    const talkContext = resolveTalkSessionContext(msg);
    // Always enforce the tutor's gender-matched voice regardless of client config.liveVoice.
    const tutorVoice = talkContext.tutor.voiceName;
    return {
      systemInstruction: buildTalkSystemPrompt(talkContext, {channel: 'live'}),
      voiceName: tutorVoice,
      micSensitivity,
      inputMode,
      talkContext,
      opiState: null,
      roleplayState: null,
      openingTrigger: null,
    };
  }

  const {langName, dialectLabel, domainLabel} = resolveTrainingContext(msg);
  const registerMode = validateRegisterMode(msg.registerMode);
  const systemInstruction = `You are a natural, warm, native ${langName} (${dialectLabel}) voice conversation partner.
Speak strictly in ${langName} (${dialectLabel}) in a natural, conversational spoken cadence (2 to 4 crisp sentences per turn) so the back-and-forth flows just like a real phone call or live chat.
${LIVE_REGISTER_GUIDANCE[registerMode]}
STRICT LANGUAGE LOCK: You MUST speak ONLY ${langName} (${dialectLabel}) for the entire conversation. NEVER switch to French, Italian, English, or any other language—not even a single phrase—regardless of accent or unclear microphone audio.
BACKGROUND NOISE RULE: If the microphone picks up ambient sounds (birds, wind, traffic, background noise) instead of clear speech, do NOT invent a topic or switch languages; stay quiet or briefly ask in ${langName} to repeat.
The user's current operational domain context is "${domainLabel}", which you can touch on if they bring it up, or follow any topic they want to talk about.
If the user asks how to say something in ${langName} or slips into English for a word, smoothly give them the natural ${langName} expression in-voice and keep the conversation moving naturally without lecturing.
Greet the user briefly in ${langName} as soon as they speak, and always invite their next reply.`;
  return {
    systemInstruction,
    voiceName: requestedVoice,
    micSensitivity,
    inputMode,
    talkContext: null,
    opiState: null,
    roleplayState: null,
    openingTrigger: null,
  };
}

const defaultAnalyzeTalkTurn: NonNullable<LiveBridgeDeps['analyzeTalkTurn']> = (ctx, userText, tutorText) =>
  analyzeLiveTalkTurn({
    ctx,
    userText,
    tutorText,
    generate: createGeminiGenerator(getAiClient),
  });

export function attachLiveBridge(
  httpServer: Server,
  config: ServerConfig,
  deps: LiveBridgeDeps = {getClient: getLiveAiClient, analyzeTalkTurn: defaultAnalyzeTalkTurn}
): WebSocketServer {
  const sharedRoleplayTokens = deps.roleplayTokens ?? createRoleplayTokenSealerFromEnv();
  const sharedGenerate = deps.generate ?? createGeminiGenerator(getAiClient);
  const liveWss = new WebSocketServer({noServer: true, maxPayload: LIVE_WS_MAX_PAYLOAD_BYTES});
  const connectionsByIp = new Map<string, number>();
  const dailyStarts = createDailyKeyedCounter();
  let connectionCount = 0;

  httpServer.on('upgrade', (request, socket, head) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (pathname !== '/ws/live') {
      // Non-/ws/live upgrade requests (such as Vite dev HMR) are left untouched
      return;
    }
    if (!isAllowedWebSocketOrigin(request, config)) {
      log.warn('live_upgrade_rejected', {origin: scrubText(String(request.headers.origin ?? '(none)'), 120)});
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    liveWss.handleUpgrade(request, socket, head, (ws) => {
      liveWss.emit('connection', ws, request);
    });
  });

  liveWss.on('connection', (clientWs: WebSocket, request: IncomingMessage) => {
    const clientIp = getClientIp(request, config.trustProxyHops);
    let liveSession: LiveSession | null = null;
    let isClosing = false;
    let sessionStarted = false;
    let binaryAudio = false;
    let activeInputMode: LiveInputMode = 'hands_free';
    let manualActivityOpen = false;
    let modelTurnInFlight = false;
    let suppressCurrentModelTurn = false;
    let sessionTimer: NodeJS.Timeout | null = null;
    let activeTalkContext: TalkSessionContext | null = null;
    let activeOpiState: OpiLiveSessionState | null = null;
    let activeRoleplayState: RoleplayLiveSessionState | null = null;
    let currentUserTranscript = '';
    let currentTutorTranscript = '';
    const talkNoteBudget = deps.createTalkNoteBudget?.() ?? new TalkNoteBudget();
    let talkNoteInFlight = false;
    let assessmentInFlight = false;

    const sendJson = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) clientWs.send(JSON.stringify(payload));
    };

    const sendAudio = (base64Pcm: string) => {
      if (clientWs.readyState !== WebSocket.OPEN) return;
      if (binaryAudio) clientWs.send(Buffer.from(base64Pcm, 'base64'), {binary: true});
      else clientWs.send(JSON.stringify({type: 'audio', data: base64Pcm}));
    };

    // Concurrency caps protect the Gemini quota: live audio sessions are the most expensive calls.
    const ipCount = connectionsByIp.get(clientIp) ?? 0;
    if (connectionCount >= config.maxLiveSessions || ipCount >= config.maxLiveSessionsPerIp) {
      sendJson({
        type: 'error',
        error:
          ipCount >= config.maxLiveSessionsPerIp
            ? 'You already have the maximum number of live voice sessions open. Close another session and try again.'
            : 'Live voice is at capacity right now. Please try again in a few minutes.',
      });
      clientWs.close(1013, 'Try again later');
      return;
    }
    if (!dailyStarts.tryTake(clientIp, config.liveDailySessionsPerIp)) {
      log.warn('live_daily_cap_reached');
      sendJson({
        type: 'error',
        error:
          'You have reached the daily limit for live voice sessions during testing. It resets at 00:00 UTC. Text chat still works.',
      });
      clientWs.close(1013, 'Daily limit reached');
      return;
    }
    connectionCount += 1;
    connectionsByIp.set(clientIp, ipCount + 1);
    let released = false;
    const releaseSlot = () => {
      if (released) return;
      released = true;
      connectionCount = Math.max(0, connectionCount - 1);
      const remaining = (connectionsByIp.get(clientIp) ?? 1) - 1;
      if (remaining > 0) connectionsByIp.set(clientIp, remaining);
      else connectionsByIp.delete(clientIp);
    };

    // Drop sockets that never send a start message.
    const startTimeout = setTimeout(() => {
      if (!sessionStarted) clientWs.close(1008, 'Session start timeout');
    }, START_TIMEOUT_MS);
    startTimeout.unref();

    const closeLiveSession = () => {
      if (isClosing) return;
      isClosing = true;
      clearTimeout(startTimeout);
      if (sessionTimer) {
        clearTimeout(sessionTimer);
        sessionTimer = null;
      }
      releaseSlot();
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore close errors
        }
        liveSession = null;
      }
    };

    const forwardAudio = (base64Pcm: string) => {
      if (!liveSession || !base64Pcm) return;
      // In Push-to-Talk mode, drop any stray audio frames that arrive while the manual turn is closed.
      if (activeInputMode === 'push_to_talk' && !manualActivityOpen) return;
      try {
        liveSession.sendRealtimeInput({audio: {data: base64Pcm, mimeType: 'audio/pcm;rate=16000'}});
      } catch {
        // Ignore frames sent during teardown
      }
    };

    const signalActivityStart = () => {
      if (!liveSession || activeInputMode !== 'push_to_talk' || manualActivityOpen) return;
      manualActivityOpen = true;
      try {
        liveSession.sendRealtimeInput({activityStart: {}});
      } catch {
        manualActivityOpen = false;
      }
    };

    const signalActivityEnd = () => {
      if (!liveSession || activeInputMode !== 'push_to_talk' || !manualActivityOpen) return;
      manualActivityOpen = false;
      try {
        liveSession.sendRealtimeInput({activityEnd: {}});
      } catch {
        // Ignore errors during teardown
      }
    };

    const signalActivityCancel = () => {
      if (activeInputMode !== 'push_to_talk') return;
      manualActivityOpen = false;
      currentUserTranscript = '';
    };

    const signalInterrupt = () => {
      if (!liveSession || isClosing || activeInputMode !== 'hands_free') return;
      if (modelTurnInFlight) {
        suppressCurrentModelTurn = true;
      }
      currentTutorTranscript = '';
    };

    const signalRepeat = () => {
      if (!liveSession || isClosing) return;
      const langName = activeOpiState?.langName ?? activeRoleplayState?.langName ?? 'the target language';
      const trigger = buildRepeatControlTrigger(langName, activeRoleplayState?.register);
      // Do not record the internal repeat instruction as a learner turn.
      currentUserTranscript = '';
      try {
        liveSession.sendClientContent({turns: [{role: 'user', parts: [{text: trigger}]}], turnComplete: true});
      } catch {
        // Ignore errors during teardown
      }
    };

    const pushUpdatedLiveInstruction = (nextInstruction: string) => {
      if (!liveSession || isClosing) return;
      const sessionWithUpdate = liveSession as LiveSession & {
        sendContextUpdate?: (params: {systemInstruction: string}) => void;
      };
      if (typeof sessionWithUpdate.sendContextUpdate !== 'function') return;
      try {
        sessionWithUpdate.sendContextUpdate({systemInstruction: nextInstruction});
      } catch {
        // Context update is best-effort and must never disrupt the live voice stream
      }
    };

    const maybeHandleCompletedTurn = () => {
      const userSnap = currentUserTranscript.trim();
      const tutorSnap = currentTutorTranscript.trim();
      if (!tutorSnap) return;
      currentUserTranscript = '';
      currentTutorTranscript = '';
      if (isClosing) return;

      // 1. OPI live background turn assessment + deterministic ILR phase steering
      if (activeOpiState) {
        if (!userSnap || assessmentInFlight || !talkNoteBudget.tryTake()) return;
        const opiState = activeOpiState;
        assessmentInFlight = true;
        void assessLiveOpiTurn({
          state: opiState,
          userText: userSnap,
          examinerText: tutorSnap,
          generate: sharedGenerate,
        })
          .then((result) => {
            if (isClosing || clientWs.readyState !== WebSocket.OPEN) return;
            if (result.contextChanged) {
              pushUpdatedLiveInstruction(buildOpiLiveSystemInstruction(opiState));
            }
            sendJson({
              type: 'opi_state',
              phase: result.phase,
              workingLevel: result.workingLevel,
              probeLevel: result.probeLevel,
              targetFunctionKey: result.targetFunctionKey,
              lastTurnAssessment: result.lastTurnAssessment,
              nextReason: result.nextReason,
            });
          })
          .catch(() => {
            // Assessment is non-blocking and must never interrupt the live interview
          })
          .finally(() => {
            assessmentInFlight = false;
          });
        return;
      }

      // 2. Role-play live background pacing + complication trigger (hidden details stay strictly server-side)
      if (activeRoleplayState) {
        if (!userSnap || assessmentInFlight || !talkNoteBudget.tryTake()) return;
        const rpState = activeRoleplayState;
        assessmentInFlight = true;
        void assessLiveRoleplayTurn({
          state: rpState,
          userText: userSnap,
          characterText: tutorSnap,
          generate: sharedGenerate,
        })
          .then((result) => {
            if (isClosing || clientWs.readyState !== WebSocket.OPEN) return;
            if (result.contextChanged) {
              pushUpdatedLiveInstruction(buildRoleplayLiveSystemInstruction(rpState));
            }
            sendJson({
              type: 'roleplay_state',
              stage: result.stage,
              complicationIntroduced: result.complicationIntroduced,
              resolved: result.resolved,
              assessment: result.assessment,
            });
          })
          .catch(() => {
            // Assessment is non-blocking and must never interrupt the live role-play
          })
          .finally(() => {
            assessmentInFlight = false;
          });
        return;
      }

      // 3. Talk live side-note extraction (unchanged)
      const ctx = activeTalkContext;
      const analyzer = deps.analyzeTalkTurn ?? defaultAnalyzeTalkTurn;
      if (!ctx) return;
      if (countWords(userSnap) < TALK_NOTE_LIMITS.minUserWords) return;
      if (talkNoteInFlight || !talkNoteBudget.tryTake()) return;

      talkNoteInFlight = true;
      void analyzer(ctx, userSnap, tutorSnap)
        .then((note) => {
          if (isClosing || clientWs.readyState !== WebSocket.OPEN) return;
          if (note.recastNote || note.pickedUp.length > 0) {
            sendJson({
              type: 'talk_note',
              ...(note.recastNote ? {recastNote: note.recastNote} : {}),
              pickedUp: note.pickedUp,
            });
          }
        })
        .catch(() => {
          // Side-note extraction is best-effort and must never disrupt the voice stream
        })
        .finally(() => {
          talkNoteInFlight = false;
        });
    };

    const startSession = async (msg: Record<string, unknown>) => {
      if (liveSession || sessionStarted || isClosing) return;
      sessionStarted = true;
      binaryAudio = msg.binaryAudio === true;
      clearTimeout(startTimeout);
      try {
        const {
          systemInstruction,
          voiceName,
          micSensitivity,
          inputMode,
          talkContext,
          opiState,
          roleplayState,
          openingTrigger,
        } = buildSessionInstruction(msg, sharedRoleplayTokens);
        const vad = getServerVadConfig(micSensitivity);
        activeInputMode = inputMode;
        manualActivityOpen = false;
        activeTalkContext = talkContext;
        activeOpiState = opiState;
        activeRoleplayState = roleplayState;
        const realtimeInputConfig =
          inputMode === 'push_to_talk'
            ? {
                automaticActivityDetection: {
                  disabled: true,
                },
                activityHandling: ActivityHandling.START_OF_ACTIVITY_INTERRUPTS,
              }
            : {
                automaticActivityDetection: {
                  startOfSpeechSensitivity:
                    vad.startSensitivity === 'high'
                      ? StartSensitivity.START_SENSITIVITY_HIGH
                      : StartSensitivity.START_SENSITIVITY_LOW,
                  endOfSpeechSensitivity:
                    vad.endSensitivity === 'high'
                      ? EndSensitivity.END_SENSITIVITY_HIGH
                      : EndSensitivity.END_SENSITIVITY_LOW,
                  prefixPaddingMs: vad.prefixPaddingMs,
                  silenceDurationMs: vad.silenceDurationMs,
                },
                activityHandling: vad.allowInterruption
                  ? ActivityHandling.START_OF_ACTIVITY_INTERRUPTS
                  : ActivityHandling.NO_INTERRUPTION,
              };
        const session = await deps.getClient().live.connect({
          model: MODELS.live,
          config: {
            responseModalities: [Modality.AUDIO],
            speechConfig: {voiceConfig: {prebuiltVoiceConfig: {voiceName}}},
            realtimeInputConfig,
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            systemInstruction,
          },
          callbacks: {
            onmessage: (message: LiveServerMessage) => {
              const content = message.serverContent;
              if (content?.inputTranscription?.text) {
                suppressCurrentModelTurn = false;
                currentUserTranscript = mergeTranscriptChunk(currentUserTranscript, content.inputTranscription.text);
                sendJson({type: 'input_transcript', text: content.inputTranscription.text});
              }
              if (content?.outputTranscription?.text) {
                modelTurnInFlight = true;
                if (!suppressCurrentModelTurn) {
                  currentTutorTranscript = mergeTranscriptChunk(
                    currentTutorTranscript,
                    content.outputTranscription.text
                  );
                  sendJson({type: 'output_transcript', text: content.outputTranscription.text});
                }
              }
              for (const part of content?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  modelTurnInFlight = true;
                  if (!suppressCurrentModelTurn) sendAudio(part.inlineData.data);
                }
              }
              if (content?.interrupted) {
                modelTurnInFlight = false;
                suppressCurrentModelTurn = false;
                sendJson({type: 'interrupted'});
              }
              if (content?.turnComplete) {
                const wasSuppressed = suppressCurrentModelTurn;
                modelTurnInFlight = false;
                suppressCurrentModelTurn = false;
                sendJson({type: 'turn_complete'});
                if (!wasSuppressed) maybeHandleCompletedTurn();
              }
            },
            onerror: (err) => {
              log.error('live_upstream_error', describeError(err));
              const pub = toPublicError(err);
              sendJson({type: 'error', error: pub.message, ...(pub.code ? {code: pub.code} : {})});
            },
            onclose: (event) => {
              const rawEvent = event as {code?: number; reason?: string} | undefined;
              liveSession = null;
              if (rawEvent?.reason) {
                // Upstream close reasons can contain provider details; log them, don't forward them.
                log.warn('live_upstream_closed', {
                  code: rawEvent.code,
                  reason: scrubText(String(rawEvent.reason), 120),
                });
              }
              sendJson({type: 'closed', code: typeof rawEvent?.code === 'number' ? rawEvent.code : undefined});
            },
          },
        });

        if (isClosing) {
          session.close();
          return;
        }
        liveSession = session;
        if (config.maxLiveSessionMinutes > 0) {
          sessionTimer = setTimeout(() => {
            sendJson({
              type: 'error',
              error: `Live voice sessions are limited to ${config.maxLiveSessionMinutes} minutes. ${activeOpiState || activeRoleplayState ? 'Tap Reconnect voice' : 'Tap Start Live Voice'} to begin a new one.`,
            });
            closeLiveSession();
            clientWs.close(1000, 'Session time limit reached');
          }, config.maxLiveSessionMinutes * 60_000);
          sessionTimer.unref();
        }
        sendJson({
          type: 'ready',
          voiceName,
          micSensitivity,
          inputMode,
          ...(opiState
            ? {
                opiState: {
                  phase: opiState.phase,
                  workingLevel: opiState.workingLevel,
                  probeLevel: opiState.probeLevel,
                  targetFunctionKey: opiState.currentFunctionKey,
                },
              }
            : {}),
          ...(roleplayState
            ? {
                roleplayState: {
                  stage: roleplayState.stage,
                  complicationIntroduced: roleplayState.complicationIntroduced,
                  resolved: roleplayState.resolved,
                },
              }
            : {}),
        });
        // For fresh OPI & Role-play calls, prompt the examiner/character to speak the opening greeting right away.
        if (openingTrigger) {
          try {
            session.sendClientContent({turns: [{role: 'user', parts: [{text: openingTrigger}]}], turnComplete: true});
          } catch {
            // Ignore send errors during teardown
          }
        }
      } catch (err) {
        log.error('live_start_failed', describeError(err));
        const pub = toPublicError(err);
        sendJson({type: 'error', error: pub.message, ...(pub.code ? {code: pub.code} : {})});
        closeLiveSession();
      }
    };

    clientWs.on('message', (rawData: RawData, isBinary: boolean) => {
      if (isBinary) {
        const bytes = Array.isArray(rawData) ? Buffer.concat(rawData) : Buffer.from(rawData as ArrayBuffer);
        // PCM16 frames must have an even byte length.
        if (bytes.length > 0 && bytes.length % 2 === 0) forwardAudio(bytes.toString('base64'));
        return;
      }

      let msg: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawData.toString());
        if (!parsed || typeof parsed !== 'object') return;
        msg = parsed as Record<string, unknown>;
      } catch {
        return;
      }

      switch (msg.type) {
        case 'start':
          void startSession(msg);
          return;
        case 'audio':
          if (typeof msg.data === 'string') forwardAudio(msg.data);
          return;
        case 'activity_start':
          signalActivityStart();
          return;
        case 'activity_end':
          signalActivityEnd();
          return;
        case 'activity_cancel':
          signalActivityCancel();
          return;
        case 'interrupt':
          signalInterrupt();
          return;
        case 'repeat':
          signalRepeat();
          return;
        case 'text': {
          const cleanText = sanitizeString(msg.text, 2000);
          // Typed text goes straight to Gemini, so it gets the same guard as REST (REVIEW H-4).
          // Rejection is non-fatal: the voice session keeps running.
          if (cleanText && findClassificationMarkingInTexts([cleanText])) {
            sendJson({type: 'text_rejected', error: CLASSIFICATION_REJECT_MESSAGE});
            return;
          }
          if (cleanText && liveSession) {
            currentUserTranscript = cleanText;
            try {
              liveSession.sendClientContent({turns: [{role: 'user', parts: [{text: cleanText}]}], turnComplete: true});
            } catch {
              // Ignore errors during teardown
            }
          }
          return;
        }
        case 'stop':
          closeLiveSession();
          return;
        default:
          return;
      }
    });

    clientWs.on('close', closeLiveSession);
    clientWs.on('error', closeLiveSession);
  });

  return liveWss;
}
