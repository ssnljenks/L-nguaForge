import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {getFunctionLevel, type IlrFunctionKey} from '../data/ilrSpeakingLevels';
import type {
  BriefItem,
  LiveInputMode,
  MissionConfig,
  OpiCallMode,
  OpiFocusLevel,
  OpiMessage,
  OpiPhase,
  OpiProbeLevel,
  OpiSession,
  OpiTopicSource,
  OpiWorkingLevel,
  RoleplayScenarioPublic,
  TurnAssessment,
  VocabItem,
} from '../types';
import {getDialectInfo} from '../utils/ilrLogic';
import {normalizeLiveInputMode, normalizeLiveMicSensitivity} from '../utils/liveMicGate';
import {
  determineNextOpiStep,
  OPI_STANDARD_DURATION_SECONDS,
  OPI_TARGETED_RETRY_DURATION_SECONDS,
} from '../utils/opiLogic';
import {fetchRoleplayScenario, requestOpiTurn, requestRoleplayTurn} from '../services/api';
import {ApiRequestError} from '../services/http';
import {useGeminiLive} from '../hooks/useGeminiLive';
import {useSpeechSynthesis} from '../hooks/useSpeech';
import {type SaveVocabFn, useWordLookup} from '../hooks/useWordLookup';
import {createId} from '../utils/ids';
import {OpiSetupScreen} from './opi/OpiSetupScreen';
import {OpiCallScreen} from './opi/OpiCallScreen';

export interface TargetedRetryRequest {
  functionKey: IlrFunctionKey;
  token: number;
}

interface OpiSimulatorModuleProps {
  config: MissionConfig;
  vocabItems: VocabItem[];
  briefStory?: BriefItem | null;
  targetedRetryRequest?: TargetedRetryRequest | null;
  onConsumeTargetedRetry?: () => void;
  onCallActiveChange?: (active: boolean) => void;
  onSaveVocab: SaveVocabFn;
  onCompleteSession: (session: OpiSession) => void;
  onUpdateConfig?: (patch: Partial<MissionConfig>) => void;
  onOpenPermissions?: () => void;
}

