import React, {useCallback, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {Check, CheckCircle2, Loader2, Mic, RefreshCw, RotateCcw, Square} from 'lucide-react';
import type {DrillHistoryEntry, MissionConfig, OpiSession, PrepEvaluation, PrepPromptItem} from '../../types';
import {SEED_PREP_PROMPTS} from '../../data/seedData';
import {formatSecondsClock, getDomainInfo, getPrepPhase, LANGUAGE_LABELS, PREP_PHASES} from '../../utils/ilrLogic';
import {getPrepStepNumber, resolvePrepStepState} from '../../utils/labFlow';
import {generatePrepPrompt, gradePrepMonologue} from '../../services/api';
import {getCachedPrepPrompt, savePrepPromptCache} from '../../utils/lookupCacheStore';
import {useLabVoiceRecorder} from '../../hooks/useLabVoiceRecorder';
import {createId} from '../../utils/ids';

const PREP_DURATION_SECONDS = 90;

const PREP_STEPS = [
  {num: 1 as const, label: 'Read prompt'},
  {num: 2 as const, label: 'Speak 90s'},
  {num: 3 as const, label: 'Check structure'},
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
 * 90-second speaking trainer (Point, Reason, Example, Pivot) with direct hardware mic capture,
 * server-side Gemini transcription, a live mic signal meter, and a step-advancing primary CTA.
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
  const [prepTranscript, setPrepTranscript] = useState('');
  const [prepEval, setPrepEval] = useState<PrepEvaluation | null>(null);
  const [prepLoading, setPrepLoading] = useState(false);
  const [prepGenerating, setPrepGenerating] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);

  const voice = useLabVoiceRecorder();
  const {cancel: cancelVoice, clearAudio: clearVoiceAudio, stop: stopVoice} = voice;
  const finishingRef = useRef(false);

  const finishRecordingAndTranscribe = useCallback(async () => {
    if (finishingRef.current) return;
    finishingRef.current = true;
    setPrepRunning(false);
    try {
      await stopVoice({
        language: config.language,
        dialect: config.dialect,
        spokenLanguage: 'target',
        onTranscript: (text) => {
          setPrepTranscript(text);
          setPrepError(null);
        },
      });
    } finally {
      finishingRef.current = false;
    }
  }, [config.dialect, config.language, stopVoice]);

  useImperativeHandle(
    ref,
    () => ({
      stop: () => {
        setPrepRunning(false);
        cancelVoice();
      },
    }),
    [cancelVoice]
  );

  // 90-Second timer synced to wall clock; auto-stops and transcribes when it reaches 1:30.
  useEffect(() => {
    if (!prepRunning) return;
    const startedAt = Date.now();
    const id = window.setInterval(() => {
      const elapsed = Math.min(PREP_DURATION_SECONDS, Math.floor((Date.now() - startedAt) / 1000));
      setPrepElapsed(elapsed);
      if (elapsed >= PREP_DURATION_SECONDS) {
        window.clearInterval(id);
        void finishRecordingAndTranscribe();
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [finishRecordingAndTranscribe, prepRunning]);

  const activePhase = getPrepPhase(prepElapsed);
  const isRecordingActive = prepRunning || voice.isCapturing;
  const workflowStep = resolvePrepStepState({
    isRecording: isRecordingActive,
    isTranscribing: voice.isTranscribing,
    hasTranscript: Boolean(prepTranscript.trim()),
    hasEvaluation: Boolean(prepEval),
  });
  const currentStepNum = getPrepStepNumber(workflowStep);

  const handleStartRecording = () => {
    setPrepElapsed(0);
    setPrepEval(null);
    setPrepError(null);
    setPrepTranscript('');
    const started = voice.start({
      keepAudioPlayback: true,
      onStartFailed: () => setPrepRunning(false),
    });
    if (started) {
      setPrepRunning(true);
    }
  };

  const handleStopRecording = () => {
    void finishRecordingAndTranscribe();
  };

  const handleReset = () => {
    setPrepRunning(false);
    setPrepElapsed(0);
    setPrepTranscript('');
    setPrepEval(null);
    setPrepError(null);
    cancelVoice();
    clearVoiceAudio();
  };

  const handleGeneratePrepPrompt = async () => {
    setPrepGenerating(true);
    setPrepError(null);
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
      const durationSeconds = Math.max(prepElapsed, 30);
      const evaluation = await gradePrepMonologue({
        language: config.language,
        dialect: config.dialect,
        promptTarget: prepPrompt.promptTarget,
        transcript: clean,
        durationSeconds,
      });
      setPrepEval(evaluation);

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

  const hasPrepSession =
    isRecordingActive || voice.isTranscribing || prepElapsed > 0 || Boolean(prepTranscript.trim()) || Boolean(prepEval);
  const displayError = prepError ?? voice.error;

  const renderPrimaryAction = (isMobile: boolean) => {
    const baseWidth = isMobile ? 'flex-1' : '';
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
          <span>{prepLoading ? 'Checking Answer…' : 'Check My 90s Answer'}</span>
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

    return (
      <button
        type="button"
        data-testid={isMobile ? 'prep-primary-mobile' : 'prep-primary-desktop'}
        onClick={handleStartRecording}
        className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap`}
      >
        <Mic className="w-4 h-4 shrink-0" />
        <span>Start 90s Recording</span>
      </button>
    );
  };

  return (
    <div className="space-y-6 pb-28 md:pb-0">
      <div className={`grid grid-cols-1 ${prepEval ? 'lg:grid-cols-12' : ''} gap-6 items-start`}>
        {/* Left/Main: Goal Strip + Prompt + 90s Pacing & Recording + Editable Transcript */}
        <div
          className={`${prepEval ? 'lg:col-span-7' : 'max-w-3xl w-full'} rounded-xl border border-[#23303E] bg-[#111922] p-5 sm:p-6 space-y-5`}
        >
          {/* Plain-English What-to-Do Strip + Unboxed 1-2-3 Step Progress */}
          <div className="pb-4 border-b border-[#23303E] space-y-2.5">
            <p className="text-xs sm:text-sm text-[#CBD5E1]">
              Organize a 90-second answer:{' '}
              <span className="text-[#F8FAFC] font-medium">Main Point · Reason · Example · Wrap-up.</span>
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

          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-[#94A3B8]">
              Speaking Prompt · {config.workFocusEnabled ? domainInfo.label : 'General Discussion'}
            </span>
            <button
              type="button"
              onClick={handleGeneratePrepPrompt}
              disabled={prepGenerating || isRecordingActive || voice.isTranscribing}
              className="flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg border border-[#23303E] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-45 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${prepGenerating ? 'animate-spin' : ''}`} />
              <span>{prepGenerating ? 'Loading…' : 'New Prompt'}</span>
            </button>
          </div>

          <div className="space-y-2">
            <p className="text-lg sm:text-xl font-medium text-[#F8FAFC] leading-relaxed">{prepPrompt.promptTarget}</p>
            <p className="text-xs text-[#94A3B8]">{prepPrompt.promptEnglish}</p>
            <p className="text-xs text-[#7D8FA3] pt-1">
              Helpful transition words:{' '}
              <span className="text-[#CBD5E1]">{prepPrompt.recommendedConnectors.join(' · ')}</span>
            </p>
          </div>

          {/* 90-Second Visual Pacing Timer & Live Mic Feedback */}
          {hasPrepSession && (
            <div className="pt-5 border-t border-[#23303E] space-y-4">
              <div className="flex items-end justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-xs text-[#94A3B8]">Current Part to Cover</p>
                  <p data-testid="prep-active-phase" className="text-xl font-semibold text-[#F3C669] mt-0.5">
                    {activePhase.label}
                  </p>
                  <p className="text-xs text-[#CBD5E1] mt-1">{activePhase.guidance}</p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-xs text-[#7D8FA3]">Time / 1:30</p>
                  <p
                    data-testid="prep-timer-display"
                    className="font-mono text-3xl font-bold text-[#F8FAFC] tabular-nums"
                  >
                    {formatSecondsClock(prepElapsed)}
                  </p>
                </div>
              </div>

              {isRecordingActive && (
                <div
                  data-testid="prep-live-mic-meter"
                  className="flex items-center gap-3 text-xs text-emerald-300"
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
              )}

              {/* 4-Segment Visual Track (0:15 -> 0:40 -> 1:10 -> 1:30) */}
              <div className="grid grid-cols-12 gap-1.5" aria-label="90-second speaking timeline">
                {PREP_PHASES.map((phase) => {
                  const colSpan =
                    phase.id === 'point'
                      ? 'col-span-2'
                      : phase.id === 'reason'
                        ? 'col-span-3'
                        : phase.id === 'example'
                          ? 'col-span-4'
                          : 'col-span-3';
                  const spanDur = phase.endSec - phase.startSec;
                  const fillPct =
                    prepElapsed <= phase.startSec
                      ? 0
                      : prepElapsed >= phase.endSec
                        ? 100
                        : Math.round(((prepElapsed - phase.startSec) / spanDur) * 100);
                  const isCurrent = activePhase.id === phase.id && prepRunning;

                  return (
                    <div key={phase.id} className={`${colSpan} space-y-1.5`}>
                      <div className="h-2.5 w-full rounded-full bg-[#1C2836] overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            isCurrent ? 'bg-[#D99B26]' : fillPct === 100 ? 'bg-emerald-500' : 'bg-[#D99B26]/70'
                          }`}
                          style={{width: `${fillPct}%`}}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[#7D8FA3] font-mono tabular-nums">
                        <span
                          className={
                            activePhase.id === phase.id ? 'text-[#F8FAFC] font-semibold font-sans' : 'font-sans'
                          }
                        >
                          {phase.label.split(' ')[0]}
                        </span>
                        <span>{formatSecondsClock(phase.endSec)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Desktop Guided Action Row */}
          <div className="hidden md:flex flex-wrap items-center gap-3 pt-1">
            {renderPrimaryAction(false)}

            {(workflowStep === 'ready_to_check' || workflowStep === 'reviewed') && (
              <button
                type="button"
                onClick={handleStartRecording}
                disabled={prepLoading || voice.isTranscribing}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-[#23303E] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-45 transition-colors whitespace-nowrap"
              >
                <Mic className="w-3.5 h-3.5 text-[#D99B26]" />
                <span>Re-record</span>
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

            {hasPrepSession && !isRecordingActive && !voice.isTranscribing && (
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
              Your Spoken Answer (auto-transcribed when you stop, or type directly)
            </label>
            <textarea
              id="prep-transcript-area"
              rows={hasPrepSession ? 5 : 3}
              value={prepTranscript}
              disabled={voice.isTranscribing}
              onChange={(e) => {
                setPrepTranscript(e.target.value);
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

        {/* Right 5 cols: Speaking Structure Evaluation (hidden until checked) */}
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

              <div className="space-y-3 text-xs">
                {(
                  [
                    ['1. Main Point (0:00–0:15)', prepEval.phaseFeedback.point],
                    ['2. Reason (0:15–0:40)', prepEval.phaseFeedback.reason],
                    ['3. Example (0:40–1:10)', prepEval.phaseFeedback.example],
                    ['4. Wrap-up / Pivot (1:10–1:30)', prepEval.phaseFeedback.pivot],
                  ] as const
                ).map(([label, feedback]) => (
                  <div key={label} className="space-y-0.5">
                    <p className="font-semibold text-[#E6EDF3]">{label}</p>
                    <p className="text-[#94A3B8] leading-relaxed">{feedback}</p>
                  </div>
                ))}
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
          {(workflowStep === 'ready_to_check' || workflowStep === 'reviewed') && (
            <button
              type="button"
              onClick={handleStartRecording}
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
