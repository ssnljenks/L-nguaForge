import React, {useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState} from 'react';
import {
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Clock,
  Loader2,
  Mic,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Target,
  X,
} from 'lucide-react';
import type {DrillHistoryEntry, MissionConfig, OpiSession, PrepEvaluation, PrepPromptItem} from '../../types';
import {SEED_PREP_PROMPTS} from '../../data/seedData';
import {formatSecondsClock, getDomainInfo, getPrepPhase, LANGUAGE_LABELS} from '../../utils/ilrLogic';
import {getPrepStepNumber, resolvePrepStepState} from '../../utils/labFlow';
import {
  DEFAULT_PREP_DEVICE_PREFS,
  detectWeakestPrepPhase,
  getPrepRoadmapPhase,
  mergeFocusedRetryIntoTranscript,
  PREP_FULL_DURATION_SECONDS,
  PREP_PHASE_BOUNDARIES_SECONDS,
  PREP_PREFS_STORAGE_KEY,
  PREP_ROADMAP,
  PREP_STARTERS_BY_LANGUAGE,
  PREP_THINK_SECONDS,
  sanitizePrepDevicePrefs,
  triggerPrepPhaseCue,
  unlockPrepCueAudio,
  type PrepDevicePrefs,
  type PrepPhaseId,
  type PrepStarterChip,
} from '../../utils/prepAssist';
import {generatePrepPrompt, gradePrepMonologue} from '../../services/api';
import {getCachedPrepPrompt, savePrepPromptCache} from '../../utils/lookupCacheStore';
import {useLabVoiceRecorder} from '../../hooks/useLabVoiceRecorder';
import {useLocalStorage} from '../../hooks/useLocalStorage';
import {createId} from '../../utils/ids';

const PREP_STEPS = [
  {num: 1 as const, label: 'Read & plan'},
  {num: 2 as const, label: 'Speak 90s'},
  {num: 3 as const, label: 'Grade & refine'},
];

export interface LabPanelHandle {
  /** Stops any recording, transcription or playback (called when the panel is hidden). */
  stop: () => void;
}

interface PrepMonologuePanelProps {
  config: MissionConfig;
  onSaveMonologueSession: (session: OpiSession) => void;
  onLogHistory: (entry: DrillHistoryEntry) => void;
  ref?: React.Ref<LabPanelHandle>;
}

function defaultPrepPrompt(config: MissionConfig): PrepPromptItem {
  return (
    getCachedPrepPrompt(config.language, config.domain) ??
    SEED_PREP_PROMPTS.find((p) => p.language === config.language && p.domain === config.domain) ??
    SEED_PREP_PROMPTS.find((p) => p.language === config.language) ??
    SEED_PREP_PROMPTS[0]
  );
}

/**
 * 90-second speaking trainer (Point, Reason, Example, Pivot) with an upfront 4-part roadmap,
 * optional 15-second Think Time countdown, tappable sentence-starter chips, gentle phase-change
 * chimes/vibrations, direct hardware mic capture, and one-tap focused weak-part retries.
 */