export const OpiSimulatorModule: React.FC<OpiSimulatorModuleProps> = ({
  config,
  vocabItems,
  briefStory,
  targetedRetryRequest,
  onConsumeTargetedRetry,
  onCallActiveChange,
  onSaveVocab,
  onCompleteSession,
  onUpdateConfig,
  onOpenPermissions,
}) => {
  const dialectInfo = getDialectInfo(config.language, config.dialect);
  const inputMode = normalizeLiveInputMode(config.liveInputMode);

  // Setup preferences — Exam mode default, Focus adaptive default, Role-play ON default, Examiner's choice default
  const [callMode, setCallMode] = useState<OpiCallMode>('exam');
  const [focusLevel, setFocusLevel] = useState<OpiFocusLevel>('adaptive');
  const [includeRoleplay, setIncludeRoleplay] = useState(true);
  const [topicSource, setTopicSource] = useState<OpiTopicSource>(briefStory ? 'brief' : 'examiner_choice');
  const [prevStoryId, setPrevStoryId] = useState(briefStory?.id);

  if (briefStory && briefStory.id !== prevStoryId) {
    setPrevStoryId(briefStory.id);
    setTopicSource('brief');
  }

  // Active call state
  const [callActive, setCallActive] = useState(false);
  const [activeTargetFunction, setActiveTargetFunction] = useState<IlrFunctionKey | undefined>(undefined);
  const [durationTargetSeconds, setDurationTargetSeconds] = useState<number>(OPI_STANDARD_DURATION_SECONDS);
  const [messages, setMessages] = useState<OpiMessage[]>([]);
  const [assessments, setAssessments] = useState<TurnAssessment[]>([]);
  const [workingLevel, setWorkingLevel] = useState<OpiWorkingLevel>(2);
  const [probeLevel, setProbeLevel] = useState<OpiProbeLevel>(3);
  const [phase, setPhase] = useState<OpiPhase>('warmup');
  const [currentFunctionKey, setCurrentFunctionKey] = useState<IlrFunctionKey | undefined>(undefined);
  const [roleplayDone, setRoleplayDone] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [sessionStartedAt, setSessionStartedAt] = useState<number | null>(null);
  const [draftResponse, setDraftResponse] = useState('');
  const [isHttpThinking, setIsHttpThinking] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);

  const wordLookup = useWordLookup({config, vocabItems, onSaveVocab, vocabSource: 'opi', omitDomain: true});
  const tts = useSpeechSynthesis();

  const callActiveRef = useRef(false);
  const inputModeRef = useRef<LiveInputMode>(inputMode);
  const messagesRef = useRef<OpiMessage[]>([]);
  const assessmentsRef = useRef<TurnAssessment[]>([]);
  const elapsedRef = useRef(0);
  const phaseRef = useRef<OpiPhase>('warmup');
  const workingLevelRef = useRef<OpiWorkingLevel>(2);
  const probeLevelRef = useRef<OpiProbeLevel>(3);
  const currentFunctionKeyRef = useRef<IlrFunctionKey | undefined>(undefined);
  const activeTargetFunctionRef = useRef<IlrFunctionKey | undefined>(undefined);
  const durationTargetSecondsRef = useRef<number>(OPI_STANDARD_DURATION_SECONDS);
  const roleplayDoneRef = useRef(false);
  const activeRoleplayRef = useRef<RoleplayScenarioPublic | null>(null);
  const roleplayTurnsCountRef = useRef(0);
  const roleplayComplicationRef = useRef(false);
  const roleplayResolvedRef = useRef(false);
  const httpOpeningAttemptedRef = useRef(false);
  const lastConsumedRetryTokenRef = useRef<number | null>(null);

  const live = useGeminiLive({
    onTurnComplete: (role, text) => {
      if (!callActiveRef.current) return;
      const clean = text.trim();
      if (!clean) return;
      const msg: OpiMessage = {
        id: createId(role === 'user' ? 'opi-cand' : 'opi-ex'),
        role: role === 'user' ? 'candidate' : 'examiner',
        text: clean,
        timestamp: new Date().toISOString(),
        elapsedSeconds: elapsedRef.current,
        workingLevel: workingLevelRef.current,
        probeLevel: probeLevelRef.current,
        phase: phaseRef.current,
        targetFunctionKey: currentFunctionKeyRef.current,
      };
      const next = [...messagesRef.current, msg];
      messagesRef.current = next;
      setMessages(next);
    },
    onOpiState: (state) => {
      if (!callActiveRef.current) return;
      const prevPhase = phaseRef.current;
      phaseRef.current = state.phase;
      workingLevelRef.current = state.workingLevel;
      probeLevelRef.current = state.probeLevel;
      setPhase(state.phase);
      setWorkingLevel(state.workingLevel);
      setProbeLevel(state.probeLevel);
      if (state.targetFunctionKey) {
        currentFunctionKeyRef.current = state.targetFunctionKey;
        setCurrentFunctionKey(state.targetFunctionKey);
      }
      if (prevPhase === 'roleplay' && state.phase !== 'roleplay' && !roleplayDoneRef.current) {
        roleplayDoneRef.current = true;
        setRoleplayDone(true);
      }
      if (state.lastTurnAssessment && state.lastTurnAssessment.phase !== 'warmup') {
        const nextAssessments = [...assessmentsRef.current, state.lastTurnAssessment];
        assessmentsRef.current = nextAssessments;
        setAssessments(nextAssessments);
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
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    workingLevelRef.current = workingLevel;
  }, [workingLevel]);

  useEffect(() => {
    probeLevelRef.current = probeLevel;
  }, [probeLevel]);

  useEffect(() => {
    currentFunctionKeyRef.current = currentFunctionKey;
  }, [currentFunctionKey]);

  useEffect(() => {
    activeTargetFunctionRef.current = activeTargetFunction;
  }, [activeTargetFunction]);

  useEffect(() => {
    durationTargetSecondsRef.current = durationTargetSeconds;
  }, [durationTargetSeconds]);

  useEffect(() => {
    roleplayDoneRef.current = roleplayDone;
  }, [roleplayDone]);

  // Wall-clock elapsed timer while call is active
  useEffect(() => {
    if (sessionStartedAt === null || !callActive) return;
    const id = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - sessionStartedAt) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [sessionStartedAt, callActive]);

  const candidateTurns = useMemo(() => messages.filter((m) => m.role === 'candidate').length, [messages]);

  const speakFallbackExaminerTurn = useCallback(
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
        persona: 'examiner',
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

  const startLiveSession = useCallback(
    (options: {
      nextInputMode: LiveInputMode;
      phase: OpiPhase;
      workingLevel: OpiWorkingLevel;
      probeLevel: OpiProbeLevel;
      targetFunctionKey?: IlrFunctionKey;
      durationTargetSeconds: number;
      elapsedSeconds: number;
      candidateTurnCount: number;
      roleplayDone: boolean;
      resumeHistory: Array<{role: 'examiner' | 'candidate'; text: string}>;
    }) => {
      const effectiveFocus: OpiFocusLevel = callMode === 'exam' ? 'adaptive' : focusLevel;
      void live.startSession({
        mode: 'opi',
        language: config.language,
        dialect: dialectInfo.id,
        voiceName: config.liveVoice,
        micSensitivity: config.liveMicSensitivity,
        inputMode: options.nextInputMode,
        opi: {
          focusLevel: effectiveFocus,
          includeRoleplay,
          roleplayDone: options.roleplayDone,
          topicSource,
          briefStory:
            topicSource === 'brief' && briefStory
              ? {
                  title: briefStory.title,
                  summary: briefStory.summary,
                  orientationLine: briefStory.orientationLine,
                  topic: briefStory.topic,
                }
              : undefined,
          targetFunctionKey: options.targetFunctionKey,
          durationTargetSeconds: options.durationTargetSeconds,
          phase: options.phase,
          workingLevel: options.workingLevel,
          probeLevel: options.probeLevel,
          elapsedSeconds: options.elapsedSeconds,
          candidateTurnCount: options.candidateTurnCount,
          resumeHistory: options.resumeHistory,
        },
      });
    },
    [
      briefStory,
      callMode,
      config.language,
      config.liveMicSensitivity,
      config.liveVoice,
      dialectInfo.id,
      focusLevel,
      includeRoleplay,
      live,
      topicSource,
    ]
  );

  const launchHttpOpeningFallback = useCallback(async () => {
    if (!callActiveRef.current) return;
    const effectiveFocus: OpiFocusLevel = callMode === 'exam' ? 'adaptive' : focusLevel;
    setIsHttpThinking(true);
    try {
      const turn = await requestOpiTurn({
        language: config.language,
        dialect: dialectInfo.id,
        phase: phaseRef.current,
        workingLevel: workingLevelRef.current,
        probeLevel: probeLevelRef.current,
        focusLevel: effectiveFocus,
        includeRoleplay,
        roleplayDone: roleplayDoneRef.current,
        topicSource,
        briefStory: topicSource === 'brief' && briefStory ? briefStory : undefined,
        targetFunctionKey: activeTargetFunctionRef.current,
        assessments: [],
        elapsedSeconds: 0,
        durationTargetSeconds: durationTargetSecondsRef.current,
        candidateTurnCount: 0,
        history: [],
        isOpening: true,
      });

      if (!callActiveRef.current) return;
      const openingMsg: OpiMessage = {
        id: createId('opi-ex'),
        role: 'examiner',
        text: turn.examinerText,
        timestamp: new Date().toISOString(),
        elapsedSeconds: 0,
        workingLevel: turn.workingLevel,
        probeLevel: turn.probeLevel,
        phase: turn.phase,
        targetFunctionKey: turn.targetFunctionKey,
        probeReason: turn.nextReason,
      };
      messagesRef.current = [openingMsg];
      setMessages([openingMsg]);
      workingLevelRef.current = turn.workingLevel;
      probeLevelRef.current = turn.probeLevel;
      phaseRef.current = turn.phase;
      currentFunctionKeyRef.current = turn.targetFunctionKey;
      setWorkingLevel(turn.workingLevel);
      setProbeLevel(turn.probeLevel);
      setPhase(turn.phase);
      setCurrentFunctionKey(turn.targetFunctionKey);
      speakFallbackExaminerTurn(turn.examinerText);
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Unable to start OPI call.');
    } finally {
      setIsHttpThinking(false);
    }
  }, [
    briefStory,
    callMode,
    config.language,
    dialectInfo.id,
    focusLevel,
    includeRoleplay,
    speakFallbackExaminerTurn,
    topicSource,
  ]);

  // If live voice fails before the examiner's opening greeting arrives (e.g. mic blocked), fetch the opening via HTTP so typing still works.
  useEffect(() => {
    if (!callActive) return;
    if (live.status !== 'error') return;
    if (messagesRef.current.length > 0 || httpOpeningAttemptedRef.current) return;
    httpOpeningAttemptedRef.current = true;
    void launchHttpOpeningFallback();
  }, [callActive, launchHttpOpeningFallback, live.status]);

  const launchCall = useCallback(
    (options?: {targetFunctionKey?: IlrFunctionKey}) => {
      const targetFn = options?.targetFunctionKey;
      const targetDuration = targetFn ? OPI_TARGETED_RETRY_DURATION_SECONDS : OPI_STANDARD_DURATION_SECONDS;
      const effectiveFocus: OpiFocusLevel = callMode === 'exam' ? 'adaptive' : focusLevel;
      const initStep = determineNextOpiStep({
        elapsedSeconds: 0,
        candidateTurnCount: 0,
        currentPhase: targetFn ? 'probe' : 'warmup',
        workingLevel: effectiveFocus === 'adaptive' ? 2 : effectiveFocus,
        focusLevel: effectiveFocus,
        includeRoleplay,
        roleplayDone: false,
        assessments: [],
        durationTargetSeconds: targetDuration,
        targetFunctionKey: targetFn,
      });

      tts.stop();
      wordLookup.close();
      httpOpeningAttemptedRef.current = false;

      activeTargetFunctionRef.current = targetFn;
      durationTargetSecondsRef.current = targetDuration;
      messagesRef.current = [];
      assessmentsRef.current = [];
      roleplayDoneRef.current = false;
      activeRoleplayRef.current = null;
      roleplayTurnsCountRef.current = 0;
      roleplayComplicationRef.current = false;
      roleplayResolvedRef.current = false;
      phaseRef.current = initStep.phase;
      workingLevelRef.current = initStep.workingLevel;
      probeLevelRef.current = initStep.probeLevel;
      currentFunctionKeyRef.current = initStep.targetFunctionKey;
      elapsedRef.current = 0;

      setActiveTargetFunction(targetFn);
      setDurationTargetSeconds(targetDuration);
      setMessages([]);
      setAssessments([]);
      setRoleplayDone(false);
      setDraftResponse('');
      setElapsedSeconds(0);
      setPhase(initStep.phase);
      setWorkingLevel(initStep.workingLevel);
      setProbeLevel(initStep.probeLevel);
      setCurrentFunctionKey(initStep.targetFunctionKey);
      setApiError(null);
      setSessionStartedAt(Date.now());
      callActiveRef.current = true;
      setCallActive(true);

      startLiveSession({
        nextInputMode: inputModeRef.current,
        phase: initStep.phase,
        workingLevel: initStep.workingLevel,
        probeLevel: initStep.probeLevel,
        targetFunctionKey: targetFn,
        durationTargetSeconds: targetDuration,
        elapsedSeconds: 0,
        candidateTurnCount: 0,
        roleplayDone: false,
        resumeHistory: [],
      });
    },
    [callMode, focusLevel, includeRoleplay, startLiveSession, tts, wordLookup]
  );

  // Auto-launch targeted 3-minute retry drill when triggered from Debrief
  useEffect(() => {
    if (!targetedRetryRequest) return;
    if (lastConsumedRetryTokenRef.current === targetedRetryRequest.token) return;
    lastConsumedRetryTokenRef.current = targetedRetryRequest.token;
    onConsumeTargetedRetry?.();
    launchCall({targetFunctionKey: targetedRetryRequest.functionKey});
  }, [targetedRetryRequest, onConsumeTargetedRetry, launchCall]);

  const handleReconnectLive = useCallback(() => {
    if (!callActiveRef.current) return;
    tts.stop();
    setApiError(null);
    startLiveSession({
      nextInputMode: inputModeRef.current,
      phase: phaseRef.current,
      workingLevel: workingLevelRef.current,
      probeLevel: probeLevelRef.current,
      targetFunctionKey: activeTargetFunctionRef.current,
      durationTargetSeconds: durationTargetSecondsRef.current,
      elapsedSeconds: elapsedRef.current,
      candidateTurnCount: messagesRef.current.filter((m) => m.role === 'candidate').length,
      roleplayDone: roleplayDoneRef.current,
      resumeHistory: messagesRef.current.slice(-14).map((m) => ({role: m.role, text: m.text})),
    });
  }, [startLiveSession, tts]);

  const handleSendResponse = async (overrideText?: string) => {
    const cleanText = (overrideText ?? draftResponse).trim();
    if (!cleanText || isHttpThinking) return;

    // Primary path: live voice call is connected — send typed turn straight through the live socket!
    if (live.isLive && live.status !== 'connecting') {
      if (live.sendLiveText(cleanText)) {
        setDraftResponse('');
        setApiError(null);
        return;
      }
    }

    // Fallback path: live voice is unavailable (mic blocked / dropped socket / offline) — use HTTP turn API.
    tts.stop();
    setDraftResponse('');
    setApiError(null);

    const currentElapsed = elapsedRef.current;
    const rollback = {
      messages: messagesRef.current,
      roleplayDone: roleplayDoneRef.current,
      roleplayScenario: activeRoleplayRef.current,
      roleplayTurns: roleplayTurnsCountRef.current,
      roleplayComplication: roleplayComplicationRef.current,
      roleplayResolved: roleplayResolvedRef.current,
    };
    const candidatePhase = phaseRef.current;
    const candidateWorking = workingLevelRef.current;
    const candidateProbe = probeLevelRef.current;
    const effectiveFocus: OpiFocusLevel = callMode === 'exam' ? 'adaptive' : focusLevel;

    const candidateMsg: OpiMessage = {
      id: createId('opi-cand'),
      role: 'candidate',
      text: cleanText,
      timestamp: new Date().toISOString(),
      elapsedSeconds: currentElapsed,
      workingLevel: candidateWorking,
      probeLevel: candidateProbe,
      phase: candidatePhase,
      targetFunctionKey: currentFunctionKeyRef.current,
    };

    const nextMessages = [...messagesRef.current, candidateMsg];
    messagesRef.current = nextMessages;
    setMessages(nextMessages);

    const nextRpTurns =
      candidatePhase === 'roleplay' ? roleplayTurnsCountRef.current + 1 : roleplayTurnsCountRef.current;
    const stepPlan = determineNextOpiStep({
      elapsedSeconds: currentElapsed,
      candidateTurnCount: candidateTurns + 1,
      currentPhase: candidatePhase,
      workingLevel: candidateWorking,
      focusLevel: effectiveFocus,
      includeRoleplay,
      roleplayDone: roleplayDoneRef.current,
      roleplayTurnsCount: nextRpTurns,
      roleplayResolved: roleplayResolvedRef.current,
      assessments: assessmentsRef.current,
      durationTargetSeconds: durationTargetSecondsRef.current,
      targetFunctionKey: activeTargetFunctionRef.current,
      lastCandidateText: cleanText,
    });

    if (candidatePhase === 'roleplay' && stepPlan.phase !== 'roleplay' && !roleplayDoneRef.current) {
      roleplayDoneRef.current = true;
      setRoleplayDone(true);
    }

    setIsHttpThinking(true);
    try {
      if (stepPlan.phase === 'roleplay' && !activeRoleplayRef.current) {
        const scenario = await fetchRoleplayScenario({
          language: config.language,
          dialect: dialectInfo.id,
          level: stepPlan.probeLevel,
        });
        activeRoleplayRef.current = scenario;
        roleplayTurnsCountRef.current = 0;
        roleplayComplicationRef.current = false;
        roleplayResolvedRef.current = false;

        const openRp = await requestRoleplayTurn({
          scenarioId: scenario.scenarioId,
          scenarioToken: scenario.scenarioToken,
          language: config.language,
          dialect: dialectInfo.id,
          level: scenario.level,
          situationEnglish: scenario.situationEnglish,
          learnerGoal: scenario.learnerGoal,
          register: scenario.register,
          characterRole: scenario.characterRole,
          candidateTurnCount: 0,
          elapsedSeconds: 0,
          complicationIntroduced: false,
          history: [],
          isOpening: true,
        });

        const englishSetupCue = `Let us try a brief role-play. ${scenario.situationEnglish} Your goal: ${scenario.learnerGoal}`;
        const combinedText = `${englishSetupCue}\n\n${openRp.characterText}`;
        const examinerMsg: OpiMessage = {
          id: createId('opi-ex'),
          role: 'examiner',
          text: combinedText,
          timestamp: new Date().toISOString(),
          elapsedSeconds: elapsedRef.current,
          workingLevel: stepPlan.workingLevel,
          probeLevel: stepPlan.probeLevel,
          phase: 'roleplay',
          targetFunctionKey: openRp.assessment.functionKey,
          probeReason: stepPlan.reason,
        };
        const updated = [...messagesRef.current, examinerMsg];
        messagesRef.current = updated;
        setMessages(updated);
        workingLevelRef.current = stepPlan.workingLevel;
        probeLevelRef.current = stepPlan.probeLevel;
        phaseRef.current = 'roleplay';
        currentFunctionKeyRef.current = openRp.assessment.functionKey;
        setWorkingLevel(stepPlan.workingLevel);
        setProbeLevel(stepPlan.probeLevel);
        setPhase('roleplay');
        setCurrentFunctionKey(openRp.assessment.functionKey);

        if (config.autoSpeakExaminer) {
          tts.speak(englishSetupCue, {
            lang: 'en-US',
            rate: 1.0,
            natural: true,
            liveVoice: config.liveVoice,
            persona: 'examiner',
            onEnd: () => speakFallbackExaminerTurn(openRp.characterText),
          });
        }
        return;
      }

      if (stepPlan.phase === 'roleplay' && activeRoleplayRef.current) {
        const sc = activeRoleplayRef.current;
        roleplayTurnsCountRef.current = nextRpTurns;
        const rpTurn = await requestRoleplayTurn({
          scenarioId: sc.scenarioId,
          scenarioToken: sc.scenarioToken,
          language: config.language,
          dialect: dialectInfo.id,
          level: sc.level,
          situationEnglish: sc.situationEnglish,
          learnerGoal: sc.learnerGoal,
          register: sc.register,
          characterRole: sc.characterRole,
          candidateTurnCount: nextRpTurns,
          elapsedSeconds: currentElapsed,
          complicationIntroduced: roleplayComplicationRef.current,
          history: nextMessages.filter((m) => m.phase === 'roleplay').map((m) => ({role: m.role, text: m.text})),
          userMessage: cleanText,
        });

        roleplayComplicationRef.current = rpTurn.complicationIntroduced;
        roleplayResolvedRef.current = rpTurn.resolved;
        if (rpTurn.resolved || nextRpTurns >= 3) {
          roleplayDoneRef.current = true;
          setRoleplayDone(true);
        }

        const rpAssessment: TurnAssessment = {
          functionKey: rpTurn.assessment.functionKey,
          outcome: rpTurn.assessment.outcome,
          evidence: rpTurn.assessment.evidence,
          phase: 'roleplay',
          targetLevel: sc.level,
        };
        const updatedAssessments = [...assessmentsRef.current, rpAssessment];
        assessmentsRef.current = updatedAssessments;
        setAssessments(updatedAssessments);

        const examinerMsg: OpiMessage = {
          id: createId('opi-ex'),
          role: 'examiner',
          text: rpTurn.characterText,
          timestamp: new Date().toISOString(),
          elapsedSeconds: elapsedRef.current,
          workingLevel: candidateWorking,
          probeLevel: candidateProbe,
          phase: 'roleplay',
          targetFunctionKey: rpTurn.assessment.functionKey,
          probeReason: `Role-play (${rpTurn.stage})`,
        };
        const updated = [...messagesRef.current, examinerMsg];
        messagesRef.current = updated;
        setMessages(updated);
        phaseRef.current = 'roleplay';
        currentFunctionKeyRef.current = rpTurn.assessment.functionKey;
        setPhase('roleplay');
        setCurrentFunctionKey(rpTurn.assessment.functionKey);
        speakFallbackExaminerTurn(rpTurn.characterText);
        return;
      }

      const turn = await requestOpiTurn({
        language: config.language,
        dialect: dialectInfo.id,
        phase: stepPlan.phase,
        workingLevel: stepPlan.workingLevel,
        probeLevel: stepPlan.probeLevel,
        focusLevel: effectiveFocus,
        includeRoleplay,
        roleplayDone: roleplayDoneRef.current,
        topicSource,
        briefStory: topicSource === 'brief' && briefStory ? briefStory : undefined,
        targetFunctionKey: activeTargetFunctionRef.current ?? currentFunctionKeyRef.current,
        assessments: assessmentsRef.current,
        elapsedSeconds: currentElapsed,
        durationTargetSeconds: durationTargetSecondsRef.current,
        candidateTurnCount: candidateTurns + 1,
        history: nextMessages.map((m) => ({role: m.role, text: m.text})),
        userMessage: cleanText,
      });

      if (candidatePhase !== 'warmup') {
        const assessedFnKey = turn.lastTurnAssessment.functionKey;
        const enrichedAssessment: TurnAssessment = {
          functionKey: assessedFnKey,
          outcome: turn.lastTurnAssessment.outcome,
          evidence: turn.lastTurnAssessment.evidence,
          phase: candidatePhase,
          targetLevel: getFunctionLevel(assessedFnKey),
        };
        const updatedAssessments = [...assessmentsRef.current, enrichedAssessment];
        assessmentsRef.current = updatedAssessments;
        setAssessments(updatedAssessments);
      }

      const examinerMsg: OpiMessage = {
        id: createId('opi-ex'),
        role: 'examiner',
        text: turn.examinerText,
        timestamp: new Date().toISOString(),
        elapsedSeconds: elapsedRef.current,
        workingLevel: turn.workingLevel,
        probeLevel: turn.probeLevel,
        phase: turn.phase,
        targetFunctionKey: turn.targetFunctionKey,
        probeReason: turn.nextReason,
      };
      const updated = [...messagesRef.current, examinerMsg];
      messagesRef.current = updated;
      setMessages(updated);
      workingLevelRef.current = turn.workingLevel;
      probeLevelRef.current = turn.probeLevel;
      phaseRef.current = turn.phase;
      currentFunctionKeyRef.current = turn.targetFunctionKey;
      setWorkingLevel(turn.workingLevel);
      setProbeLevel(turn.probeLevel);
      setPhase(turn.phase);
      setCurrentFunctionKey(turn.targetFunctionKey);
      speakFallbackExaminerTurn(turn.examinerText);
    } catch (err) {
      messagesRef.current = rollback.messages;
      setMessages(rollback.messages);
      roleplayDoneRef.current = rollback.roleplayDone;
      setRoleplayDone(rollback.roleplayDone);
      activeRoleplayRef.current = rollback.roleplayScenario;
      roleplayTurnsCountRef.current = rollback.roleplayTurns;
      roleplayComplicationRef.current = rollback.roleplayComplication;
      roleplayResolvedRef.current = rollback.roleplayResolved;
      if (err instanceof ApiRequestError && err.code === 'scenario_expired') {
        activeRoleplayRef.current = null;
        roleplayDoneRef.current = true;
        setRoleplayDone(true);
        setApiError('The role-play scenario expired, so it was skipped. Tap Send to continue the interview.');
      } else {
        setApiError(
          `${err instanceof Error ? err.message : 'Examiner turn failed.'} Your answer is kept below: tap Send to try again.`
        );
      }
      setDraftResponse(cleanText);
    } finally {
      setIsHttpThinking(false);
    }
  };

  const handleChangeInputMode = useCallback(
    (next: LiveInputMode) => {
      if (inputModeRef.current === next) return;
      inputModeRef.current = next;
      onUpdateConfig?.({liveInputMode: next});
      if (!callActiveRef.current) return;
      if (live.isLive) {
        startLiveSession({
          nextInputMode: next,
          phase: phaseRef.current,
          workingLevel: workingLevelRef.current,
          probeLevel: probeLevelRef.current,
          targetFunctionKey: activeTargetFunctionRef.current,
          durationTargetSeconds: durationTargetSecondsRef.current,
          elapsedSeconds: elapsedRef.current,
          candidateTurnCount: messagesRef.current.filter((m) => m.role === 'candidate').length,
          roleplayDone: roleplayDoneRef.current,
          resumeHistory: messagesRef.current.slice(-14).map((m) => ({role: m.role, text: m.text})),
        });
      }
    },
    [live.isLive, onUpdateConfig, startLiveSession]
  );

  const handleRepeatExaminer = async () => {
    if (isHttpThinking) return;
    if (live.isLive && live.status !== 'connecting') {
      if (live.requestRepeat()) return;
    }

    const lastExaminer = [...messagesRef.current].reverse().find((m) => m.role === 'examiner');
    if (!lastExaminer) return;

    tts.stop();
    setApiError(null);
    setIsHttpThinking(true);
    try {
      const effectiveFocus: OpiFocusLevel = callMode === 'exam' ? 'adaptive' : focusLevel;
      const turn = await requestOpiTurn({
        language: config.language,
        dialect: dialectInfo.id,
        phase: phaseRef.current,
        workingLevel: workingLevelRef.current,
        probeLevel: probeLevelRef.current,
        focusLevel: effectiveFocus,
        includeRoleplay,
        roleplayDone: roleplayDoneRef.current,
        topicSource,
        briefStory: topicSource === 'brief' && briefStory ? briefStory : undefined,
        targetFunctionKey: activeTargetFunctionRef.current ?? currentFunctionKeyRef.current,
        assessments: assessmentsRef.current,
        elapsedSeconds: elapsedRef.current,
        durationTargetSeconds: durationTargetSecondsRef.current,
        candidateTurnCount: candidateTurns,
        history: messagesRef.current.map((m) => ({role: m.role, text: m.text})),
        isRepeat: true,
        lastExaminerText: lastExaminer.text,
      });

      const repeatMsg: OpiMessage = {
        id: createId('opi-ex'),
        role: 'examiner',
        text: turn.examinerText,
        timestamp: new Date().toISOString(),
        elapsedSeconds: elapsedRef.current,
        workingLevel: turn.workingLevel,
        probeLevel: turn.probeLevel,
        phase: turn.phase,
        targetFunctionKey: turn.targetFunctionKey,
        probeReason: 'Examiner repeated/clarified the previous question.',
      };
      const updated = [...messagesRef.current, repeatMsg];
      messagesRef.current = updated;
      setMessages(updated);
      speakFallbackExaminerTurn(turn.examinerText);
    } catch {
      speakFallbackExaminerTurn(lastExaminer.text);
    } finally {
      setIsHttpThinking(false);
    }
  };

  const handleEndCall = async () => {
    // End live session first so any in-progress user/examiner transcript flushes into messagesRef synchronously.
    live.endSession();
    tts.stop();

    const finalDuration = Math.max(elapsedRef.current, messagesRef.current.length * 15);
    const sessionId = createId('opi');
    const finalMessages = [...messagesRef.current];
    const draft = draftResponse.trim();
    if (draft) {
      finalMessages.push({
        id: createId('opi-cand'),
        role: 'candidate',
        text: draft,
        timestamp: new Date().toISOString(),
        elapsedSeconds: elapsedRef.current,
        workingLevel: workingLevelRef.current,
        probeLevel: probeLevelRef.current,
        phase: phaseRef.current,
        targetFunctionKey: currentFunctionKeyRef.current,
      });
    }

    const capturedAssessments = [...assessmentsRef.current];
    const effectiveFocus: OpiFocusLevel = callMode === 'exam' ? 'adaptive' : focusLevel;

    setSessionStartedAt(null);
    callActiveRef.current = false;
    setCallActive(false);
    setDraftResponse('');

    const session: OpiSession = {
      id: sessionId,
      type: 'opi',
      language: config.language,
      dialect: config.dialect,
      mode: callMode,
      focusLevel: effectiveFocus,
      includeRoleplay,
      topicSource,
      ...(topicSource === 'brief' && briefStory ? {briefStory} : {}),
      targetFunctionKey: activeTargetFunctionRef.current,
      durationTargetSeconds: durationTargetSecondsRef.current,
      hasLocalAudio: false,
      startedAt: new Date().toISOString(),
      durationSeconds: finalDuration,
      messages: finalMessages,
      assessments: capturedAssessments,
      ...(activeRoleplayRef.current ? {roleplayScenario: activeRoleplayRef.current} : {}),
    };

    onCompleteSession(session);
  };

  const isLiveConnected = live.status === 'listening' || live.status === 'speaking';
  const isConnecting = live.status === 'connecting';
  const isThinking = isHttpThinking || live.isAwaitingReply;
  const isExaminerSpeaking = live.status === 'speaking' || tts.isSpeaking;
  const isListening = inputMode === 'push_to_talk' ? live.isPttSpeaking : live.status === 'listening' && !live.isMuted;

  if (callActive) {
    return (
      <OpiCallScreen
        config={config}
        mode={callMode}
        targetFunctionKey={activeTargetFunction ?? currentFunctionKey}
        workingLevel={workingLevel}
        probeLevel={probeLevel}
        elapsedSeconds={elapsedSeconds}
        phase={phase}
        messages={messages}
        isConnecting={isConnecting}
        isThinking={isThinking}
        isExaminerSpeaking={isExaminerSpeaking}
        isListening={isListening}
        isMuted={live.isMuted}
        micLevel={live.micLevel}
        aiLevel={live.aiLevel}
        hasLiveMicMeter={isLiveConnected}
        isLiveConnected={isLiveConnected}
        liveUserTranscript={live.liveUserTranscript}
        liveExaminerTranscript={live.livePartnerTranscript}
        sttError={live.error}
        onReconnectLive={handleReconnectLive}
        onOpenPermissions={onOpenPermissions}
        ttsUnsupported={!isLiveConnected && !tts.supported}
        ttsBlocked={!isLiveConnected && tts.blocked}
        onPlayBlocked={tts.playBlocked}
        onRetryStart={() => launchCall({targetFunctionKey: activeTargetFunction})}
        apiError={apiError}
        draftResponse={draftResponse}
        wordLookup={wordLookup}
        onChangeDraft={setDraftResponse}
        onSendResponse={handleSendResponse}
        onToggleMute={live.toggleMute}
        inputMode={inputMode}
        onChangeInputMode={handleChangeInputMode}
        onPttStart={live.beginPushToTalkTurn}
        onPttEnd={live.endPushToTalkTurn}
        onRepeatExaminer={handleRepeatExaminer}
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
            persona: 'examiner',
          })
        }
        onSaveVocab={onSaveVocab}
      />
    );
  }

  return (
    <OpiSetupScreen
      config={config}
      mode={callMode}
      focusLevel={focusLevel}
      includeRoleplay={includeRoleplay}
      topicSource={topicSource}
      inputMode={inputMode}
      briefStory={briefStory}
      isStarting={isConnecting || isHttpThinking}
      error={apiError}
      onChangeMode={setCallMode}
      onChangeFocusLevel={setFocusLevel}
      onChangeIncludeRoleplay={setIncludeRoleplay}
      onChangeTopicSource={setTopicSource}
      onChangeInputMode={handleChangeInputMode}
      onStartCall={() => launchCall()}
    />
  );
};
