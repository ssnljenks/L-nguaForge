import React, {useCallback, useImperativeHandle, useRef, useState} from 'react';
import {
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Mic,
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
import {generateInterpBriefing, gradeInterpretation} from '../../services/api';
import {getCachedInterpBriefing, saveInterpBriefingCache} from '../../utils/lookupCacheStore';
import {useSpeechSynthesis} from '../../hooks/useSpeech';
import {useLabVoiceRecorder} from '../../hooks/useLabVoiceRecorder';
import {createId} from '../../utils/ids';
import type {LabPanelHandle} from './PrepMonologuePanel';

const CHUNKING_SYMBOLS = [
  {symbol: '→', label: 'Cause / Result'},
  {symbol: '≠', label: 'Contrast'},
  {symbol: '↑', label: 'Increase'},
  {symbol: '↓', label: 'Decrease'},
  {symbol: '⚖', label: 'Policy / Legal'},
  {symbol: '⏱', label: 'Deadline'},
  {symbol: '✓', label: 'Commitment'},
];

const INTERP_STEPS = [
  {num: 1 as const, label: 'Listen'},
  {num: 2 as const, label: 'Speak translation'},
  {num: 3 as const, label: 'Check score'},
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
 * Translate a Briefing drill: listen to an audio clip (script hidden by default), jot quick notes,
 * speak your translation via direct hardware mic capture + Gemini Transcribe, and check accuracy.
 */
export const InterpretationPanel: React.FC<InterpretationPanelProps> = ({
  config,
  onLogHistory,
  onAppendErrorEvents,
  ref,
}) => {
  const dialectInfo = getDialectInfo(config.language, config.dialect);

  const [briefing, setBriefing] = useState<InterpBriefing>(() => defaultBriefing(config));
  const [blindMode, setBlindMode] = useState(true);
  const [direction, setDirection] = useState<'target_to_en' | 'en_to_target'>('target_to_en');
  const [hasListened, setHasListened] = useState(false);
  const [chunkNotes, setChunkNotes] = useState('');
  const [renditionText, setRenditionText] = useState('');
  const [interpEval, setInterpEval] = useState<InterpEvaluation | null>(null);
  const [interpLoading, setInterpLoading] = useState(false);
  const [interpGenerating, setInterpGenerating] = useState(false);
  const [interpError, setInterpError] = useState<string | null>(null);

  const tts = useSpeechSynthesis();
  const voice = useLabVoiceRecorder();
  const {stop: stopSpeaking} = tts;
  const {cancel: cancelVoice, stop: stopVoice} = voice;
  const stoppingVoiceRef = useRef(false);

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

  const workflowStep = resolveInterpStepState({
    isPlayingAudio: tts.isSpeaking,
    hasListened,
    isRecording: voice.isCapturing,
    isTranscribing: voice.isTranscribing,
    hasRendition: Boolean(renditionText.trim()),
    hasEvaluation: Boolean(interpEval),
  });
  const currentStepNum = getInterpStepNumber(workflowStep);
  const spokenLanguage = direction === 'target_to_en' ? 'en' : 'target';
  const targetOutputLangLabel = direction === 'target_to_en' ? 'English' : LANGUAGE_LABELS[config.language];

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
      setHasListened(false);
      setChunkNotes('');
      setRenditionText('');
      setInterpEval(null);
    } catch (err) {
      setInterpError(err instanceof Error ? err.message : 'Unable to load a new briefing clip.');
    } finally {
      setInterpGenerating(false);
    }
  };

  const handlePlayAudio = () => {
    cancelVoice();
    setInterpError(null);
    setHasListened(true);
    tts.speak(briefing.briefingText, {
      lang: dialectInfo.bcp47,
      rate: config.speechRate,
      voiceURI: config.voiceURI,
      natural: true,
      liveVoice: config.liveVoice,
      language: config.language,
      dialect: dialectInfo.id,
      persona: 'briefing',
      onEnd: () => setHasListened(true),
    });
  };

  const handleTogglePlayback = () => {
    if (tts.isSpeaking) {
      tts.stop();
      setHasListened(true);
    } else {
      handlePlayAudio();
    }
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
          setRenditionText(text);
          setInterpError(null);
        },
      });
    } finally {
      stoppingVoiceRef.current = false;
    }
  }, [config.dialect, config.language, spokenLanguage, stopVoice]);

  const handleResetDrill = () => {
    stopSpeaking();
    cancelVoice();
    setHasListened(false);
    setChunkNotes('');
    setRenditionText('');
    setInterpEval(null);
    setInterpError(null);
  };

  const handleGradeInterp = async () => {
    if (!renditionText.trim()) {
      setInterpError('Speak or type your translation before checking.');
      return;
    }
    setInterpLoading(true);
    setInterpError(null);
    try {
      const res = await gradeInterpretation({
        language: config.language,
        briefingText: briefing.briefingText,
        candidateRendition: renditionText.trim(),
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
        summary: `Translate a Briefing: ${briefing.scenarioTitle}`,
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
    hasListened || Boolean(chunkNotes.trim()) || Boolean(renditionText.trim()) || Boolean(interpEval);

  const renderPrimaryAction = (isMobile: boolean) => {
    const baseWidth = isMobile ? 'flex-1' : '';
    if (workflowStep === 'listening') {
      return (
        <button
          type="button"
          data-testid={isMobile ? 'interp-primary-mobile' : 'interp-primary-desktop'}
          onClick={handleTogglePlayback}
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
          <span>Speak Your Translation</span>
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
        onClick={handleTogglePlayback}
        className={`${baseWidth} inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap`}
      >
        <Play className="w-4 h-4 shrink-0" />
        <span>Play Briefing Audio</span>
      </button>
    );
  };

  return (
    <div className="space-y-6 pb-28 md:pb-0">
      <div className={`grid grid-cols-1 ${interpEval ? 'lg:grid-cols-12' : ''} gap-6 items-start`}>
        {/* Left/Main: Step Strip + Audio Player + Notes + Direct Voice Translation */}
        <div
          className={`${interpEval ? 'lg:col-span-7' : 'max-w-3xl w-full'} rounded-xl border border-[#23303E] bg-[#111922] p-5 sm:p-6 space-y-5`}
        >
          {/* Plain-English What-to-Do Strip + Unboxed 1-2-3 Step Progress */}
          <div className="pb-4 border-b border-[#23303E] space-y-2.5">
            <p className="text-xs sm:text-sm text-[#CBD5E1]">
              Listen to a short clip, then say what you heard in{' '}
              <span className="text-[#F8FAFC] font-medium">{targetOutputLangLabel}</span>.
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

          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs text-[#94A3B8]">
                {briefing.speakerRole} · ~{briefing.estimatedSeconds}s audio clip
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

          {/* Secondary Audio & Direction Controls */}
          <div className="flex flex-wrap items-center gap-2.5">
            {hasListened && (
              <button
                type="button"
                onClick={handleTogglePlayback}
                disabled={voice.isCapturing || voice.isTranscribing}
                className="flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white disabled:opacity-45 whitespace-nowrap"
              >
                {tts.isSpeaking ? (
                  <Square className="w-3.5 h-3.5 text-[#F87171]" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-[#D99B26]" />
                )}
                <span>{tts.isSpeaking ? 'Stop Audio' : 'Replay Clip'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setBlindMode((b) => !b)}
              className="flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white whitespace-nowrap"
            >
              {blindMode ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              <span>{blindMode ? 'Show Script' : 'Hide Script'}</span>
            </button>

            <div
              className="flex items-center rounded-lg bg-[#0B1117] p-0.5 border border-[#23303E] ml-auto"
              role="group"
              aria-label="Translation direction"
            >
              <button
                type="button"
                onClick={() => setDirection('target_to_en')}
                aria-pressed={direction === 'target_to_en'}
                className={`min-h-[44px] px-2.5 py-1.5 text-xs rounded-md whitespace-nowrap ${
                  direction === 'target_to_en' ? 'bg-[#1D2B3A] text-white font-medium' : 'text-[#8B9BB0]'
                }`}
              >
                {config.language.toUpperCase()} → EN
              </button>
              <button
                type="button"
                onClick={() => setDirection('en_to_target')}
                aria-pressed={direction === 'en_to_target'}
                className={`min-h-[44px] px-2.5 py-1.5 text-xs rounded-md whitespace-nowrap ${
                  direction === 'en_to_target' ? 'bg-[#1D2B3A] text-white font-medium' : 'text-[#8B9BB0]'
                }`}
              >
                EN → {config.language.toUpperCase()}
              </button>
            </div>
          </div>

          {!blindMode && (
            <div className="rounded-lg border border-[#23303E] bg-[#0B1117] p-4 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-[#7D8FA3]">
                <span>Source Script</span>
                <button
                  type="button"
                  onClick={handleTogglePlayback}
                  className="inline-flex items-center gap-1 text-[#CBD5E1] hover:text-[#F3C669]"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>{tts.isSpeaking ? 'Stop' : 'Play'}</span>
                </button>
              </div>
              <p className="text-sm text-[#E6EDF3] leading-relaxed">{briefing.briefingText}</p>
            </div>
          )}

          {/* Quick Notes Scratchpad */}
          <div className="space-y-2.5 pt-4 border-t border-[#23303E]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="interp-scratchpad" className="text-xs font-semibold text-[#E6EDF3]">
                Quick Notes (optional while listening)
              </label>
              <div className="flex flex-wrap items-center gap-1">
                {CHUNKING_SYMBOLS.map((item) => (
                  <button
                    key={item.symbol}
                    type="button"
                    title={item.label}
                    aria-label={`Insert ${item.label} symbol`}
                    onClick={() =>
                      setChunkNotes((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${item.symbol} `)
                    }
                    className="min-h-[44px] min-w-[44px] px-2 py-1 rounded border border-[#23303E] bg-[#0B1117] text-xs text-[#CBD5E1] hover:border-[#D99B26] hover:text-[#F3C669] transition-colors"
                  >
                    {item.symbol}
                  </button>
                ))}
              </div>
            </div>
            <textarea
              id="interp-scratchpad"
              rows={3}
              value={chunkNotes}
              onChange={(e) => setChunkNotes(e.target.value)}
              placeholder="Jot down key numbers, names, → causes, ≠ caveats, or deadlines while listening (or use paper)…"
              className="w-full rounded-lg border border-[#23303E] bg-[#0B1117] px-3.5 py-2.5 font-mono text-xs text-[#E6EDF3] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#D99B26] leading-relaxed"
            />
          </div>

          {/* Direct Voice Translation Capture + Live Mic Bar */}
          <div className="space-y-2.5 pt-4 border-t border-[#23303E]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="interp-rendition" className="text-xs font-semibold text-[#E6EDF3]">
                Your Translation ({targetOutputLangLabel})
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
                  {voice.isCapturing ? 'Stop & Transcribe' : renditionText.trim() ? 'Re-speak' : 'Speak Translation'}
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
              rows={4}
              value={renditionText}
              disabled={voice.isTranscribing}
              onChange={(e) => {
                setRenditionText(e.target.value);
                if (interpEval) setInterpEval(null);
              }}
              placeholder={`Speak your ${targetOutputLangLabel} translation aloud using the button below, or type it here…`}
              className="w-full rounded-lg border border-[#23303E] bg-[#0B1117] px-3.5 py-2.5 text-sm text-[#E6EDF3] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#D99B26] disabled:opacity-60 leading-relaxed"
            />

            {displayError && (
              <p role="alert" className="text-xs text-[#F87171]">
                {displayError}
              </p>
            )}

            {/* Desktop Guided Action Row */}
            <div className="hidden md:flex flex-wrap items-center gap-3 pt-1">
              {renderPrimaryAction(false)}

              {(workflowStep === 'ready_to_check' || workflowStep === 'reviewed') && (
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

              {workflowStep === 'reviewed' && renditionText.trim() && (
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
              onClick={handleTogglePlayback}
              aria-label="Replay briefing audio"
              className="inline-flex items-center justify-center gap-1.5 min-h-[52px] px-3.5 rounded-xl border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white shrink-0 whitespace-nowrap"
            >
              <Volume2 className="w-4 h-4 text-[#D99B26]" />
              <span>Replay</span>
            </button>
          )}
          {(workflowStep === 'ready_to_check' || workflowStep === 'reviewed') && (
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
