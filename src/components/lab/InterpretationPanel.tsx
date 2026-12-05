import React, {useCallback, useImperativeHandle, useMemo, useRef, useState} from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  Keyboard,
  Loader2,
  Mic,
  Pause,
  PenLine,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Volume2,
} from 'lucide-react';
import type {
  AppendErrorEventsFn,
  DrillHistoryEntry,
  InterpBriefing,
  InterpEvaluation,
  MissionConfig,
} from '../../types';
import {SEED_INTERP_BRIEFINGS} from '../../data/seedData';
import {getDialectInfo, LANGUAGE_LABELS} from '../../utils/ilrLogic';
import {getInterpStepNumber, resolveInterpStepState} from '../../utils/labFlow';
import {
  combineChunkRenditions,
  countCompletedChunks,
  DEFAULT_INTERP_DEVICE_PREFS,
  INTERP_PREFS_STORAGE_KEY,
  sanitizeInterpDevicePrefs,
  SHORTHAND_SYMBOLS,
  splitBriefingIntoChunks,
  type InterpDevicePrefs,
  type InterpPlaybackRate,
  type ScratchpadMode,
} from '../../utils/interpChunking';
import {generateInterpBriefing, gradeInterpretation} from '../../services/api';
import {getCachedInterpBriefing, saveInterpBriefingCache} from '../../utils/lookupCacheStore';
import {useSpeechSynthesis} from '../../hooks/useSpeech';
import {useLabVoiceRecorder} from '../../hooks/useLabVoiceRecorder';
import {useLocalStorage} from '../../hooks/useLocalStorage';
import {createId} from '../../utils/ids';
import type {LabPanelHandle} from './PrepMonologuePanel';
import {FingerScratchpad} from './FingerScratchpad';

const INTERP_STEPS = [
  {num: 1 as const, label: 'Listen'},
  {num: 2 as const, label: 'Speak'},
  {num: 3 as const, label: 'Compare & grade'},
];

interface InterpretationPanelProps {
  config: MissionConfig;
  onLogHistory: (entry: DrillHistoryEntry) => void;
  onAppendErrorEvents?: AppendErrorEventsFn;
  ref?: React.Ref<LabPanelHandle>;
}

function defaultBriefing(config: MissionConfig): InterpBriefing {
  return (
    getCachedInterpBriefing(config.language, config.dialect, config.domain) ??
    SEED_INTERP_BRIEFINGS.find((b) => b.language === config.language) ??
    SEED_INTERP_BRIEFINGS[0]
  );
}

/**
 * Translate a Briefing drill: listen to a full clip or warm up chunk-by-chunk (1–2 sentences at a time)
 * with Pause/Replay and 0.85x/1x speed controls, jot notes on a finger-draw pad, labeled shorthand box,
 * or real paper, then speak and compare your translation.
 */
