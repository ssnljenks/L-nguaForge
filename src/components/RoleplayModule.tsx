import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {IlrBaseLevel} from '../data/ilrSpeakingLevels';
import type {
  LiveInputMode,
  MissionConfig,
  OpiMessage,
  OpiSession,
  RoleplayScenarioPublic,
  TurnAssessment,
  VocabItem,
} from '../types';
import {getDialectInfo} from '../utils/ilrLogic';
import {normalizeLiveInputMode, normalizeLiveMicSensitivity} from '../utils/liveMicGate';
import {ROLEPLAY_DURATION_SECONDS} from '../utils/opiRoleplay';
import {fetchRoleplayScenario, requestRoleplayTurn} from '../services/api';
import {ApiRequestError} from '../services/http';
import {useGeminiLive} from '../hooks/useGeminiLive';
import {useSpeechSynthesis} from '../hooks/useSpeech';
import {type SaveVocabFn, useWordLookup} from '../hooks/useWordLookup';
import {createId} from '../utils/ids';
import {OpiCallScreen} from './opi/OpiCallScreen';
import {RoleplaySetupScreen} from './opi/RoleplaySetupScreen';

export interface RoleplayReplayRequest {
  scenario: RoleplayScenarioPublic;
  hiddenGoal: string;
  complication: string;
  token: number;
}

interface RoleplayModuleProps {
  config: MissionConfig;
  vocabItems: VocabItem[];
  initialLevel?: IlrBaseLevel;
  replayRequest?: RoleplayReplayRequest | null;
  onConsumeReplay?: () => void;
  onBackToTestPrep: () => void;
  onCallActiveChange?: (active: boolean) => void;
  onSaveVocab: SaveVocabFn;
  onCompleteSession: (session: OpiSession) => void;
  onUpdateConfig?: (patch: Partial<MissionConfig>) => void;
  onOpenPermissions?: () => void;
}