export const PrepMonologuePanel: React.FC<PrepMonologuePanelProps> = ({
  config,
  onSaveMonologueSession,
  onLogHistory,
  ref,
}) => {
  const domainInfo = getDomainInfo(config.domain);

  const [prepPrompt, setPrepPrompt] = useState<PrepPromptItem>(() => defaultPrepPrompt(config));
  const [prepElapsed, setPrepElapsed] = useState(0);
  const [prepRunning, setPrepRunning] = useState(false);
  const [thinkRemaining, setThinkRemaining] = useState<number | null>(null);
  const [previewPhaseId, setPreviewPhaseId] = useState<PrepPhaseId>('point');
  const [pinnedStarter, setPinnedStarter] = useState<PrepStarterChip | null>(null);
  const [phaseCueNotice, setPhaseCueNotice] = useState<string | null>(null);
  const [prepTranscript, setPrepTranscript] = useState('');
  const [prepEval, setPrepEval] = useState<PrepEvaluation | null>(null);
  const [prepLoading, setPrepLoading] = useState(false);
  const [prepGenerating, setPrepGenerating] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);

  // Focused weak-part retry state (e.g., retry just Closing / Pivot for 20s without redoing all 90s)
  const [focusedRetryPhase, setFocusedRetryPhase] = useState<PrepPhaseId | null>(null);
  const [focusedRetryTip, setFocusedRetryTip] = useState<string | null>(null);
  const [focusedRetryExample, setFocusedRetryExample] = useState<string | null>(null);
  const [baseTranscriptBeforeRetry, setBaseTranscriptBeforeRetry] = useState('');
  const [lastRetryTranscript, setLastRetryTranscript] = useState('');

  const [devicePrefs, setDevicePrefs] = useLocalStorage<PrepDevicePrefs>(
    PREP_PREFS_STORAGE_KEY,
    DEFAULT_PREP_DEVICE_PREFS,
    sanitizePrepDevicePrefs,
    [],
    {syncAcrossTabs: false}
  );

  const voice = useLabVoiceRecorder();
  const {cancel: cancelVoice, clearAudio: clearVoiceAudio, stop: stopVoice} = voice;
  const finishingRef = useRef(false);
  const firedBoundariesRef = useRef<Set<number>>(new Set());
  const cuesEnabledRef = useRef(devicePrefs.phaseCuesEnabled);
  useEffect(() => {
    cuesEnabledRef.current = devicePrefs.phaseCuesEnabled;
  }, [devicePrefs.phaseCuesEnabled]);

  const focusedPhaseInfo = focusedRetryPhase ? getPrepRoadmapPhase(focusedRetryPhase) : null;
  const targetDurationSeconds = focusedPhaseInfo ? focusedPhaseInfo.durationSec : PREP_FULL_DURATION_SECONDS;

  const finishRecordingAndTranscribe = useCallback(async () => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    setPrepRunning(false);
    setPhaseCueNotice(null);
    try {
      await stopVoice({
        language: config.language,
        dialect: config.dialect,
        spokenLanguage: 'target',
        onTranscript: (text) => {
          if (focusedRetryPhase) {
            setLastRetryTranscript(text);
            setPrepTranscript(mergeFocusedRetryIntoTranscript(baseTranscriptBeforeRetry, text, focusedRetryPhase));
          } else {
            setPrepTranscript(text);
          }
          setPrepError(null);
        },
      });
    } finally {
      finishingRef.current = false;
    }
  }, [baseTranscriptBeforeRetry, config.dialect, config.language, focusedRetryPhase, stopVoice]);

  const beginActualRecording = useCallback(() => {
    setThinkRemaining(null);
    setPrepElapsed(0);
    setPrepEval(null);
    setPrepError(null);
    setPhaseCueNotice(null);
    firedBoundariesRef.current.clear();
    if (!focusedRetryPhase) {
      setPrepTranscript('');
    }
    const started = voice.start({
      keepAudioPlayback: true,
      onStartFailed: () => setPrepRunning(false),
    });
    if (started) {
      setPrepRunning(true);
    }
  }, [focusedRetryPhase, voice]);

  useImperativeHandle(
    ref,
    () => ({
      stop: () => {
        setThinkRemaining(null);
        setPrepRunning(false);
        setPhaseCueNotice(null);
        cancelVoice();
      },
    }),
    [cancelVoice]
  );

  // Optional 15-second Think Time countdown -> auto-begins recording when it reaches 0.
  const isThinking = thinkRemaining !== null;
  useEffect(() => {
    if (!isThinking) return;
    const endsAt = Date.now() + PREP_THINK_SECONDS * 1000;
    const id = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      setThinkRemaining(remaining);
      if (remaining <= 0) {
        window.clearInterval(id);
        if (cuesEnabledRef.current) {
          triggerPrepPhaseCue('start');
        }
        beginActualRecording();
      }
    }, 200);
    return () => window.clearInterval(id);
  }, [beginActualRecording, isThinking]);

  // Speaking timer synced to wall clock; fires gentle chimes/buzzes at 15s, 40s, 70s and auto-stops at target duration.
  useEffect(() => {
    if (!prepRunning) return;
    const startedAt = Date.now();
    const id = window.setInterval(() => {
      const elapsed = Math.min(targetDurationSeconds, Math.floor((Date.now() - startedAt) / 1000));
      setPrepElapsed(elapsed);

      if (!focusedRetryPhase) {
        for (const mark of PREP_PHASE_BOUNDARIES_SECONDS) {
          if (elapsed >= mark && !firedBoundariesRef.current.has(mark)) {
            firedBoundariesRef.current.add(mark);
            const nextPhase = getPrepPhase(mark);
            setPhaseCueNotice(`Time for ${nextPhase.label}`);
            if (cuesEnabledRef.current) {
              triggerPrepPhaseCue('phase');
            }
          }
        }
      }

      if (elapsed >= targetDurationSeconds) {
        window.clearInterval(id);
        if (cuesEnabledRef.current) {
          triggerPrepPhaseCue('finish');
        }
        void finishRecordingAndTranscribe();
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [finishRecordingAndTranscribe, focusedRetryPhase, prepRunning, targetDurationSeconds]);

  // Auto-fade transient phase cue notice after 3.5s
  useEffect(() => {
    if (!phaseCueNotice) return;
    const t = window.setTimeout(() => setPhaseCueNotice(null), 3500);
    return () => window.clearTimeout(t);
  }, [phaseCueNotice]);

  const activeRecordingPhase = focusedPhaseInfo ?? getPrepRoadmapPhase(getPrepPhase(prepElapsed).id);
  const isRecordingActive = prepRunning || voice.isCapturing;
  const displayedPhaseId: PrepPhaseId = focusedRetryPhase
    ? focusedRetryPhase
    : isRecordingActive
      ? activeRecordingPhase.id
      : previewPhaseId;
  const displayedPhase = getPrepRoadmapPhase(displayedPhaseId);
  const startersForPhase = PREP_STARTERS_BY_LANGUAGE[config.language][displayedPhaseId];

  const hasReadyTranscriptForStep = focusedRetryPhase
    ? Boolean(lastRetryTranscript.trim())
    : Boolean(prepTranscript.trim());

  const workflowStep = resolvePrepStepState({
    isThinking,
    isRecording: isRecordingActive,
    isTranscribing: voice.isTranscribing,
    hasTranscript: hasReadyTranscriptForStep,
    hasEvaluation: Boolean(prepEval),
  });
  const currentStepNum = getPrepStepNumber(workflowStep);

  const weakestPhaseId = useMemo(() => (prepEval ? detectWeakestPrepPhase(prepEval) : null), [prepEval]);
  const weakestPhaseInfo = weakestPhaseId ? getPrepRoadmapPhase(weakestPhaseId) : null;

  const handleStartFlow = () => {
    unlockPrepCueAudio();
    setPrepError(null);
    if (!focusedRetryPhase && devicePrefs.thinkTimeEnabled) {
      setPrepEval(null);
      setPrepTranscript('');
      setPrepElapsed(0);
      setThinkRemaining(PREP_THINK_SECONDS);
      return;
    }
    beginActualRecording();
  };

  const handleSkipThinkTime = () => {
    unlockPrepCueAudio();
    if (cuesEnabledRef.current) {
      triggerPrepPhaseCue('start');
    }
    beginActualRecording();
  };

  const handleCancelThinkTime = () => {
    setThinkRemaining(null);
  };

  const handleStopRecording = () => {
    void finishRecordingAndTranscribe();
  };

  const handleStartFocusedRetry = (phaseId: PrepPhaseId) => {
    if (!prepEval) return;
    const info = getPrepRoadmapPhase(phaseId);
    setThinkRemaining(null);
    setPrepRunning(false);
    cancelVoice();
    clearVoiceAudio();
    setBaseTranscriptBeforeRetry(prepTranscript.trim());
    setLastRetryTranscript('');
    setFocusedRetryPhase(phaseId);
    setFocusedRetryTip(prepEval.phaseFeedback[phaseId] ?? info.plainSummary);
    setFocusedRetryExample(phaseId === 'pivot' ? prepEval.upgradedConclusion : null);
    setPreviewPhaseId(phaseId);
    setPinnedStarter(null);
    setPrepElapsed(0);
    setPrepEval(null);
    setPrepError(null);
  };

  const handleExitFocusedRetry = () => {
    setThinkRemaining(null);
    setPrepRunning(false);
    cancelVoice();
    setFocusedRetryPhase(null);
    setFocusedRetryTip(null);
    setFocusedRetryExample(null);
    setLastRetryTranscript('');
    setPrepElapsed(0);
    setPrepError(null);
  };

  const handleReset = () => {
    setThinkRemaining(null);
    setPrepRunning(false);
    setPrepElapsed(0);
    setPrepTranscript('');
    setPrepEval(null);
    setPrepError(null);
    setPinnedStarter(null);
    setPhaseCueNotice(null);
    setFocusedRetryPhase(null);
    setFocusedRetryTip(null);
    setFocusedRetryExample(null);
    setBaseTranscriptBeforeRetry('');
    setLastRetryTranscript('');
    cancelVoice();
    clearVoiceAudio();
  };

  const handleGeneratePrepPrompt = async () => {
    setPrepGenerating(true);
    setPrepError(null);
    setThinkRemaining(null);
    setPrepRunning(false);
    cancelVoice();
    clearVoiceAudio();
    try {
      const fresh = await generatePrepPrompt({
        language: config.language,
        dialect: config.dialect,
        domain: config.domain,
      });
      savePrepPromptCache(config.language, config.domain, fresh);
      setPrepPrompt(fresh);
      setPrepElapsed(0);
      setPrepTranscript('');
      setPrepEval(null);
      setPinnedStarter(null);
      setPhaseCueNotice(null);
      setFocusedRetryPhase(null);
      setFocusedRetryTip(null);
      setFocusedRetryExample(null);
      setBaseTranscriptBeforeRetry('');
      setLastRetryTranscript('');
      setPreviewPhaseId('point');
    } catch (err) {
      setPrepError(err instanceof Error ? err.message : 'Unable to load a new prompt.');
    } finally {
      setPrepGenerating(false);
    }
  };

  const handleGradePrep = async () => {
    const clean = prepTranscript.trim();
    if (!clean) {
      setPrepError('Speak your 90-second answer or type a response first.');
      return;
    }
    setPrepLoading(true);
    setPrepError(null);
    try {
      const durationSeconds = focusedRetryPhase ? PREP_FULL_DURATION_SECONDS : Math.max(prepElapsed, 30);
      const evaluation = await gradePrepMonologue({
        language: config.language,
        dialect: config.dialect,
        promptTarget: prepPrompt.promptTarget,
        transcript: clean,
        durationSeconds,
      });
      setPrepEval(evaluation);
      setFocusedRetryPhase(null);
      setFocusedRetryTip(null);
      setFocusedRetryExample(null);
      setLastRetryTranscript('');

      const nowIso = new Date().toISOString();
      onSaveMonologueSession({
        id: createId('prep-sess'),
        type: 'prep_monologue',
        language: config.language,
        dialect: config.dialect,
        domain: config.domain,
        startedAt: nowIso,
        durationSeconds,
        prepPrompt: prepPrompt.promptTarget,
        messages: [
          {
            id: createId('p-ex'),
            role: 'examiner',
            text: prepPrompt.promptTarget,
            timestamp: nowIso,
            workingLevel: 2,
            probeLevel: 3,
            phase: 'probe',
          },
          {
            id: createId('p-cand'),
            role: 'candidate',
            text: clean,
            timestamp: nowIso,
            workingLevel: 2,
            probeLevel: 3,
            phase: 'probe',
          },
        ],
      });
      onLogHistory({
        id: createId('hist-prep'),
        module: 'prep',
        language: config.language,
        dialect: config.dialect,
        domain: config.domain,
        completedAt: nowIso,
        summary: `90s Speaking (${config.workFocusEnabled ? domainInfo.shortLabel : 'General'})`,
        scoreLabel: `${evaluation.estimatedIlr} · ${evaluation.structureScore}/100`,
      });
    } catch (err) {
      setPrepError(err instanceof Error ? err.message : 'Unable to check your 90-second response right now.');
    } finally {
      setPrepLoading(false);
    }
  };

  const handleTapStarterChip = (chip: PrepStarterChip) => {
    setPinnedStarter((prev) => (prev?.id === chip.id ? null : chip));
  };

  const handleInsertPinnedStarter = (chip: PrepStarterChip) => {
    const cleanStarter = chip.target.replace(/…+$/, '').trim();
    setPrepTranscript((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${cleanStarter} `);
    if (prepEval) setPrepEval(null);
  };

  const hasPrepSession =
    isThinking ||
    isRecordingActive ||
    voice.isTranscribing ||
    prepElapsed > 0 ||
    Boolean(prepTranscript.trim()) ||
    Boolean(prepEval) ||
    Boolean(focusedRetryPhase);
  const displayError = prepError ?? voice.error;

  const renderPrimaryAction = (isMobile: boolean) => {
    const baseWidth = isMobile ? 'flex-1' : '';
    if (workflowStep === 'thinking') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'prep-primary-mobile' : 'prep-primary-desktop'}
          onClick={handleSkipThinkTime}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap`}
        >
          <Mic className="w-4 h-4 shrink-0" />
          <span>Start Speaking Now ({formatSecondsClock(thinkRemaining ?? 0)})</span>
        </button>
      );
    }

    if (workflowStep === 'recording') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'prep-primary-mobile' : 'prep-primary-desktop'}
          onClick={handleStopRecording}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#DC2626] text-white text-sm font-semibold hover:bg-[#EF4444] transition-colors whitespace-nowrap`}
        >
          <Square className="w-4 h-4 shrink-0" />
          <span>Stop Recording ({formatSecondsClock(prepElapsed)})</span>
        </button>
      );
    }

    if (workflowStep === 'transcribing') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'prep-primary-mobile' : 'prep-primary-desktop'}
          disabled
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#1D2B3A] text-[#7DD3FC] text-sm font-semibold opacity-90 whitespace-nowrap`}
        >
          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          <span>Transcribing your speech…</span>
        </button>
      );
    }

    if (workflowStep === 'ready_to_check') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'prep-primary-mobile' : 'prep-primary-desktop'}
          onClick={handleGradePrep}
          disabled={prepLoading}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] disabled:opacity-50 transition-colors whitespace-nowrap`}
        >
          {prepLoading ? (
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>
            {prepLoading
              ? 'Checking Answer…'
              : focusedRetryPhase
                ? 'Grade Updated Answer'
                : 'Check My 90s Answer'}
          </span>
        </button>
      );
    }

    if (workflowStep === 'reviewed') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'prep-primary-mobile' : 'prep-primary-desktop'}
          onClick={handleGeneratePrepPrompt}
          disabled={prepGenerating}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] disabled:opacity-50 transition-colors whitespace-nowrap`}
        >
          <RefreshCw className={`w-4 h-4 shrink-0 ${prepGenerating ? 'animate-spin' : ''}`} />
          <span>{prepGenerating ? 'Loading Prompt…' : 'Practice New Prompt'}</span>
        </button>
      );
    }

    if (focusedPhaseInfo) {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'prep-primary-mobile' : 'prep-primary-desktop'}
          onClick={handleStartFlow}
          className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap`}
        >
          <Mic className="w-4 h-4 shrink-0" />
          <span>
            Record {focusedPhaseInfo.title} ({focusedPhaseInfo.durationSec}s)
          </span>
        </button>
      );
    }

    return (
      <button
        type="button"
        data-testid={isMobile ? 'prep-primary-mobile' : 'prep-primary-desktop'}
        onClick={handleStartFlow}
        className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap`}
      >
        <Mic className="w-4 h-4 shrink-0" />
        <span>{devicePrefs.thinkTimeEnabled ? 'Start 15s Prep → 90s Speak' : 'Start 90s Recording'}</span>
      </button>
    );
  };

  return (
    <div className="space-y-6 pb-28 md:pb-0">
      <div className={`grid grid-cols-1 ${prepEval ? 'lg:grid-cols-12' : ''} gap-6 items-start`}>
        {/* Left/Main: Goal Strip + Prompt + Upfront 4-Part Roadmap + Think Time & Cues + Transcript */}
        <div
          className={`${prepEval ? 'lg:col-span-7' : 'max-w-3xl w-full'} rounded-xl border border-[#23303E] bg-[#111922] p-5 sm:p-6 space-y-5`}
        >
          {/* Plain-English What-to-Do Strip + Unboxed 1-2-3 Step Progress */}
          <div className="pb-4 border-b border-[#23303E] space-y-2.5">
            <p className="text-xs sm:text-sm text-[#CBD5E1]">
              Organize a 90-second answer:{' '}
              <span className="text-[#F8FAFC] font-medium">Main Point · Reason · Example · Closing.</span>
            </p>
            <nav aria-label="90-second speaking steps" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              {PREP_STEPS.map((step, index) => {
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

          {/* Focused Weak-Part Retry Banner */}
          {focusedPhaseInfo && (
            <div
              data-testid="prep-focused-retry-banner"
              className="rounded-lg border border-[#D99B26]/50 bg-[#D99B26]/10 p-3.5 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#F3C669]">
                  <Target className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    Focused Retry: {focusedPhaseInfo.title} ({focusedPhaseInfo.durationSec}s)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleExitFocusedRetry}
                  disabled={isRecordingActive || voice.isTranscribing}
                  className="inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white disabled:opacity-45 whitespace-nowrap"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Back to full 90s</span>
                </button>
              </div>
              {focusedRetryTip && <p className="text-xs text-[#E6EDF3] leading-relaxed">{focusedRetryTip}</p>}
              {focusedRetryExample && (
                <p className="text-xs text-[#CBD5E1] italic leading-relaxed">
                  Stronger example: &ldquo;{focusedRetryExample}&rdquo;
                </p>
              )}
              <p className="text-[11px] text-[#94A3B8]">
                Record just this {focusedPhaseInfo.durationSec}-second section—it will combine with your existing answer
                so you can re-grade right away.
              </p>
            </div>
          )}

          {/* Prompt Header + New Prompt */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[#94A3B8]">
              Speaking Prompt · {config.workFocusEnabled ? domainInfo.label : 'General Discussion'}
            </span>
            <button
              type="button"
              onClick={handleGeneratePrepPrompt}
              disabled={prepGenerating || isThinking || isRecordingActive || voice.isTranscribing}
              className="flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg border border-[#23303E] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-45 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${prepGenerating ? 'animate-spin' : ''}`} />
              <span>{prepGenerating ? 'Loading…' : 'New Prompt'}</span>
            </button>
          </div>

          <div className="space-y-2">
            <p className="text-lg sm:text-xl font-medium text-[#F8FAFC] leading-relaxed">{prepPrompt.promptTarget}</p>
            <p className="text-xs text-[#94A3B8]">{prepPrompt.promptEnglish}</p>
            <p className="text-xs text-[#8B9BB0] pt-1">
              Helpful connectors:{' '}
              <span className="text-[#CBD5E1]">{prepPrompt.recommendedConnectors.join(' · ')}</span>
            </p>
          </div>

          {/* Compact Prep Controls Row: 15s Think Time + Phase Cues (Chime/Buzz) + Starters */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!focusedRetryPhase && (
              <button
                type="button"
                data-testid="prep-toggle-think-time"
                aria-pressed={devicePrefs.thinkTimeEnabled}
                disabled={isThinking || isRecordingActive}
                onClick={() =>
                  setDevicePrefs((prev) => ({...prev, thinkTimeEnabled: !prev.thinkTimeEnabled}))
                }
                className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-45 ${
                  devicePrefs.thinkTimeEnabled
                    ? 'border-[#D99B26]/60 bg-[#D99B26]/12 text-[#F3C669]'
                    : 'border-[#23303E] bg-[#0B1117] text-[#94A3B8] hover:text-white'
                }`}
              >
                <Clock className="w-3.5 h-3.5 shrink-0" />
                <span>15s Prep → 90s Speak: {devicePrefs.thinkTimeEnabled ? 'On' : 'Off'}</span>
              </button>
            )}

            <button
              type="button"
              data-testid="prep-toggle-cues"
              aria-pressed={devicePrefs.phaseCuesEnabled}
              onClick={() => {
                const nextVal = !devicePrefs.phaseCuesEnabled;
                setDevicePrefs((prev) => ({...prev, phaseCuesEnabled: nextVal}));
                if (nextVal) {
                  unlockPrepCueAudio();
                }
              }}
              className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                devicePrefs.phaseCuesEnabled
                  ? 'border-sky-400/40 bg-sky-500/10 text-[#7DD3FC]'
                  : 'border-[#23303E] bg-[#0B1117] text-[#94A3B8] hover:text-white'
              }`}
            >
              {devicePrefs.phaseCuesEnabled ? (
                <Bell className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <BellOff className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>Chime &amp; Buzz: {devicePrefs.phaseCuesEnabled ? 'On' : 'Off'}</span>
            </button>

            <button
              type="button"
              data-testid="prep-toggle-starters"
              aria-pressed={devicePrefs.showStarters}
              onClick={() => setDevicePrefs((prev) => ({...prev, showStarters: !prev.showStarters}))}
              className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                devicePrefs.showStarters
                  ? 'border-[#35495E] bg-[#16202B] text-[#E6EDF3]'
                  : 'border-[#23303E] bg-[#0B1117] text-[#94A3B8] hover:text-white'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0 text-[#D99B26]" />
              <span>Starters: {devicePrefs.showStarters ? 'Shown' : 'Hidden'}</span>
            </button>
          </div>

          {/* 15-Second Think Time Countdown Panel */}
          {isThinking && (
            <div
              data-testid="prep-think-countdown"
              className="rounded-lg border border-[#D99B26]/60 bg-[#0B1117] p-4 flex flex-wrap items-center justify-between gap-3"
              aria-live="polite"
            >
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-[#F3C669]">15-Second Think Time — Organize Your 4 Parts</p>
                <p className="text-xs text-[#CBD5E1]">
                  Glance at the roadmap or tap a starter below. Recording starts automatically at 0:00.
                </p>
              </div>
              <div className="flex items-center gap-2.5 ml-auto">
                <span className="font-mono text-2xl font-bold text-[#F3C669] tabular-nums">
                  {formatSecondsClock(thinkRemaining ?? 0)}
                </span>
                <button
                  type="button"
                  onClick={handleCancelThinkTime}
                  className="min-h-[44px] px-3 rounded-lg border border-[#23303E] text-xs font-medium text-[#CBD5E1] hover:text-white whitespace-nowrap"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Always-Visible 4-Part Roadmap + Live Timer & Phase Cues */}
          <div className="pt-4 border-t border-[#23303E] space-y-3.5" data-testid="prep-roadmap">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="min-w-0">
                <p className="text-xs text-[#94A3B8]">
                  {isRecordingActive
                    ? focusedPhaseInfo
                      ? `Recording ${focusedPhaseInfo.title}`
                      : 'Now Speaking'
                    : '4-Part Roadmap (tap any part for starters)'}
                </p>
                <p data-testid="prep-active-phase" className="text-base sm:text-lg font-semibold text-[#F3C669] mt-0.5">
                  {displayedPhase.title}{' '}
                  <span className="font-mono text-xs font-normal text-[#94A3B8]">
                    ({focusedPhaseInfo ? `${focusedPhaseInfo.durationSec}s` : displayedPhase.rangeLabel})
                  </span>
                </p>
              </div>

              {(isRecordingActive || prepElapsed > 0) && (
                <div className="text-right shrink-0">
                  <p className="text-xs text-[#8B9BB0]">
                    Time / {formatSecondsClock(targetDurationSeconds)}
                  </p>
                  <p
                    data-testid="prep-timer-display"
                    className="font-mono text-2xl sm:text-3xl font-bold text-[#F8FAFC] tabular-nums"
                  >
                    {formatSecondsClock(prepElapsed)}
                  </p>
                </div>
              )}
            </div>

            {isRecordingActive && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  data-testid="prep-live-mic-meter"
                  className="flex items-center gap-3 text-xs text-emerald-300 flex-1 min-w-[200px]"
                  aria-live="polite"
                >
                  <Mic className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span className="font-medium shrink-0">
                    {voice.hasLiveMicMeter ? 'Recording — mic hears you' : 'Recording…'}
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

                {phaseCueNotice && (
                  <span role="status" className="text-xs font-semibold text-[#7DD3FC]">
                    {phaseCueNotice}
                  </span>
                )}
              </div>
            )}

            {/* 4-Card Upfront Roadmap (visible before Start, tracks live progress while speaking) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" aria-label="90-second speaking roadmap">
              {PREP_ROADMAP.map((phase) => {
                const isDimmedForFocusedRetry = Boolean(focusedRetryPhase && focusedRetryPhase !== phase.id);
                const isSelected = displayedPhaseId === phase.id;
                const spanDur = phase.endSec - phase.startSec;
                const fillPct = focusedRetryPhase
                  ? focusedRetryPhase === phase.id
                    ? Math.round((prepElapsed / Math.max(1, targetDurationSeconds)) * 100)
                    : 0
                  : prepElapsed <= phase.startSec
                    ? 0
                    : prepElapsed >= phase.endSec
                      ? 100
                      : Math.round(((prepElapsed - phase.startSec) / spanDur) * 100);
                const isCompleted = !focusedRetryPhase && prepElapsed >= phase.endSec;

                return (
                  <button
                    key={phase.id}
                    type="button"
                    data-testid={`prep-roadmap-${phase.id}`}
                    disabled={isDimmedForFocusedRetry}
                    onClick={() => {
                      if (!isRecordingActive && !focusedRetryPhase) {
                        setPreviewPhaseId(phase.id);
                        setPinnedStarter(null);
                      }
                    }}
                    className={`text-left rounded-lg border p-2.5 space-y-1.5 transition-colors disabled:opacity-35 ${
                      isSelected
                        ? 'border-[#D99B26] bg-[#16202B]'
                        : isCompleted
                          ? 'border-emerald-500/40 bg-[#0B1117]'
                          : 'border-[#23303E] bg-[#0B1117] hover:border-[#35495E]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-[11px] text-[#94A3B8] tabular-nums">{phase.rangeLabel}</span>
                      {isCompleted && <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />}
                    </div>
                    <p
                      className={`text-xs font-semibold ${
                        isSelected ? 'text-[#F3C669]' : isCompleted ? 'text-emerald-300' : 'text-[#F8FAFC]'
                      }`}
                    >
                      {phase.shortTitle}
                    </p>
                    <p className="text-[11px] text-[#94A3B8] leading-snug">{phase.plainSummary}</p>
                    <div className="h-1.5 w-full rounded-full bg-[#1C2836] overflow-hidden pt-0">
                      <div
                        className={`h-full transition-all duration-300 ${
                          isCompleted ? 'bg-emerald-500' : 'bg-[#D99B26]'
                        }`}
                        style={{width: `${fillPct}%`}}
                      />
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Optional Tappable Sentence-Starter Chips under the active/selected phase */}
            {devicePrefs.showStarters && (
              <div className="rounded-lg border border-[#23303E] bg-[#0B1117] p-3 space-y-2.5" data-testid="prep-starter-chips">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#CBD5E1]">
                    Sentence starters for <span className="text-[#F3C669]">{displayedPhase.title}</span>
                  </span>
                  {devicePrefs.phaseCuesEnabled && !focusedRetryPhase && (
                    <span className="text-[11px] text-[#8B9BB0]">Gentle cue at 0:15 · 0:40 · 1:10</span>
                  )}
                </div>

                {pinnedStarter && (
                  <div
                    data-testid="prep-pinned-starter"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#D99B26]/50 bg-[#D99B26]/10 px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="text-[#F3C669] font-semibold">&ldquo;{pinnedStarter.target}&rdquo;</span>
                      <span className="text-[#CBD5E1] ml-2">({pinnedStarter.gloss})</span>
                    </div>
                    {!isRecordingActive && !isThinking && prepTranscript.trim().length > 0 && (
                      <button
                        type="button"
                        onClick={() => handleInsertPinnedStarter(pinnedStarter)}
                        className="text-xs font-medium text-[#7DD3FC] hover:underline whitespace-nowrap"
                      >
                        Insert into text
                      </button>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap gap-1.5">
                  {startersForPhase.map((chip) => {
                    const isPinned = pinnedStarter?.id === chip.id;
                    return (
                      <button
                        key={chip.id}
                        type="button"
                        onClick={() => handleTapStarterChip(chip)}
                        aria-pressed={isPinned}
                        className={`inline-flex flex-col items-start min-h-[44px] px-3 py-1.5 rounded-lg border text-left transition-colors ${
                          isPinned
                            ? 'border-[#D99B26] bg-[#16202B] text-[#F3C669]'
                            : 'border-[#23303E] bg-[#111922] text-[#E6EDF3] hover:border-[#35495E]'
                        }`}
                      >
                        <span className="text-xs font-medium">{chip.target}</span>
                        <span className="text-[11px] text-[#94A3B8]">{chip.gloss}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Desktop Guided Action Row */}
          <div className="hidden md:flex flex-wrap items-center gap-3 pt-1">
            {renderPrimaryAction(false)}

            {(workflowStep === 'ready_to_check' || workflowStep === 'reviewed') && (
              <button
                type="button"
                onClick={handleStartFlow}
                disabled={prepLoading || voice.isTranscribing}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-[#23303E] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-45 transition-colors whitespace-nowrap"
              >
                <Mic className="w-3.5 h-3.5 text-[#D99B26]" />
                <span>{focusedPhaseInfo ? `Re-record ${focusedPhaseInfo.shortTitle}` : 'Re-record'}</span>
              </button>
            )}

            {workflowStep === 'reviewed' && prepTranscript.trim() && (
              <button
                type="button"
                onClick={handleGradePrep}
                disabled={prepLoading}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-sky-500/40 bg-sky-500/10 text-xs font-medium text-[#7DD3FC] hover:bg-sky-500/20 disabled:opacity-45 transition-colors whitespace-nowrap"
              >
                {prepLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                <span>Re-check Edit</span>
              </button>
            )}

            {hasPrepSession && !isRecordingActive && !isThinking && !voice.isTranscribing && (
              <button
                type="button"
                onClick={handleReset}
                className="ml-auto inline-flex items-center gap-1.5 px-3 py-2.5 min-h-[44px] rounded-lg border border-[#23303E] text-xs font-medium text-[#94A3B8] hover:text-white transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </button>
            )}
          </div>

          {voice.audioUrl && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
              <span className="text-xs text-[#94A3B8] shrink-0">Your Recording:</span>
              {/* The user's own recording: captions can't exist; the editable transcript below is its text alternative. */}
              {/* oxlint-disable-next-line jsx-a11y/media-has-caption */}
              <audio
                controls
                src={voice.audioUrl}
                aria-label="Your recorded 90-second response"
                className="h-9 w-full max-w-md"
              />
            </div>
          )}

          {voice.isTranscribing && (
            <div role="status" className="flex items-center gap-2 text-xs text-[#7DD3FC]">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>Transcribing your recording… You can also review or play back your audio above.</span>
            </div>
          )}

          {/* Editable Spoken Transcript */}
          <div className="space-y-1.5">
            <label htmlFor="prep-transcript-area" className="text-xs font-medium text-[#94A3B8]">
              {focusedPhaseInfo
                ? `Updated Full Answer (your ${focusedPhaseInfo.shortTitle} retry merges automatically)`
                : 'Your Spoken Answer (auto-transcribed when you stop, or type directly)'}
            </label>
            <textarea
              id="prep-transcript-area"
              rows={hasPrepSession ? 5 : 3}
              value={prepTranscript}
              disabled={voice.isTranscribing}
              onChange={(e) => {
                setPrepTranscript(e.target.value);
                if (focusedRetryPhase) setLastRetryTranscript(e.target.value);
                if (prepEval) setPrepEval(null);
              }}
              placeholder={`Speak for up to 90 seconds in ${LANGUAGE_LABELS[config.language]}, or type your answer here…`}
              className="w-full rounded-lg border border-[#23303E] bg-[#0B1117] px-3.5 py-3 text-sm text-[#E6EDF3] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#D99B26] disabled:opacity-60 leading-relaxed"
            />
          </div>

          {displayError && (
            <p role="alert" className="text-xs text-[#F87171]">
              {displayError}
            </p>
          )}
        </div>

        {/* Right 5 cols: Speaking Structure Evaluation + One-Tap Weak-Part Retry */}
        {prepEval && (
          <div className="lg:col-span-5 rounded-xl border border-[#23303E] bg-[#111922] p-5 sm:p-6 space-y-5">
            <div className="space-y-0.5">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">90-Second Structure Feedback</h2>
              <p className="text-xs text-[#94A3B8]">Practice Estimate (Not an Official Rating)</p>
            </div>
            <div className="space-y-5">
              <div className="flex items-baseline justify-between gap-4 pb-4 border-b border-[#23303E]">
                <div>
                  <p className="text-xs text-[#94A3B8]">Practice Level</p>
                  <p className="font-display text-2xl font-bold text-[#F8FAFC]">{prepEval.estimatedIlr}</p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-[#94A3B8]">Structure Score</p>
                  <p className="font-mono text-2xl font-bold text-[#D99B26] tabular-nums">
                    {prepEval.structureScore}/100
                  </p>
                </div>
              </div>

              {/* One-Tap Retry Weakest Part CTA */}
              {weakestPhaseInfo && (
                <div className="rounded-lg border border-[#D99B26]/50 bg-[#0B1117] p-3.5 space-y-2.5">
                  <div className="space-y-0.5">
                    <p className="text-xs font-semibold text-[#F3C669]">Fastest Way to Improve</p>
                    <p className="text-xs text-[#CBD5E1]">
                      Redo just your weakest section without repeating the entire 90 seconds.
                    </p>
                  </div>
                  <button
                    type="button"
                    data-testid="prep-retry-weakest"
                    onClick={() => handleStartFocusedRetry(weakestPhaseInfo.id)}
                    className="w-full inline-flex items-center justify-center gap-2 min-h-[52px] px-4 rounded-xl bg-[#D99B26] text-[#0B1117] text-xs font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap"
                  >
                    <Target className="w-4 h-4 shrink-0" />
                    <span>
                      Practice just your {weakestPhaseInfo.title} ({weakestPhaseInfo.durationSec}s)
                    </span>
                  </button>
                </div>
              )}

              <div className="space-y-3 text-xs">
                {PREP_ROADMAP.map((phase, idx) => {
                  const feedback = prepEval.phaseFeedback[phase.id];
                  return (
                    <div key={phase.id} className="space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-semibold text-[#E6EDF3]">
                          {idx + 1}. {phase.title} ({phase.rangeLabel})
                        </p>
                        <button
                          type="button"
                          data-testid={`prep-retry-${phase.id}`}
                          onClick={() => handleStartFocusedRetry(phase.id)}
                          className="min-h-[44px] px-2.5 rounded-lg border border-[#23303E] bg-[#0B1117] text-[11px] font-medium text-[#7DD3FC] hover:text-white hover:border-[#35495E] whitespace-nowrap shrink-0"
                        >
                          Retry ({phase.durationSec}s)
                        </button>
                      </div>
                      <p className="text-[#94A3B8] leading-relaxed">{feedback}</p>
                    </div>
                  );
                })}
              </div>

              <div className="pt-4 border-t border-[#23303E] space-y-2">
                <p className="text-xs font-semibold text-[#7DD3FC]">Grammar &amp; Tone Note</p>
                <p className="text-xs text-[#CBD5E1] leading-relaxed">{prepEval.subjunctiveNote}</p>
              </div>

              <div className="pt-4 border-t border-[#23303E] space-y-1.5">
                <p className="text-xs font-semibold text-emerald-400">Stronger Closing Example</p>
                <p className="text-sm text-[#F8FAFC] italic leading-relaxed">
                  &ldquo;{prepEval.upgradedConclusion}&rdquo;
                </p>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Mobile Sticky Thumb-Zone Step-Advancing CTA */}
      <div className="md:hidden fixed bottom-above-nav left-0 right-0 z-30 px-safe-4 py-2 bg-[#0B1117]/95 backdrop-blur-md border-t border-[#23303E]">
        <div className="flex items-center gap-2">
          {workflowStep === 'reviewed' && weakestPhaseInfo && (
            <button
              type="button"
              onClick={() => handleStartFocusedRetry(weakestPhaseInfo.id)}
              aria-label={`Practice just your ${weakestPhaseInfo.title} (${weakestPhaseInfo.durationSec}s)`}
              className="inline-flex items-center justify-center gap-1.5 min-h-[52px] px-3.5 rounded-xl border border-[#D99B26]/60 bg-[#111922] text-xs font-semibold text-[#F3C669] hover:bg-[#16202B] shrink-0 whitespace-nowrap"
            >
              <Target className="w-4 h-4 shrink-0" />
              <span>
                Retry {weakestPhaseInfo.shortTitle} ({weakestPhaseInfo.durationSec}s)
              </span>
            </button>
          )}
          {workflowStep === 'ready_to_check' && (
            <button
              type="button"
              onClick={handleStartFlow}
              disabled={prepLoading || voice.isTranscribing}
              aria-label="Re-record 90-second response"
              className="inline-flex items-center justify-center gap-1.5 min-h-[52px] px-3.5 rounded-xl border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white disabled:opacity-45 shrink-0 whitespace-nowrap"
            >
              <Mic className="w-4 h-4 text-[#D99B26]" />
              <span>Re-record</span>
            </button>
          )}
          {renderPrimaryAction(true)}
        </div>
      </div>
    </div>
  );
};