export const InterpretationPanel: React.FC<InterpretationPanelProps> = ({
  config,
  onLogHistory,
  onAppendErrorEvents,
  ref,
}) => {
  const dialectInfo = getDialectInfo(config.language, config.dialect);

  const [briefing, setBriefing] = useState<InterpBriefing>(() => defaultBriefing(config));
  const [practiceMode, setPracticeMode] = useState<'full' | 'chunk'>('full');
  const [activeChunkIndex, setActiveChunkIndex] = useState(0);
  const [listenedChunks, setListenedChunks] = useState<Record<number, boolean>>({});
  const [chunkRenditions, setChunkRenditions] = useState<Record<number, string>>({});
  const [blindMode, setBlindMode] = useState(true);
  const [direction, setDirection] = useState<'target_to_en' | 'en_to_target'>('target_to_en');
  const [hasListened, setHasListened] = useState(false);
  const [chunkNotes, setChunkNotes] = useState('');
  const [renditionText, setRenditionText] = useState('');
  const [interpEval, setInterpEval] = useState<InterpEvaluation | null>(null);
  const [interpLoading, setInterpLoading] = useState(false);
  const [interpGenerating, setInterpGenerating] = useState(false);
  const [interpError, setInterpError] = useState<string | null>(null);
  const [drawResetCounter, setDrawResetCounter] = useState(0);

  const [devicePrefs, setDevicePrefs] = useLocalStorage<InterpDevicePrefs>(
    INTERP_PREFS_STORAGE_KEY,
    DEFAULT_INTERP_DEVICE_PREFS,
    sanitizeInterpDevicePrefs,
    [],
    {syncAcrossTabs: false}
  );

  const tts = useSpeechSynthesis();
  const voice = useLabVoiceRecorder();
  const {stop: stopSpeaking, pause: pauseSpeaking, resume: resumeSpeaking, setRate: setTtsRate} = tts;
  const {cancel: cancelVoice, stop: stopVoice} = voice;
  const stoppingVoiceRef = useRef(false);

  const chunks = useMemo(() => splitBriefingIntoChunks(briefing.briefingText), [briefing.briefingText]);
  const totalChunks = chunks.length;
  const safeChunkIndex = totalChunks > 0 ? Math.min(activeChunkIndex, totalChunks - 1) : 0;
  const activeChunk = chunks[safeChunkIndex] ?? null;
  const isChunkMode = practiceMode === 'chunk' && totalChunks > 1;
  const completedChunkCount = useMemo(
    () => countCompletedChunks(chunkRenditions, totalChunks),
    [chunkRenditions, totalChunks]
  );
  const combinedChunkRendition = useMemo(
    () => combineChunkRenditions(chunkRenditions, totalChunks),
    [chunkRenditions, totalChunks]
  );

  const activePlaybackText = isChunkMode && activeChunk ? activeChunk.text : briefing.briefingText;
  const activeRenditionValue = isChunkMode ? (chunkRenditions[safeChunkIndex] ?? '') : renditionText;
  const effectiveSubmissionText = isChunkMode ? combinedChunkRendition : renditionText.trim();
  const activeHasListened = isChunkMode ? Boolean(listenedChunks[safeChunkIndex]) : hasListened;
  const hasNextChunk = isChunkMode && safeChunkIndex < totalChunks - 1;

  useImperativeHandle(
    ref,
    () => ({
      stop: () => {
        stopSpeaking();
        cancelVoice();
      },
    }),
    [cancelVoice, stopSpeaking]
  );

  const isAudioActivelyPlaying = tts.isSpeaking && !tts.isPaused;
  const workflowStep = resolveInterpStepState({
    isPlayingAudio: isAudioActivelyPlaying,
    hasListened: activeHasListened,
    isRecording: voice.isCapturing,
    isTranscribing: voice.isTranscribing,
    hasRendition: isChunkMode ? Boolean(activeRenditionValue.trim()) : Boolean(renditionText.trim()),
    hasEvaluation: Boolean(interpEval),
    hasNextChunk,
  });
  const currentStepNum = getInterpStepNumber(workflowStep);
  const spokenLanguage = direction === 'target_to_en' ? 'en' : 'target';
  const targetOutputLangLabel = direction === 'target_to_en' ? 'English' : LANGUAGE_LABELS[config.language];

  const markActiveListened = useCallback(() => {
    if (isChunkMode) {
      setListenedChunks((prev) => (prev[safeChunkIndex] ? prev : {...prev, [safeChunkIndex]: true}));
    } else {
      setHasListened(true);
    }
  }, [isChunkMode, safeChunkIndex]);

  const setScratchpadMode = (mode: ScratchpadMode) => {
    setDevicePrefs((prev) => ({...prev, scratchpadMode: mode}));
  };

  const handleSpeedChange = (nextRate: InterpPlaybackRate) => {
    setDevicePrefs((prev) => ({...prev, playbackRate: nextRate}));
    setTtsRate(nextRate);
  };

  const handleSwitchPracticeMode = (nextMode: 'full' | 'chunk') => {
    if (nextMode === practiceMode) return;
    stopSpeaking();
    cancelVoice();
    setInterpError(null);
    if (nextMode === 'full' && combinedChunkRendition && !renditionText.trim()) {
      setRenditionText(combinedChunkRendition);
    }
    setPracticeMode(nextMode);
  };

  const handleGenerateBriefing = async () => {
    setInterpGenerating(true);
    setInterpError(null);
    stopSpeaking();
    cancelVoice();
    try {
      const fresh = await generateInterpBriefing({
        language: config.language,
        dialect: config.dialect,
        domain: config.domain,
      });
      saveInterpBriefingCache(config.language, config.dialect, config.domain, fresh);
      setBriefing(fresh);
      setActiveChunkIndex(0);
      setListenedChunks({});
      setChunkRenditions({});
      setHasListened(false);
      setChunkNotes('');
      setRenditionText('');
      setInterpEval(null);
      setDrawResetCounter((c) => c + 1);
    } catch (err) {
      setInterpError(err instanceof Error ? err.message : 'Unable to load a new briefing clip.');
    } finally {
      setInterpGenerating(false);
    }
  };

  const handlePlayFromStart = useCallback(
    (overrideText?: string, overrideChunkIdx?: number) => {
      cancelVoice();
      setInterpError(null);
      const textToSpeak = overrideText ?? activePlaybackText;
      if (typeof overrideChunkIdx === 'number') {
        setListenedChunks((prev) => ({...prev, [overrideChunkIdx]: true}));
      } else {
        markActiveListened();
      }
      tts.speak(textToSpeak, {
        lang: dialectInfo.bcp47,
        rate: devicePrefs.playbackRate,
        voiceURI: config.voiceURI,
        natural: true,
        liveVoice: config.liveVoice,
        language: config.language,
        dialect: dialectInfo.id,
        persona: 'briefing',
        onEnd: () => {
          if (typeof overrideChunkIdx === 'number') {
            setListenedChunks((prev) => ({...prev, [overrideChunkIdx]: true}));
          } else {
            markActiveListened();
          }
        },
      });
    },
    [
      activePlaybackText,
      cancelVoice,
      config.language,
      config.liveVoice,
      config.voiceURI,
      devicePrefs.playbackRate,
      dialectInfo.bcp47,
      dialectInfo.id,
      markActiveListened,
      tts,
    ]
  );

  const handlePlayPauseResume = () => {
    if (tts.isSpeaking && !tts.isPaused) {
      pauseSpeaking();
      markActiveListened();
      return;
    }
    if (tts.isPaused) {
      resumeSpeaking();
      return;
    }
    handlePlayFromStart();
  };

  const handleStopAudio = () => {
    stopSpeaking();
    markActiveListened();
  };

  const handleSelectChunk = (nextIndex: number) => {
    const clamped = Math.max(0, Math.min(totalChunks - 1, nextIndex));
    if (clamped === safeChunkIndex) return;
    stopSpeaking();
    cancelVoice();
    setInterpError(null);
    setActiveChunkIndex(clamped);
  };

  const handleDirectionChange = (nextDir: 'target_to_en' | 'en_to_target') => {
    if (nextDir === direction) return;
    stopSpeaking();
    setDirection(nextDir);
    if (interpEval) setInterpEval(null);
  };

  const handleStartSpeaking = () => {
    stopSpeaking();
    setInterpError(null);
    setInterpEval(null);
    voice.start();
  };

  const handleStopSpeaking = useCallback(async () => {
    if (stoppingVoiceRef.current) return;
    stoppingVoiceRef.current = true;
    try {
      await stopVoice({
        language: config.language,
        dialect: config.dialect,
        spokenLanguage,
        onTranscript: (text) => {
          if (isChunkMode) {
            setChunkRenditions((prev) => ({...prev, [safeChunkIndex]: text}));
          } else {
            setRenditionText(text);
          }
          setInterpError(null);
        },
      });
    } finally {
      stoppingVoiceRef.current = false;
    }
  }, [config.dialect, config.language, isChunkMode, safeChunkIndex, spokenLanguage, stopVoice]);

  const handleRenditionChange = (value: string) => {
    if (isChunkMode) {
      setChunkRenditions((prev) => ({...prev, [safeChunkIndex]: value}));
    } else {
      setRenditionText(value);
    }
    if (interpEval) setInterpEval(null);
  };

  const handleResetDrill = () => {
    stopSpeaking();
    cancelVoice();
    setActiveChunkIndex(0);
    setListenedChunks({});
    setChunkRenditions({});
    setHasListened(false);
    setChunkNotes('');
    setRenditionText('');
    setInterpEval(null);
    setInterpError(null);
    setDrawResetCounter((c) => c + 1);
  };

  const handleGradeInterp = async () => {
    const submission = effectiveSubmissionText;
    if (!submission) {
      setInterpError('Speak or type your translation before checking.');
      return;
    }
    stopSpeaking();
    setInterpLoading(true);
    setInterpError(null);
    try {
      const res = await gradeInterpretation({
        language: config.language,
        briefingText: briefing.briefingText,
        candidateRendition: submission,
        chunkNotes,
        direction,
      });
      setInterpEval(res);
      if (res.errors && res.errors.length > 0) {
        onAppendErrorEvents?.(
          res.errors.map((errItem) => ({
            key: errItem.key,
            source: 'interp',
            sessionId: briefing.id,
            wrong: errItem.wrong,
            fix: errItem.fix,
            quote: errItem.quote,
            language: config.language,
          }))
        );
      }
      onLogHistory({
        id: createId('hist-interp'),
        module: 'interp',
        language: config.language,
        dialect: config.dialect,
        domain: config.domain,
        completedAt: new Date().toISOString(),
        summary: `Translate a Briefing${isChunkMode ? ' (Chunk Warm-Up)' : ''}: ${briefing.scenarioTitle}`,
        scoreLabel: `${res.fidelityScore}% accuracy`,
      });
    } catch (err) {
      setInterpError(err instanceof Error ? err.message : 'Unable to check your translation right now.');
    } finally {
      setInterpLoading(false);
    }
  };

  const displayError = interpError ?? voice.error;
  const hasSessionWork =
    hasListened ||
    Object.keys(listenedChunks).length > 0 ||
    completedChunkCount > 0 ||
    Boolean(chunkNotes.trim()) ||
    Boolean(renditionText.trim()) ||
    Boolean(interpEval);

  const renderPrimaryAction = (isMobile: boolean) => {
    const baseWidth = isMobile ? 'flex-1' : '';
    if (workflowStep === 'listening') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'interp-primary-mobile' : 'interp-primary-desktop'}
          onClick={handleStopAudio}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#DC2626] text-white text-sm font-semibold hover:bg-[#EF4444] transition-colors whitespace-nowrap`}
        >
          <Square className="w-4 h-4 shrink-0" />
          <span>Stop Audio</span>
        </button>
      );
    }

    if (workflowStep === 'recording') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'interp-primary-mobile' : 'interp-primary-desktop'}
          onClick={() => void handleStopSpeaking()}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#DC2626] text-white text-sm font-semibold hover:bg-[#EF4444] transition-colors whitespace-nowrap`}
        >
          <Square className="w-4 h-4 shrink-0" />
          <span>Stop &amp; Transcribe</span>
        </button>
      );
    }

    if (workflowStep === 'transcribing') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'interp-primary-mobile' : 'interp-primary-desktop'}
          disabled
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#1D2B3A] text-[#7DD3FC] text-sm font-semibold opacity-90 whitespace-nowrap`}
        >
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          <span>Transcribing translation…</span>
        </button>
      );
    }

    if (workflowStep === 'ready_to_speak') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'interp-primary-mobile' : 'interp-primary-desktop'}
          onClick={handleStartSpeaking}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap`}
        >
          <Mic className="w-4 h-4 shrink-0" />
          <span>{isChunkMode ? `Speak Chunk ${safeChunkIndex + 1}` : 'Speak Your Translation'}</span>
        </button>
      );
    }

    if (workflowStep === 'ready_for_next_chunk') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'interp-primary-mobile' : 'interp-primary-desktop'}
          onClick={() => handleSelectChunk(safeChunkIndex + 1)}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap`}
        >
          <span>
            Next Chunk ({safeChunkIndex + 2} of {totalChunks})
          </span>
          <ArrowRight className="w-4 h-4 shrink-0" />
        </button>
      );
    }

    if (workflowStep === 'ready_to_check') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'interp-primary-mobile' : 'interp-primary-desktop'}
          onClick={handleGradeInterp}
          disabled={interpLoading}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] disabled:opacity-50 transition-colors whitespace-nowrap`}
        >
          {interpLoading ? (
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>{interpLoading ? 'Checking Translation…' : 'Check Translation'}</span>
        </button>
      );
    }

    if (workflowStep === 'reviewed') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'interp-primary-mobile' : 'interp-primary-desktop'}
          onClick={handleGenerateBriefing}
          disabled={interpGenerating}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] disabled:opacity-50 transition-colors whitespace-nowrap`}
        >
          <RefreshCw className={`w-4 h-4 shrink-0 ${interpGenerating ? 'animate-spin' : ''}`} />
          <span>{interpGenerating ? 'Loading Clip…' : 'Next Briefing Clip'}</span>
        </button>
      );
    }

    return (
      <button
        type="button"
        data-testid={isMobile ? 'interp-primary-mobile' : 'interp-primary-desktop'}
        onClick={() => handlePlayFromStart()}
        className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap`}
      >
        <Play className="w-4 h-4 shrink-0" />
        <span>{isChunkMode ? `Play Chunk ${safeChunkIndex + 1} of ${totalChunks}` : 'Play Briefing Audio'}</span>
      </button>
    );
  };

  return (
    <div className="space-y-6 pb-28 md:pb-0">
      <div className={`grid grid-cols-1 ${interpEval ? 'lg:grid-cols-12' : ''} gap-6 items-start`}>
        {/* Left/Main: Step Strip + Mode & Audio Bar + Optional Scratchpad + Direct Voice Translation */}
        <div
          className={`${interpEval ? 'lg:col-span-7' : 'max-w-3xl w-full'} rounded-xl border border-[#23303E] bg-[#111922] p-5 sm:p-6 space-y-5`}
        >
          {/* Plain-English What-to-Do Strip + Unboxed 1-2-3 Step Progress */}
          <div className="pb-4 border-b border-[#23303E] space-y-2.5">
            <p className="text-xs sm:text-sm text-[#CBD5E1]">
              {isChunkMode ? (
                <>
                  Warm up 1–2 sentences at a time, then say each part in{' '}
                  <span className="text-[#F8FAFC] font-medium">{targetOutputLangLabel}</span>.
                </>
              ) : (
                <>
                  Listen to the short briefing, then say what you heard in{' '}
                  <span className="text-[#F8FAFC] font-medium">{targetOutputLangLabel}</span>.
                </>
              )}
            </p>
            <nav
              aria-label="Briefing translation steps"
              className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
            >
              {INTERP_STEPS.map((step, index) => {
                const isDone = workflowStep === 'reviewed' || step.num < currentStepNum;
                const isCurrent = workflowStep !== 'reviewed' && step.num === currentStepNum;
                return (
                  <React.Fragment key={step.num}>
                    {index > 0 && (
                      <span aria-hidden="true" className="text-[#475569]">
                        ·
                      </span>
                    )}
                    <span
                      className={`inline-flex items-center gap-1 ${
                        isCurrent
                          ? 'text-[#F3C669] font-semibold'
                          : isDone
                            ? 'text-emerald-400 font-medium'
                            : 'text-[#7D8FA3]'
                      }`}
                    >
                      {isDone ? (
                        <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <span>{step.num}.</span>
                      )}
                      <span>{step.label}</span>
                    </span>
                  </React.Fragment>
                );
              })}
            </nav>
          </div>

          {/* Scenario Header + New Clip */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-[#94A3B8]">
                {briefing.speakerRole} · ~{briefing.estimatedSeconds}s clip
              </p>
              <h2 className="text-lg font-semibold text-[#F8FAFC] mt-0.5">{briefing.scenarioTitle}</h2>
            </div>

            <button
              type="button"
              onClick={handleGenerateBriefing}
              disabled={interpGenerating || voice.isCapturing || voice.isTranscribing}
              className="flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg border border-[#23303E] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-45 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${interpGenerating ? 'animate-spin' : ''}`} />
              <span>{interpGenerating ? 'Loading…' : 'New Clip'}</span>
            </button>
          </div>

          {/* Step 1: Dedicated Audio Bar (Mode Toggle + Play/Pause + Replay + 0.85x/1x Speed) */}
          <div className="rounded-lg border border-[#23303E] bg-[#0B1117] p-3.5 space-y-3">
            {/* Full Briefing vs Chunk-by-Chunk Warm-Up Toggle */}
            {totalChunks > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#1A2430]">
                <div
                  role="group"
                  aria-label="Briefing practice mode"
                  className="inline-flex items-center rounded-lg bg-[#111922] p-0.5 border border-[#23303E]"
                >
                  <button
                    type="button"
                    data-testid="interp-mode-full"
                    aria-pressed={practiceMode === 'full'}
                    onClick={() => handleSwitchPracticeMode('full')}
                    disabled={voice.isCapturing || voice.isTranscribing}
                    className={`min-h-[44px] px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap disabled:opacity-50 ${
                      practiceMode === 'full'
                        ? 'bg-[#1D2B3A] text-white font-semibold'
                        : 'text-[#8B9BB0] hover:text-[#CBD5E1]'
                    }`}
                  >
                    Full Briefing
                  </button>
                  <button
                    type="button"
                    data-testid="interp-mode-chunk"
                    aria-pressed={practiceMode === 'chunk'}
                    onClick={() => handleSwitchPracticeMode('chunk')}
                    disabled={voice.isCapturing || voice.isTranscribing}
                    className={`min-h-[44px] px-3 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap disabled:opacity-50 ${
                      practiceMode === 'chunk'
                        ? 'bg-[#1D2B3A] text-[#F3C669] font-semibold'
                        : 'text-[#8B9BB0] hover:text-[#CBD5E1]'
                    }`}
                  >
                    Warm-Up (Chunk by Chunk)
                  </button>
                </div>

                {isChunkMode && activeChunk && (
                  <div className="flex items-center gap-1.5" data-testid="interp-chunk-stepper">
                    <button
                      type="button"
                      onClick={() => handleSelectChunk(safeChunkIndex - 1)}
                      disabled={safeChunkIndex === 0 || voice.isCapturing || voice.isTranscribing}
                      aria-label="Previous chunk"
                      className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-[#CBD5E1] hover:text-white disabled:opacity-35"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="font-mono text-xs text-[#E6EDF3] tabular-nums px-1.5 whitespace-nowrap">
                      Chunk {safeChunkIndex + 1} / {totalChunks}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleSelectChunk(safeChunkIndex + 1)}
                      disabled={safeChunkIndex >= totalChunks - 1 || voice.isCapturing || voice.isTranscribing}
                      aria-label="Next chunk"
                      className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-[#CBD5E1] hover:text-white disabled:opacity-35"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Playback Row: Play/Pause/Resume + Replay + 0.85x/1x Speed */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="interp-play-pause"
                onClick={handlePlayPauseResume}
                disabled={voice.isCapturing || voice.isTranscribing}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-45 ${
                  tts.isSpeaking && !tts.isPaused
                    ? 'bg-[#1D2B3A] border border-sky-400/50 text-[#7DD3FC] hover:bg-[#243649]'
                    : tts.isPaused
                      ? 'bg-[#D99B26] text-[#0B1117] hover:bg-[#E5AE42]'
                      : 'bg-[#16202B] border border-[#2E4054] text-[#F8FAFC] hover:bg-[#1E2C3A]'
                }`}
              >
                {tts.isLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : tts.isSpeaking && !tts.isPaused ? (
                  <Pause className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <Play className="w-3.5 h-3.5 shrink-0 text-[#D99B26]" />
                )}
                <span>
                  {tts.isLoading
                    ? 'Loading…'
                    : tts.isSpeaking && !tts.isPaused
                      ? 'Pause'
                      : tts.isPaused
                        ? 'Resume'
                        : isChunkMode
                          ? `Play Chunk ${safeChunkIndex + 1}`
                          : 'Play'}
                </span>
              </button>

              <button
                type="button"
                data-testid="interp-replay"
                onClick={() => handlePlayFromStart()}
                disabled={voice.isCapturing || voice.isTranscribing}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-45 transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5 text-[#D99B26] shrink-0" />
                <span>Replay</span>
              </button>

              <div
                role="group"
                aria-label="Playback speed"
                className="inline-flex items-center rounded-lg bg-[#111922] p-0.5 border border-[#23303E] ml-auto"
              >
                <button
                  type="button"
                  data-testid="interp-speed-slow"
                  aria-pressed={devicePrefs.playbackRate === 0.85}
                  onClick={() => handleSpeedChange(0.85)}
                  className={`min-h-[44px] px-3 py-1.5 font-mono text-xs tabular-nums rounded-md transition-colors whitespace-nowrap ${
                    devicePrefs.playbackRate === 0.85
                      ? 'bg-[#1D2B3A] text-[#F3C669] font-semibold'
                      : 'text-[#8B9BB0] hover:text-[#CBD5E1]'
                  }`}
                >
                  0.85×
                </button>
                <button
                  type="button"
                  data-testid="interp-speed-normal"
                  aria-pressed={devicePrefs.playbackRate === 1}
                  onClick={() => handleSpeedChange(1)}
                  className={`min-h-[44px] px-3 py-1.5 font-mono text-xs tabular-nums rounded-md transition-colors whitespace-nowrap ${
                    devicePrefs.playbackRate === 1
                      ? 'bg-[#1D2B3A] text-white font-semibold'
                      : 'text-[#8B9BB0] hover:text-[#CBD5E1]'
                  }`}
                >
                  1×
                </button>
              </div>
            </div>

            {isChunkMode && activeChunk && (
              <p className="text-[11px] text-[#8B9BB0] font-mono tabular-nums">
                {activeChunk.sentenceCount === 1 ? '1 sentence' : `${activeChunk.sentenceCount} sentences`} ·{' '}
                {completedChunkCount} of {totalChunks} chunks translated
              </p>
            )}

            {tts.blocked && (
              <button
                type="button"
                onClick={tts.playBlocked}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border border-[#D99B26]/50 bg-[#D99B26]/10 text-xs font-medium text-[#F3C669] hover:bg-[#D99B26]/20"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>Tap to enable audio playback</span>
              </button>
            )}
          </div>

          {/* Compact Secondary Options Row (below audio bar): Show/Hide Script + Direction */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <button
              type="button"
              data-testid="interp-toggle-script"
              onClick={() => setBlindMode((b) => !b)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#94A3B8] hover:text-white hover:border-[#35495E] transition-colors whitespace-nowrap"
            >
              {blindMode ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              <span>{blindMode ? 'Show Script' : 'Hide Script'}</span>
            </button>

            <div
              className="flex items-center rounded-lg bg-[#0B1117] p-0.5 border border-[#23303E]"
              role="group"
              aria-label="Translation direction"
            >
              <button
                type="button"
                onClick={() => handleDirectionChange('target_to_en')}
                aria-pressed={direction === 'target_to_en'}
                className={`min-h-[44px] px-2.5 py-1.5 text-xs rounded-md whitespace-nowrap ${
                  direction === 'target_to_en' ? 'bg-[#1D2B3A] text-white font-medium' : 'text-[#8B9BB0]'
                }`}
              >
                {config.language.toUpperCase()} → EN
              </button>
              <button
                type="button"
                onClick={() => handleDirectionChange('en_to_target')}
                aria-pressed={direction === 'en_to_target'}
                className={`min-h-[44px] px-2.5 py-1.5 text-xs rounded-md whitespace-nowrap ${
                  direction === 'en_to_target' ? 'bg-[#1D2B3A] text-white font-medium' : 'text-[#8B9BB0]'
                }`}
              >
                EN → {config.language.toUpperCase()}
              </button>
            </div>
          </div>

          {/* Optional Revealed Script (shows active chunk only in Chunk mode so upcoming lines aren't spoiled) */}
          {!blindMode && (
            <div className="rounded-lg border border-[#23303E] bg-[#0B1117] p-4 space-y-2">
              <div className="flex items-center justify-between text-xs text-[#7D8FA3]">
                <span>
                  {isChunkMode ? `Chunk ${safeChunkIndex + 1} of ${totalChunks} Script` : 'Source Script'}
                </span>
                <button
                  type="button"
                  onClick={handlePlayPauseResume}
                  className="inline-flex items-center gap-1 text-[#CBD5E1] hover:text-[#F3C669]"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>{tts.isSpeaking && !tts.isPaused ? 'Pause' : tts.isPaused ? 'Resume' : 'Play'}</span>
                </button>
              </div>
              {isChunkMode ? (
                <div className="space-y-2 text-sm leading-relaxed">
                  {chunks.slice(0, safeChunkIndex).map((prevChunk) => (
                    <p key={prevChunk.index} className="text-[#7D8FA3]">
                      {prevChunk.text}
                    </p>
                  ))}
                  {activeChunk && (
                    <p className="pl-3 border-l-2 border-[#D99B26] text-[#F8FAFC] font-medium">
                      {activeChunk.text}
                    </p>
                  )}
                  {safeChunkIndex < totalChunks - 1 && (
                    <p className="text-xs text-[#94A3B8]">
                      {totalChunks - 1 - safeChunkIndex} upcoming{' '}
                      {totalChunks - 1 - safeChunkIndex === 1 ? 'chunk' : 'chunks'} hidden until you advance.
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-sm text-[#E6EDF3] leading-relaxed">{briefing.briefingText}</p>
              )}
            </div>
          )}

          {/* Optional & Finger-Friendly Scratchpad (Draw | Type | Paper Hide) */}
          <div className="pt-4 border-t border-[#23303E] space-y-3">
            {devicePrefs.scratchpadMode === 'paper' ? (
              <div
                data-testid="interp-paper-notes-bar"
                className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-[#7D8FA3]" aria-hidden="true" />
                  <span>Using paper notes (scratchpad hidden)</span>
                </span>
                <button
                  type="button"
                  data-testid="interp-show-scratchpad"
                  onClick={() => setScratchpadMode('draw')}
                  className="min-h-[44px] px-3 rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors whitespace-nowrap"
                >
                  Show scratchpad
                </button>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#E6EDF3]">Scratchpad (optional)</span>
                  <div
                    role="group"
                    aria-label="Scratchpad mode"
                    className="inline-flex items-center rounded-lg bg-[#0B1117] p-0.5 border border-[#23303E]"
                  >
                    <button
                      type="button"
                      data-testid="interp-pad-draw"
                      aria-pressed={devicePrefs.scratchpadMode === 'draw'}
                      onClick={() => setScratchpadMode('draw')}
                      className={`inline-flex items-center gap-1 min-h-[44px] px-2.5 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap ${
                        devicePrefs.scratchpadMode === 'draw'
                          ? 'bg-[#1D2B3A] text-[#F3C669] font-semibold'
                          : 'text-[#8B9BB0] hover:text-[#CBD5E1]'
                      }`}
                    >
                      <PenLine className="w-3.5 h-3.5 shrink-0" />
                      <span>Draw</span>
                    </button>
                    <button
                      type="button"
                      data-testid="interp-pad-type"
                      aria-pressed={devicePrefs.scratchpadMode === 'type'}
                      onClick={() => setScratchpadMode('type')}
                      className={`inline-flex items-center gap-1 min-h-[44px] px-2.5 py-1.5 text-xs rounded-md transition-colors whitespace-nowrap ${
                        devicePrefs.scratchpadMode === 'type'
                          ? 'bg-[#1D2B3A] text-white font-semibold'
                          : 'text-[#8B9BB0] hover:text-[#CBD5E1]'
                      }`}
                    >
                      <Keyboard className="w-3.5 h-3.5 shrink-0" />
                      <span>Type</span>
                    </button>
                    <button
                      type="button"
                      data-testid="interp-pad-paper"
                      aria-pressed={false}
                      onClick={() => setScratchpadMode('paper')}
                      className="inline-flex items-center gap-1 min-h-[44px] px-2.5 py-1.5 text-xs rounded-md text-[#8B9BB0] hover:text-[#CBD5E1] transition-colors whitespace-nowrap"
                    >
                      <FileText className="w-3.5 h-3.5 shrink-0" />
                      <span>Paper (Hide)</span>
                    </button>
                  </div>
                </div>

                {devicePrefs.scratchpadMode === 'draw' ? (
                  <FingerScratchpad resetKey={`${briefing.id}-${drawResetCounter}`} />
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Shorthand symbols">
                      {SHORTHAND_SYMBOLS.map((item) => (
                        <button
                          key={item.symbol}
                          type="button"
                          title={item.description}
                          aria-label={`Insert ${item.shortLabel} (${item.symbol})`}
                          onClick={() =>
                            setChunkNotes((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${item.symbol} `)
                          }
                          className="inline-flex items-center gap-1 min-h-[44px] px-2.5 py-1.5 rounded-lg border border-[#23303E] bg-[#0B1117] text-xs text-[#CBD5E1] hover:border-[#D99B26] hover:text-[#F3C669] transition-colors whitespace-nowrap"
                        >
                          <span className="font-mono text-[#F3C669]">{item.symbol}</span>
                          <span>{item.shortLabel}</span>
                        </button>
                      ))}
                    </div>
                    <textarea
                      id="interp-scratchpad"
                      rows={3}
                      value={chunkNotes}
                      onChange={(e) => setChunkNotes(e.target.value)}
                      placeholder="Jot down key numbers, names, → causes, ≠ caveats, or ⏱ deadlines while listening…"
                      className="w-full rounded-lg border border-[#23303E] bg-[#0B1117] px-3.5 py-2.5 font-mono text-xs text-[#E6EDF3] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#D99B26] leading-relaxed"
                    />
                  </div>
                )}
              </>
            )}
          </div>

          {/* Step 2: Speak or Type Your Translation */}
          <div className="space-y-2.5 pt-4 border-t border-[#23303E]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="interp-rendition" className="text-xs font-semibold text-[#E6EDF3]">
                {isChunkMode
                  ? `Chunk ${safeChunkIndex + 1} of ${totalChunks} Translation (${targetOutputLangLabel})`
                  : `Your Translation (${targetOutputLangLabel})`}
              </label>
              <button
                type="button"
                onClick={voice.isCapturing ? () => void handleStopSpeaking() : handleStartSpeaking}
                disabled={voice.isTranscribing}
                className={`flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  voice.isCapturing
                    ? 'bg-[#DC2626] text-white'
                    : 'border border-[#2E4054] bg-[#16202B] text-[#E6EDF3] hover:bg-[#1E2C3A] disabled:opacity-45'
                }`}
              >
                {voice.isCapturing ? (
                  <Square className="w-3.5 h-3.5" />
                ) : (
                  <Mic className="w-3.5 h-3.5 text-[#D99B26]" />
                )}
                <span>
                  {voice.isCapturing
                    ? 'Stop & Transcribe'
                    : activeRenditionValue.trim()
                      ? 'Re-speak'
                      : isChunkMode
                        ? `Speak Chunk ${safeChunkIndex + 1}`
                        : 'Speak Translation'}
                </span>
              </button>
            </div>

            {voice.isCapturing && (
              <div
                data-testid="interp-live-mic-meter"
                className="flex items-center gap-3 text-xs text-emerald-300"
                aria-live="polite"
              >
                <Mic className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span className="font-medium shrink-0">
                  {voice.hasLiveMicMeter ? 'Listening — mic hears you' : 'Listening…'}
                </span>
                {voice.hasLiveMicMeter && (
                  <div className="h-1.5 flex-1 max-w-[180px] rounded-full bg-[#1C2836] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-emerald-400 transition-[width] duration-75"
                      style={{width: `${Math.round(Math.min(100, Math.max(6, voice.micLevel * 100)))}%`}}
                    />
                  </div>
                )}
              </div>
            )}

            {voice.isTranscribing && (
              <div role="status" className="flex items-center gap-2 text-xs text-[#7DD3FC]">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>Transcribing your translation…</span>
              </div>
            )}

            <textarea
              id="interp-rendition"
              rows={isChunkMode ? 3 : 4}
              value={activeRenditionValue}
              disabled={voice.isTranscribing}
              onChange={(e) => handleRenditionChange(e.target.value)}
              placeholder={
                isChunkMode
                  ? `Speak or type your ${targetOutputLangLabel} translation for chunk ${safeChunkIndex + 1}…`
                  : `Speak your ${targetOutputLangLabel} translation aloud using the button below, or type it here…`
              }
              className="w-full rounded-lg border border-[#23303E] bg-[#0B1117] px-3.5 py-2.5 text-sm text-[#E6EDF3] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#D99B26] disabled:opacity-60 leading-relaxed"
            />

            {isChunkMode && completedChunkCount > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#8B9BB0]">
                <span>
                  {completedChunkCount === totalChunks
                    ? 'All chunks translated — ready to grade the full briefing.'
                    : `${completedChunkCount} of ${totalChunks} chunks saved (combined automatically when you check).`}
                </span>
                {safeChunkIndex < totalChunks - 1 && (
                  <button
                    type="button"
                    onClick={handleGradeInterp}
                    disabled={interpLoading}
                    className="text-[#7DD3FC] hover:underline font-medium whitespace-nowrap"
                  >
                    Grade now
                  </button>
                )}
              </div>
            )}

            {displayError && (
              <p role="alert" className="text-xs text-[#F87171]">
                {displayError}
              </p>
            )}

            {/* Desktop Guided Action Row */}
            <div className="hidden md:flex flex-wrap items-center gap-3 pt-1">
              {renderPrimaryAction(false)}

              {(workflowStep === 'ready_to_check' ||
                workflowStep === 'ready_for_next_chunk' ||
                workflowStep === 'reviewed') && (
                <button
                  type="button"
                  onClick={handleStartSpeaking}
                  disabled={interpLoading || voice.isTranscribing}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-[#23303E] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-45 transition-colors whitespace-nowrap"
                >
                  <Mic className="w-3.5 h-3.5 text-[#D99B26]" />
                  <span>Re-speak</span>
                </button>
              )}

              {workflowStep === 'reviewed' && effectiveSubmissionText && (
                <button
                  type="button"
                  onClick={handleGradeInterp}
                  disabled={interpLoading}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-sky-500/40 bg-sky-500/10 text-xs font-medium text-[#7DD3FC] hover:bg-sky-500/20 disabled:opacity-45 transition-colors whitespace-nowrap"
                >
                  {interpLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>Re-check Edit</span>
                </button>
              )}

              {hasSessionWork && !voice.isCapturing && !voice.isTranscribing && (
                <button
                  type="button"
                  onClick={handleResetDrill}
                  className="ml-auto inline-flex items-center gap-1.5 px-3 py-2.5 min-h-[44px] rounded-lg border border-[#23303E] text-xs font-medium text-[#94A3B8] hover:text-white transition-colors whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right 5 cols: Translation Accuracy Feedback (hidden until checked) */}
        {interpEval && (
          <div className="lg:col-span-5 rounded-xl border border-[#23303E] bg-[#111922] p-5 sm:p-6 space-y-5">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Translation Accuracy Review</h2>
              <p className="text-xs text-[#94A3B8]">Practice Estimate (Not an Official Rating)</p>
            </div>

            <div className="space-y-5">
              <div className="grid grid-cols-2 gap-4 pb-4 border-b border-[#23303E]">
                <div>
                  <p className="text-xs text-[#94A3B8]">Accuracy Score</p>
                  <p className="font-mono text-2xl font-bold text-[#F8FAFC] tabular-nums">
                    {interpEval.fidelityScore}%
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#94A3B8]">Tone &amp; Formality</p>
                  <p className="font-mono text-2xl font-bold text-[#D99B26] tabular-nums">
                    {interpEval.registerScore}%
                  </p>
                </div>
              </div>

              <div className="space-y-2 text-xs">
                <p className="font-semibold text-emerald-400">Key Facts You Captured</p>
                <ul className="space-y-1 text-[#CBD5E1]">
                  {interpEval.capturedPoints.map((pt, i) => (
                    <li key={i}>• {pt}</li>
                  ))}
                </ul>
              </div>

              {interpEval.missedOrDistorted.length > 0 && (
                <div className="space-y-2 text-xs">
                  <p className="font-semibold text-[#F87171]">Missed or Changed Details</p>
                  <ul className="space-y-1 text-[#CBD5E1]">
                    {interpEval.missedOrDistorted.map((pt, i) => (
                      <li key={i}>• {pt}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="pt-4 border-t border-[#23303E] space-y-1.5 text-xs">
                <p className="font-semibold text-[#7DD3FC]">Word Choice Notes</p>
                <p className="text-[#CBD5E1] leading-relaxed">{interpEval.terminologyFeedback}</p>
              </div>

              <div className="pt-4 border-t border-[#23303E] space-y-1.5">
                <p className="text-xs font-semibold text-[#CBD5E1]">Example Translation</p>
                <p className="text-sm text-[#F8FAFC] leading-relaxed">{interpEval.modelRendition}</p>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Mobile Sticky Thumb-Zone Step-Advancing CTA */}
      <div className="md:hidden fixed bottom-above-nav left-0 right-0 z-30 px-safe-4 py-2 bg-[#0B1117]/95 backdrop-blur-md border-t border-[#23303E]">
        <div className="flex items-center gap-2">
          {workflowStep === 'ready_to_speak' && (
            <button
              type="button"
              onClick={() => handlePlayFromStart()}
              aria-label="Replay briefing audio"
              className="inline-flex items-center justify-center gap-1.5 min-h-[52px] px-3.5 rounded-xl border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white shrink-0 whitespace-nowrap"
            >
              <Volume2 className="w-4 h-4 text-[#D99B26]" />
              <span>Replay</span>
            </button>
          )}
          {(workflowStep === 'ready_to_check' ||
            workflowStep === 'ready_for_next_chunk' ||
            workflowStep === 'reviewed') && (
            <button
              type="button"
              onClick={handleStartSpeaking}
              disabled={interpLoading || voice.isTranscribing}
              aria-label="Re-speak your translation"
              className="inline-flex items-center justify-center gap-1.5 min-h-[52px] px-3.5 rounded-xl border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white disabled:opacity-45 shrink-0 whitespace-nowrap"
            >
              <Mic className="w-4 h-4 text-[#D99B26]" />
              <span>Re-speak</span>
            </button>
          )}
          {renderPrimaryAction(true)}
        </div>
      </div>
    </div>
  );
};