export const RoleplayModule: React.FC<RoleplayModuleProps> = ({
  config,
  vocabItems,
  initialLevel = 2,
  replayRequest,
  onConsumeReplay,
  onBackToTestPrep,
  onCallActiveChange,
  onSaveVocab,
  onCompleteSession,
  onUpdateConfig,
  onOpenPermissions,
}) => {
  const dialectInfo = getDialectInfo(config.language, config.dialect);
  const inputMode = normalizeLiveInputMode(config.liveInputMode);

  const [level, setLevel] = useState<IlrBaseLevel>(replayRequest?.scenario.level ?? initialLevel);
  const [scenario, setScenario] = useState<RoleplayScenarioPublic | null>(replayRequest?.scenario ?? null);
  const [knownTwist, setKnownTwist] = useState<{hiddenGoal: string; complication: string} | null>(
    replayRequest ? {hiddenGoal: replayRequest.hiddenGoal, complication: replayRequest.complication} : null
  );
  const [isLoadingScenario, setIsLoadingScenario] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  // Active call state (reuses OpiCallScreen)
  const [callActive, setCallActive] = useState(false);
  const [messages, setMessages] = useState<OpiMessage[]>([]);
  const [assessments, setAssessments] = useState<TurnAssessment[]>([]);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [sessionStartedAt, setSessionStartedAt] = useState<number | null>(null);
  const [complicationIntroduced, setComplicationIntroduced] = useState(false);
  const [draftResponse, setDraftResponse] = useState('');
  const [isHttpThinking, setIsHttpThinking] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);

  const wordLookup = useWordLookup({config, vocabItems, onSaveVocab, vocabSource: 'opi', omitDomain: true});
  const tts = useSpeechSynthesis();

  const callActiveRef = useRef(false);
  const inputModeRef = useRef<LiveInputMode>(inputMode);
  const scenarioRef = useRef<RoleplayScenarioPublic | null>(scenario);
  const messagesRef = useRef<OpiMessage[]>([]);
  const assessmentsRef = useRef<TurnAssessment[]>([]);
  const elapsedRef = useRef(0);
  const complicationRef = useRef(false);
  const httpOpeningAttemptedRef = useRef(false);
  const consumedReplayTokenRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);

  const live = useGeminiLive({
    onTurnComplete: (role, text) => {
      if (!callActiveRef.current) return;
      const clean = text.trim();
      const activeScenario = scenarioRef.current;
      if (!clean || !activeScenario) return;
      const workingLvl = activeScenario.level;
      const probeLvl = workingLvl === 1 ? 2 : 3;
      const msg: OpiMessage = {
        id: createId(role === 'user' ? 'rp-cand' : 'rp-ex'),
        role: role === 'user' ? 'candidate' : 'examiner',
        text: clean,
        timestamp: new Date().toISOString(),
        elapsedSeconds: elapsedRef.current,
        workingLevel: workingLvl,
        probeLevel: probeLvl,
        phase: 'roleplay',
      };
      const next = [...messagesRef.current, msg];
      messagesRef.current = next;
      setMessages(next);
    },
    onRoleplayState: (state) => {
      if (!callActiveRef.current) return;
      complicationRef.current = state.complicationIntroduced;
      setComplicationIntroduced(state.complicationIntroduced);
      if (state.assessment) {
        const nextAssessments = [...assessmentsRef.current, state.assessment];
        assessmentsRef.current = nextAssessments;
        setAssessments(nextAssessments);
      }
    },
    onErrorCode: (code, message) => {
      if (code === 'scenario_expired') {
        setCallError(`${message} Tap End call to see feedback on what you said so far.`);
      }
    },
  });

  useEffect(() => {
    inputModeRef.current = inputMode;
  }, [inputMode]);

  useEffect(() => {
    live.setMicSensitivity(normalizeLiveMicSensitivity(config.liveMicSensitivity));
  }, [config.liveMicSensitivity, live]);

  useEffect(() => {
    scenarioRef.current = scenario;
  }, [scenario]);

  useEffect(() => {
    callActiveRef.current = callActive;
    onCallActiveChange?.(callActive);
  }, [callActive, onCallActiveChange]);

  useEffect(() => {
    return () => {
      onCallActiveChange?.(false);
    };
  }, [onCallActiveChange]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    assessmentsRef.current = assessments;
  }, [assessments]);

  useEffect(() => {
    elapsedRef.current = elapsedSeconds;
  }, [elapsedSeconds]);

  useEffect(() => {
    complicationRef.current = complicationIntroduced;
  }, [complicationIntroduced]);

  // Apply explicit replay request cleanly when triggered from Debrief
  useEffect(() => {
    if (!replayRequest) return;
    if (consumedReplayTokenRef.current === replayRequest.token) return;
    consumedReplayTokenRef.current = replayRequest.token;
    setLevel(replayRequest.scenario.level);
    setScenario(replayRequest.scenario);
    setKnownTwist({hiddenGoal: replayRequest.hiddenGoal, complication: replayRequest.complication});
    setSetupError(null);
    onConsumeReplay?.();
  }, [replayRequest, onConsumeReplay]);

  const loadScenarioForLevel = useCallback(
    async (targetLevel: IlrBaseLevel) => {
      const seq = ++loadSeqRef.current;
      setIsLoadingScenario(true);
      setSetupError(null);
      try {
        const fetched = await fetchRoleplayScenario({
          language: config.language,
          dialect: dialectInfo.id,
          level: targetLevel,
        });
        if (seq !== loadSeqRef.current) return;
        setScenario(fetched);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setSetupError(err instanceof Error ? err.message : 'Unable to generate role-play scenario.');
      } finally {
        if (seq === loadSeqRef.current) setIsLoadingScenario(false);
      }
    },
    [config.language, dialectInfo.id]
  );

  // Load a scenario automatically whenever there is no active replay/scenario matching language/dialect/level
  useEffect(() => {
    if (callActive) return;
    if (
      scenario &&
      scenario.language === config.language &&
      scenario.dialect === dialectInfo.id &&
      scenario.level === level
    ) {
      return;
    }
    setKnownTwist(null);
    void loadScenarioForLevel(level);
  }, [callActive, config.language, dialectInfo.id, level, scenario, loadScenarioForLevel]);

  // Wall-clock elapsed timer while call is active
  useEffect(() => {
    if (sessionStartedAt === null || !callActive) return;
    const id = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - sessionStartedAt) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [sessionStartedAt, callActive]);

  const candidateTurns = useMemo(() => messages.filter((m) => m.role === 'candidate').length, [messages]);

  const speakFallbackCharacterTurn = useCallback(
    (text: string) => {
      if (!config.autoSpeakExaminer) return;
      tts.speak(text, {
        lang: dialectInfo.bcp47,
        rate: config.speechRate,
        voiceURI: config.voiceURI,
        natural: true,
        liveVoice: config.liveVoice,
        language: config.language,
        dialect: dialectInfo.id,
        persona: 'roleplay',
      });
    },
    [
      config.autoSpeakExaminer,
      config.language,
      config.liveVoice,
      config.speechRate,
      config.voiceURI,
      dialectInfo.bcp47,
      dialectInfo.id,
      tts,
    ]
  );

  const startLiveRoleplay = useCallback(
    (options: {
      activeScenario: RoleplayScenarioPublic;
      nextInputMode: LiveInputMode;
      elapsedSeconds: number;
      candidateTurnCount: number;
      complicationIntroduced: boolean;
      resumeHistory: Array<{role: 'examiner' | 'candidate'; text: string}>;
    }) => {
      const {activeScenario} = options;
      void live.startSession({
        mode: 'roleplay',
        language: config.language,
        dialect: dialectInfo.id,
        voiceName: config.liveVoice,
        micSensitivity: config.liveMicSensitivity,
        inputMode: options.nextInputMode,
        roleplay: {
          scenarioId: activeScenario.scenarioId,
          scenarioToken: activeScenario.scenarioToken,
          level: activeScenario.level,
          situationEnglish: activeScenario.situationEnglish,
          learnerGoal: activeScenario.learnerGoal,
          register: activeScenario.register,
          characterRole: activeScenario.characterRole,
          elapsedSeconds: options.elapsedSeconds,
          candidateTurnCount: options.candidateTurnCount,
          complicationIntroduced: options.complicationIntroduced,
          ...(knownTwist ? {knownHiddenGoal: knownTwist.hiddenGoal, knownComplication: knownTwist.complication} : {}),
          resumeHistory: options.resumeHistory,
        },
      });
    },
    [config.language, config.liveMicSensitivity, config.liveVoice, dialectInfo.id, knownTwist, live]
  );

  const launchHttpOpeningFallback = useCallback(async () => {
    const activeScenario = scenarioRef.current;
    if (!callActiveRef.current || !activeScenario) return;
    setIsHttpThinking(true);
    try {
      const openTurn = await requestRoleplayTurn({
        scenarioId: activeScenario.scenarioId,
        scenarioToken: activeScenario.scenarioToken,
        language: config.language,
        dialect: dialectInfo.id,
        level: activeScenario.level,
        situationEnglish: activeScenario.situationEnglish,
        learnerGoal: activeScenario.learnerGoal,
        register: activeScenario.register,
        characterRole: activeScenario.characterRole,
        candidateTurnCount: 0,
        elapsedSeconds: 0,
        complicationIntroduced: false,
        ...(knownTwist ? {knownHiddenGoal: knownTwist.hiddenGoal, knownComplication: knownTwist.complication} : {}),
        history: [],
        isOpening: true,
      });

      if (!callActiveRef.current) return;
      const workingLvl = activeScenario.level;
      const probeLvl = workingLvl === 1 ? 2 : 3;
      const openMsg: OpiMessage = {
        id: createId('rp-ex'),
        role: 'examiner',
        text: openTurn.characterText,
        timestamp: new Date().toISOString(),
        elapsedSeconds: 0,
        workingLevel: workingLvl,
        probeLevel: probeLvl,
        phase: 'roleplay',
        targetFunctionKey: openTurn.assessment.functionKey,
      };
      messagesRef.current = [openMsg];
      setMessages([openMsg]);
      complicationRef.current = openTurn.complicationIntroduced;
      setComplicationIntroduced(openTurn.complicationIntroduced);
      speakFallbackCharacterTurn(openTurn.characterText);
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'scenario_expired') {
        setCallError(`${err.message} Tap End call to see feedback on what you said so far.`);
      } else {
        setCallError(err instanceof Error ? err.message : 'Unable to start role-play call.');
      }
    } finally {
      setIsHttpThinking(false);
    }
  }, [config.language, dialectInfo.id, knownTwist, speakFallbackCharacterTurn]);

  // If live voice fails before opening greeting (e.g. mic blocked), open via HTTP so typing still works.
  useEffect(() => {
    if (!callActive) return;
    if (live.status !== 'error') return;
    if (live.errorCode === 'scenario_expired') return;
    if (messagesRef.current.length > 0 || httpOpeningAttemptedRef.current) return;
    httpOpeningAttemptedRef.current = true;
    void launchHttpOpeningFallback();
  }, [callActive, launchHttpOpeningFallback, live.errorCode, live.status]);

  const handleChangeLevel = (nextLevel: IlrBaseLevel) => {
    setLevel(nextLevel);
    setKnownTwist(null);
    setScenario(null);
  };

  const handleRefreshScenario = () => {
    setKnownTwist(null);
    void loadScenarioForLevel(level);
  };

  const handleStartCall = () => {
    if (!scenario || isHttpThinking) return;

    tts.stop();
    wordLookup.close();
    httpOpeningAttemptedRef.current = false;

    messagesRef.current = [];
    assessmentsRef.current = [];
    complicationRef.current = false;
    elapsedRef.current = 0;

    setMessages([]);
    setAssessments([]);
    setComplicationIntroduced(false);
    setDraftResponse('');
    setElapsedSeconds(0);
    setCallError(null);
    setSessionStartedAt(Date.now());
    callActiveRef.current = true;
    setCallActive(true);

    startLiveRoleplay({
      activeScenario: scenario,
      nextInputMode: inputModeRef.current,
      elapsedSeconds: 0,
      candidateTurnCount: 0,
      complicationIntroduced: false,
      resumeHistory: [],
    });
  };

  const handleReconnectLive = useCallback(() => {
    const activeScenario = scenarioRef.current;
    if (!callActiveRef.current || !activeScenario) return;
    tts.stop();
    setCallError(null);
    startLiveRoleplay({
      activeScenario,
      nextInputMode: inputModeRef.current,
      elapsedSeconds: elapsedRef.current,
      candidateTurnCount: messagesRef.current.filter((m) => m.role === 'candidate').length,
      complicationIntroduced: complicationRef.current,
      resumeHistory: messagesRef.current.slice(-14).map((m) => ({role: m.role, text: m.text})),
    });
  }, [startLiveRoleplay, tts]);

  const handleSendResponse = async (overrideText?: string) => {
    if (!scenario) return;
    const cleanText = (overrideText ?? draftResponse).trim();
    if (!cleanText || isHttpThinking) return;

    if (live.isLive && live.status !== 'connecting') {
      if (live.sendLiveText(cleanText)) {
        setDraftResponse('');
        setCallError(null);
        return;
      }
    }

    tts.stop();
    setDraftResponse('');
    setCallError(null);

    const currentElapsed = elapsedRef.current;
    const workingLvl = scenario.level;
    const probeLvl = workingLvl === 1 ? 2 : 3;

    const candidateMsg: OpiMessage = {
      id: createId('rp-cand'),
      role: 'candidate',
      text: cleanText,
      timestamp: new Date().toISOString(),
      elapsedSeconds: currentElapsed,
      workingLevel: workingLvl,
      probeLevel: probeLvl,
      phase: 'roleplay',
    };

    const nextMessages = [...messagesRef.current, candidateMsg];
    messagesRef.current = nextMessages;
    setMessages(nextMessages);
    setIsHttpThinking(true);

    try {
      const turn = await requestRoleplayTurn({
        scenarioId: scenario.scenarioId,
        scenarioToken: scenario.scenarioToken,
        language: config.language,
        dialect: dialectInfo.id,
        level: scenario.level,
        situationEnglish: scenario.situationEnglish,
        learnerGoal: scenario.learnerGoal,
        register: scenario.register,
        characterRole: scenario.characterRole,
        candidateTurnCount: candidateTurns + 1,
        elapsedSeconds: currentElapsed,
        complicationIntroduced: complicationRef.current,
        ...(knownTwist ? {knownHiddenGoal: knownTwist.hiddenGoal, knownComplication: knownTwist.complication} : {}),
        history: nextMessages.map((m) => ({role: m.role, text: m.text})),
        userMessage: cleanText,
      });

      const assessment: TurnAssessment = {
        functionKey: turn.assessment.functionKey,
        outcome: turn.assessment.outcome,
        evidence: turn.assessment.evidence,
        phase: 'roleplay',
        targetLevel: scenario.level,
      };
      const nextAssessments = [...assessmentsRef.current, assessment];
      assessmentsRef.current = nextAssessments;
      setAssessments(nextAssessments);
      complicationRef.current = turn.complicationIntroduced;
      setComplicationIntroduced(turn.complicationIntroduced);

      const charMsg: OpiMessage = {
        id: createId('rp-ex'),
        role: 'examiner',
        text: turn.characterText,
        timestamp: new Date().toISOString(),
        elapsedSeconds: elapsedRef.current,
        workingLevel: workingLvl,
        probeLevel: probeLvl,
        phase: 'roleplay',
        targetFunctionKey: turn.assessment.functionKey,
      };
      const updated = [...messagesRef.current, charMsg];
      messagesRef.current = updated;
      setMessages(updated);
      speakFallbackCharacterTurn(turn.characterText);
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === 'scenario_expired') {
        setCallError(`${err.message} Tap End call to see feedback on what you said so far.`);
      } else {
        messagesRef.current = messagesRef.current.filter((m) => m.id !== candidateMsg.id);
        setMessages((prev) => prev.filter((m) => m.id !== candidateMsg.id));
        setDraftResponse(cleanText);
        setCallError(
          `${err instanceof Error ? err.message : 'Role-play turn failed.'} Your answer is kept below: tap Send to try again.`
        );
      }
    } finally {
      setIsHttpThinking(false);
    }
  };

  const handleChangeInputMode = useCallback(
    (next: LiveInputMode) => {
      if (inputModeRef.current === next) return;
      inputModeRef.current = next;
      onUpdateConfig?.({liveInputMode: next});
      const activeScenario = scenarioRef.current;
      if (!callActiveRef.current || !activeScenario) return;
      if (live.isLive) {
        startLiveRoleplay({
          activeScenario,
          nextInputMode: next,
          elapsedSeconds: elapsedRef.current,
          candidateTurnCount: messagesRef.current.filter((m) => m.role === 'candidate').length,
          complicationIntroduced: complicationRef.current,
          resumeHistory: messagesRef.current.slice(-14).map((m) => ({role: m.role, text: m.text})),
        });
      }
    },
    [live.isLive, onUpdateConfig, startLiveRoleplay]
  );

  const handleRepeat = async () => {
    if (!scenario || isHttpThinking) return;
    if (live.isLive && live.status !== 'connecting') {
      if (live.requestRepeat()) return;
    }

    const lastChar = [...messagesRef.current].reverse().find((m) => m.role === 'examiner');
    if (!lastChar) return;

    tts.stop();
    setCallError(null);
    setIsHttpThinking(true);
    try {
      const turn = await requestRoleplayTurn({
        scenarioId: scenario.scenarioId,
        scenarioToken: scenario.scenarioToken,
        language: config.language,
        dialect: dialectInfo.id,
        level: scenario.level,
        situationEnglish: scenario.situationEnglish,
        learnerGoal: scenario.learnerGoal,
        register: scenario.register,
        characterRole: scenario.characterRole,
        candidateTurnCount: candidateTurns,
        elapsedSeconds: elapsedRef.current,
        complicationIntroduced: complicationRef.current,
        ...(knownTwist ? {knownHiddenGoal: knownTwist.hiddenGoal, knownComplication: knownTwist.complication} : {}),
        history: messagesRef.current.map((m) => ({role: m.role, text: m.text})),
        isRepeat: true,
        lastExaminerText: lastChar.text,
      });

      const workingLvl = scenario.level;
      const probeLvl = workingLvl === 1 ? 2 : 3;
      const repeatMsg: OpiMessage = {
        id: createId('rp-ex'),
        role: 'examiner',
        text: turn.characterText,
        timestamp: new Date().toISOString(),
        elapsedSeconds: elapsedRef.current,
        workingLevel: workingLvl,
        probeLevel: probeLvl,
        phase: 'roleplay',
      };
      const updated = [...messagesRef.current, repeatMsg];
      messagesRef.current = updated;
      setMessages(updated);
      speakFallbackCharacterTurn(turn.characterText);
    } catch {
      speakFallbackCharacterTurn(lastChar.text);
    } finally {
      setIsHttpThinking(false);
    }
  };

  const handleEndCall = async () => {
    if (!scenario) return;
    live.endSession();
    tts.stop();

    const finalDuration = Math.max(elapsedRef.current, messagesRef.current.length * 15);
    const sessionId = createId('rp');
    const workingLvl = scenario.level;
    const probeLvl = workingLvl === 1 ? 2 : 3;
    const finalMessages = [...messagesRef.current];
    const draft = draftResponse.trim();
    if (draft) {
      finalMessages.push({
        id: createId('rp-cand'),
        role: 'candidate',
        text: draft,
        timestamp: new Date().toISOString(),
        elapsedSeconds: elapsedRef.current,
        workingLevel: workingLvl,
        probeLevel: probeLvl,
        phase: 'roleplay',
      });
    }

    const capturedAssessments = [...assessmentsRef.current];
    setSessionStartedAt(null);
    callActiveRef.current = false;
    setCallActive(false);
    setDraftResponse('');

    const session: OpiSession = {
      id: sessionId,
      type: 'roleplay',
      language: config.language,
      dialect: config.dialect,
      mode: 'practice',
      focusLevel: scenario.level,
      durationTargetSeconds: ROLEPLAY_DURATION_SECONDS,
      hasLocalAudio: false,
      startedAt: new Date().toISOString(),
      durationSeconds: finalDuration,
      messages: finalMessages,
      assessments: capturedAssessments,
      roleplayScenario: scenario,
    };

    onCompleteSession(session);
  };

  const isLiveConnected = live.status === 'listening' || live.status === 'speaking';
  const isConnecting = live.status === 'connecting';
  const isThinking = isHttpThinking || live.isAwaitingReply;
  const isCharacterSpeaking = live.status === 'speaking' || tts.isSpeaking;
  const isListening =
    inputMode === 'push_to_talk' ? live.isPttSpeaking : live.status === 'listening' && !live.isMuted;

  if (callActive && scenario) {
    return (
      <OpiCallScreen
        config={config}
        mode="practice"
        workingLevel={scenario.level}
        probeLevel={scenario.level === 1 ? 2 : 3}
        elapsedSeconds={elapsedSeconds}
        phase="roleplay"
        messages={messages}
        isConnecting={isConnecting}
        isThinking={isThinking}
        isExaminerSpeaking={isCharacterSpeaking}
        isListening={isListening}
        isMuted={live.isMuted}
        micLevel={live.micLevel}
        aiLevel={live.aiLevel}
        hasLiveMicMeter={isLiveConnected}
        isLiveConnected={isLiveConnected}
        liveUserTranscript={live.liveUserTranscript}
        liveExaminerTranscript={live.livePartnerTranscript}
        sttError={live.errorCode === 'scenario_expired' ? null : live.error}
        onReconnectLive={live.errorCode === 'scenario_expired' ? undefined : handleReconnectLive}
        onOpenPermissions={onOpenPermissions}
        ttsUnsupported={!isLiveConnected && !tts.supported}
        ttsBlocked={!isLiveConnected && tts.blocked}
        onPlayBlocked={tts.playBlocked}
        onRetryStart={handleStartCall}
        apiError={callError}
        draftResponse={draftResponse}
        wordLookup={wordLookup}
        callTitle={`Role-play · Level ${scenario.level}`}
        speakerLabel={scenario.characterRole}
        situationReminder={{
          situationEnglish: scenario.situationEnglish,
          learnerGoal: scenario.learnerGoal,
          register: scenario.register,
          characterRole: scenario.characterRole,
        }}
        onChangeDraft={setDraftResponse}
        onSendResponse={handleSendResponse}
        onToggleMute={live.toggleMute}
        inputMode={inputMode}
        onChangeInputMode={handleChangeInputMode}
        onPttStart={live.beginPushToTalkTurn}
        onPttEnd={live.endPushToTalkTurn}
        onRepeatExaminer={handleRepeat}
        onEndCall={handleEndCall}
        onSpeakText={(text) =>
          tts.speak(text, {
            lang: dialectInfo.bcp47,
            rate: config.speechRate,
            voiceURI: config.voiceURI,
            natural: true,
            liveVoice: config.liveVoice,
            language: config.language,
            dialect: dialectInfo.id,
            persona: 'roleplay',
          })
        }
        onSaveVocab={onSaveVocab}
      />
    );
  }

  return (
    <RoleplaySetupScreen
      config={config}
      level={level}
      scenario={scenario}
      knownTwist={knownTwist}
      isLoadingScenario={isLoadingScenario}
      isStartingCall={isConnecting || isHttpThinking}
      error={setupError}
      onChangeLevel={handleChangeLevel}
      onRefreshScenario={handleRefreshScenario}
      onClearReplayTwist={() => setKnownTwist(null)}
      onBack={onBackToTestPrep}
      onStartCall={handleStartCall}
    />
  );
};
