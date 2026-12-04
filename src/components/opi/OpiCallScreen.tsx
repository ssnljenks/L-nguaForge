import React, {useEffect, useRef, useState} from 'react';
import {HelpCircle, Keyboard, Loader2, Mic, MicOff, PhoneOff, RotateCcw, Send, Volume2} from 'lucide-react';
import {useScreenWakeLock} from '../../hooks/useScreenWakeLock';
import {getBrowserEnv, IOS_VOICE_TIP, voiceInputIsFragile} from '../../audio/capabilities';
import {getFunctionSpec, type IlrFunctionKey} from '../../data/ilrSpeakingLevels';
import type {
  LiveInputMode,
  MissionConfig,
  OpiCallMode,
  OpiMessage,
  OpiPhase,
  OpiProbeLevel,
  OpiWorkingLevel,
} from '../../types';
import {formatSecondsClock, getDialectInfo, LANGUAGE_LABELS} from '../../utils/ilrLogic';
import {buildWaveformBars, formatPhaseLabel} from '../../utils/opiLogic';
import {resolveOpiCallStatusLine} from '../../utils/opiPushToTalk';
import {computeEffectiveMicWaveformLevel} from '../../utils/opiVoiceCapture';
import type {SaveVocabFn, useWordLookup} from '../../hooks/useWordLookup';
import {TappableText} from '../shared/TappableText';
import {WordLookupPopover} from '../shared/WordLookupPopover';
import {PushToTalkButton, usePushToTalkController} from '../talk/PushToTalkControls';
import {TotRetrievalHelper} from './TotRetrievalHelper';

export interface RoleplaySituationReminder {
  situationEnglish: string;
  learnerGoal: string;
  register: string;
  characterRole: string;
}

interface OpiCallScreenProps {
  config: MissionConfig;
  mode: OpiCallMode;
  targetFunctionKey?: IlrFunctionKey;
  workingLevel: OpiWorkingLevel;
  probeLevel: OpiProbeLevel;
  elapsedSeconds: number;
  phase: OpiPhase;
  messages: OpiMessage[];
  isThinking: boolean;
  /** True while a recorded Push-to-Talk answer is being transcribed on the server. */
  isTranscribing?: boolean;
  isExaminerSpeaking: boolean;
  isListening: boolean;
  isMuted: boolean;
  micLevel: number;
  /** True when micLevel is backed by a live AnalyserNode measuring actual microphone energy. */
  hasLiveMicMeter?: boolean;
  sttSupported: boolean;
  /** True when MediaRecorder + getUserMedia direct Push-to-Talk transcription is supported. */
  directPttAvailable?: boolean;
  /** Voice input failed in a way retrying won't fix (permission, service off): typing moves to the front. */
  sttUnavailable?: boolean;
  sttError: string | null;
  onOpenPermissions?: () => void;
  /** The browser has no speech synthesis, so the examiner's line is shown as text instead of spoken. */
  ttsUnsupported?: boolean;
  /** The browser refused to speak the last line (autoplay rules); offer a tap to hear it. */
  ttsBlocked?: boolean;
  onPlayBlocked?: () => void;
  /** Shown instead of the status line's "Connecting call…" when the opening request failed. */
  onRetryStart?: () => void;
  apiError: string | null;
  draftResponse: string;
  wordLookup: ReturnType<typeof useWordLookup>;
  callTitle?: string;
  speakerLabel?: string;
  situationReminder?: RoleplaySituationReminder;
  onChangeDraft: (value: string) => void;
  onSendResponse: (overrideText?: string) => void;
  onToggleMute: () => void;
  inputMode?: LiveInputMode;
  onChangeInputMode?: (mode: LiveInputMode) => void;
  onPttStart?: () => boolean;
  onPttEnd?: (options?: {cancel?: boolean}) => void;
  onRepeatExaminer: () => void;
  onEndCall: () => void;
  onSpeakText: (text: string) => void;
  onSaveVocab: SaveVocabFn;
}

export const OpiCallScreen: React.FC<OpiCallScreenProps> = ({
  config,
  mode,
  targetFunctionKey,
  workingLevel,
  probeLevel,
  elapsedSeconds,
  phase,
  messages,
  isThinking,
  isTranscribing = false,
  isExaminerSpeaking,
  isListening,
  isMuted,
  micLevel,
  hasLiveMicMeter = false,
  sttSupported,
  directPttAvailable = false,
  sttUnavailable = false,
  sttError,
  onOpenPermissions,
  ttsUnsupported = false,
  ttsBlocked = false,
  onPlayBlocked,
  onRetryStart,
  apiError,
  draftResponse,
  wordLookup,
  callTitle,
  speakerLabel,
  situationReminder,
  onChangeDraft,
  onSendResponse,
  onToggleMute,
  inputMode = 'hands_free',
  onChangeInputMode,
  onPttStart,
  onPttEnd,
  onRepeatExaminer,
  onEndCall,
  onSpeakText,
  onSaveVocab,
}) => {
  const dialectInfo = getDialectInfo(config.language, config.dialect);
  // The call screen exists only while a call is active; keep the phone awake for it.
  useScreenWakeLock(true);
  const [hintOpen, setHintOpen] = useState(false);
  const canUsePttVoice = directPttAvailable || (sttSupported && !sttUnavailable);
  const isPttMode = inputMode === 'push_to_talk' && canUsePttVoice;
  const voiceFragile = sttSupported && voiceInputIsFragile(getBrowserEnv());
  const canUseDirectPttAtStart = inputMode === 'push_to_talk' && directPttAvailable;
  const [showKeyboard, setShowKeyboard] = useState(!canUseDirectPttAtStart && (!sttSupported || voiceFragile));
  const [showExaminerText, setShowExaminerText] = useState(false);
  // When voice input breaks mid-call in Hands-Free, typing is the immediate fallback: show it without being asked.
  const keyboardOpen = showKeyboard || (sttUnavailable && !isPttMode);
  const lastExaminerLine = [...messages].reverse().find((m) => m.role === 'examiner')?.text ?? '';
  const [waveTick, setWaveTick] = useState(0);
  const transcriptContainerRef = useRef<HTMLDivElement | null>(null);

  const isRoleplayScreen = Boolean(situationReminder);
  const effectiveSpeakerLabel = speakerLabel || 'Examiner';
  const pttReady = isPttMode && !isThinking && !isTranscribing && Boolean(onPttStart && onPttEnd);
  const ptt = usePushToTalkController({
    enabled: pttReady,
    onStartTurn: () => onPttStart?.() ?? false,
    onEndTurn: (opts) => onPttEnd?.(opts),
  });
  const isPttActive = isPttMode && ptt.isMicOpen;
  const isWaveActive = isPttMode
    ? isExaminerSpeaking || isPttActive || isThinking || isTranscribing
    : !isMuted && (isExaminerSpeaking || isListening || isThinking || isTranscribing);
  const targetFnSpec = targetFunctionKey ? getFunctionSpec(targetFunctionKey) : undefined;
  const activeStepLevel = phase === 'probe' || phase === 'roleplay' ? probeLevel : workingLevel;

  useEffect(() => {
    if (!isWaveActive) return;
    const id = window.setInterval(() => {
      setWaveTick((t) => (t + 1) % 1000);
    }, 90);
    return () => window.clearInterval(id);
  }, [isWaveActive]);

  useEffect(() => {
    if (mode !== 'practice') return;
    const el = transcriptContainerRef.current;
    if (!el) return;
    const rafId = window.requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [mode, messages, isThinking]);

  const effectiveAudioLevel = computeEffectiveMicWaveformLevel({
    isExaminerSpeaking,
    isListeningOrCapturing: isPttActive || (!isPttMode && isListening && !isMuted),
    isThinking: isThinking || isTranscribing,
    micLevel,
    hasLiveMicMeter,
    waveTick,
  });

  const waveformBars = buildWaveformBars(effectiveAudioLevel, isWaveActive, waveTick, 20);

  const statusLine = resolveOpiCallStatusLine({
    isThinking,
    isTranscribing,
    isExaminerSpeaking,
    isMuted,
    isListening,
    isPttMode,
    pttPhase: ptt.phase,
    mode,
    phase,
    messageCount: messages.length,
    speakerLabel: effectiveSpeakerLabel,
  });

  const orbRingClass = isExaminerSpeaking
    ? 'border-[#D99B26] shadow-[0_0_48px_rgba(217,155,38,0.22)]'
    : isPttActive
      ? 'border-emerald-400 shadow-[0_0_42px_rgba(52,211,153,0.22)]'
      : isTranscribing
        ? 'border-[#7DD3FC] shadow-[0_0_36px_rgba(125,211,252,0.18)]'
        : !isPttMode && isListening && !isMuted
          ? 'border-[#7DD3FC] shadow-[0_0_42px_rgba(125,211,252,0.18)]'
          : 'border-[#23303E]';

  const barColorClass = isExaminerSpeaking
    ? 'bg-[#D99B26]'
    : isPttActive
      ? 'bg-emerald-400'
      : !isPttMode && isListening && !isMuted
        ? 'bg-[#7DD3FC]'
        : 'bg-[#475569]';

  const handleSubmitDraft = (e: React.FormEvent) => {
    e.preventDefault();
    if (ptt.isMicOpen) ptt.reset();
    onSendResponse();
  };

  const handleRepeatClick = () => {
    if (ptt.isMicOpen) ptt.reset();
    onRepeatExaminer();
  };

  const handleEndClick = () => {
    if (ptt.isMicOpen) ptt.reset();
    onEndCall();
  };

  const handleSwitchInputMode = (next: LiveInputMode) => {
    if (ptt.isMicOpen) ptt.reset();
    onChangeInputMode?.(next);
  };

  return (
    <div
      data-testid="opi-call-screen"
      data-call-mode={mode}
      className="fixed inset-0 h-dvh z-50 bg-[#0B1117] text-[#E6EDF3] flex flex-col overflow-hidden"
    >
      {/* Top Call Bar: Exam keeps phase/level hidden; Practice surfaces current phase & hint button cleanly without truncation */}
      <header className="px-safe-4 sm:px-6 pt-safe-3 pb-2.5 min-h-[60px] flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-[#1D2835] bg-[#0B1117]/95 shrink-0">
        <p className="min-w-0 text-xs sm:text-sm font-medium text-[#CBD5E1] truncate">
          {callTitle ?? (mode === 'exam' ? 'OPI Exam Call' : 'OPI Practice Call')} · {LANGUAGE_LABELS[config.language]}{' '}
          ({dialectInfo.short})
        </p>

        <div className="flex items-center gap-2 shrink-0">
          {mode === 'practice' && (
            <button
              type="button"
              data-testid="opi-hint-toggle"
              onClick={() => setHintOpen((o) => !o)}
              className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                hintOpen
                  ? 'border-[#D99B26] bg-[#D99B26]/15 text-[#F3C669]'
                  : 'border-[#23303E] bg-[#111922] text-[#CBD5E1] hover:text-white'
              }`}
            >
              <HelpCircle className="w-3.5 h-3.5 text-[#D99B26]" />
              <span>Stuck? Hold for a hint</span>
            </button>
          )}

          <span
            data-testid="opi-elapsed-timer"
            aria-label="Elapsed call time"
            className="inline-flex items-center justify-center min-h-[40px] px-3 rounded-lg border border-[#23303E] bg-[#111922] font-mono text-sm font-semibold text-[#F8FAFC] tabular-nums"
          >
            {formatSecondsClock(elapsedSeconds)}
          </span>
        </div>

        {mode === 'practice' && !isRoleplayScreen && (
          <p data-testid="opi-practice-phase" className="w-full text-[11px] font-medium text-[#7DD3FC]">
            Phase: {formatPhaseLabel(phase)} · Level {activeStepLevel}
            {targetFnSpec ? ` · ${targetFnSpec.label}` : ''}
          </p>
        )}

        {situationReminder && (
          <div
            data-testid="roleplay-call-reminder"
            className="w-full rounded-lg border border-[#D99B26]/40 bg-[#111922] px-3 py-2 text-xs text-[#CBD5E1] space-y-0.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-[#F3C669]">Speaking with: {situationReminder.characterRole}</span>
              <span className="font-mono text-[#7DD3FC]">Register: {situationReminder.register}</span>
            </div>
            <p className="text-xs text-[#E6EDF3] leading-snug">{situationReminder.learnerGoal}</p>
          </div>
        )}
      </header>

      {/* Main Call Stage */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-3 sm:py-4 flex flex-col">
        <div className="w-full max-w-2xl mx-auto flex-1 flex flex-col justify-between gap-3 sm:gap-4">
          {apiError && (
            <div
              role="alert"
              className="rounded-lg border border-[#F87171]/40 bg-red-950/30 px-4 py-2.5 text-xs sm:text-sm text-red-200 space-y-2"
            >
              <p>{apiError}</p>
              {onRetryStart && messages.length === 0 && !isThinking && (
                <button
                  type="button"
                  data-testid="call-retry-start"
                  onClick={onRetryStart}
                  className="inline-flex items-center gap-1.5 min-h-[52px] px-4 rounded-lg bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42]"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Try again</span>
                </button>
              )}
            </div>
          )}

          {(ttsBlocked || ttsUnsupported) && lastExaminerLine && (
            <div
              data-testid="call-audio-fallback"
              className="rounded-lg border border-[#D99B26]/40 bg-[#111922] px-4 py-3 text-sm text-[#E6EDF3] space-y-2"
            >
              {ttsBlocked && (
                <>
                  <p className="text-xs text-[#CBD5E1]">
                    Your browser blocked the examiner's voice. Tap to hear it
                    {mode === 'exam' ? '.' : ', or read it below.'}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="call-tap-to-hear"
                      onClick={onPlayBlocked}
                      className="inline-flex items-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42]"
                    >
                      <Volume2 className="w-4 h-4" />
                      <span>Tap to hear the examiner</span>
                    </button>
                    {!showExaminerText && (
                      <button
                        type="button"
                        onClick={() => setShowExaminerText(true)}
                        className="min-h-[44px] px-3 rounded-lg text-xs text-[#94A3B8] hover:text-[#E6EDF3]"
                      >
                        Show the question as text
                      </button>
                    )}
                  </div>
                </>
              )}
              {ttsUnsupported && (
                <p className="text-xs text-[#CBD5E1]">
                  This browser can't speak the examiner's lines, so they appear as text.
                </p>
              )}
              {(showExaminerText || ttsUnsupported) && <p className="leading-relaxed">{lastExaminerLine}</p>}
            </div>
          )}

          {/* Practice-Only 5-Second Hint Drawer */}
          {mode === 'practice' && hintOpen && (
            <div data-testid="opi-practice-hint-drawer">
              <TotRetrievalHelper
                config={config}
                onSaveVocab={onSaveVocab}
                onSpeak={onSpeakText}
                onClose={() => setHintOpen(false)}
              />
            </div>
          )}

          {/* Central Examiner Orb + Live Waveform + Status Line */}
          <div
            className={`flex flex-col items-center justify-center text-center ${
              mode === 'exam' ? 'flex-1 py-8' : hintOpen ? 'py-1' : 'py-2.5'
            }`}
          >
            <div
              data-testid="examiner-orb"
              className={`relative rounded-full border-2 bg-[#111922] flex items-center justify-center transition-all duration-300 ${orbRingClass} ${
                mode === 'exam'
                  ? 'w-44 h-44 sm:w-52 sm:h-52'
                  : hintOpen
                    ? 'w-20 h-20 sm:w-28 sm:h-28'
                    : 'w-28 h-28 sm:w-32 sm:h-32'
              }`}
            >
              <div aria-hidden="true" className="flex items-center justify-center gap-[3px] h-14 px-4">
                {waveformBars.slice(0, mode === 'exam' ? 20 : 14).map((bar, idx) => (
                  <span
                    key={idx}
                    className={`w-[3px] rounded-full transition-all duration-100 ${barColorClass}`}
                    style={{height: `${Math.round(bar * (mode === 'exam' ? 56 : 38))}px`}}
                  />
                ))}
              </div>
            </div>

            <div className="mt-5 space-y-1.5">
              <p
                data-testid="call-status-line"
                aria-live="polite"
                className="font-display text-lg sm:text-xl font-semibold text-[#F8FAFC] inline-flex items-center justify-center gap-2"
              >
                {isTranscribing && <Loader2 className="w-4 h-4 animate-spin text-[#7DD3FC]" aria-hidden="true" />}
                <span>{statusLine}</span>
              </p>
              {isPttActive && hasLiveMicMeter && (
                <div
                  data-testid="opi-live-mic-meter"
                  className="mx-auto flex items-center justify-center gap-2 max-w-[200px]"
                >
                  <span className="text-[11px] text-[#94A3B8]">Mic</span>
                  <div className="h-1.5 flex-1 rounded-full bg-[#1C2836] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-emerald-400 transition-[width] duration-75"
                      style={{width: `${Math.round(Math.min(100, Math.max(4, micLevel * 100)))}%`}}
                    />
                  </div>
                </div>
              )}
              <p className="text-xs text-[#94A3B8]">
                {isPttMode
                  ? mode === 'exam'
                    ? 'Hold to talk or tap to lock · Outside noise stays blocked'
                    : 'Hold or tap to talk · Tap any examiner word below to save'
                  : mode === 'exam'
                    ? 'Phone-call conditions · Speak naturally when ready'
                    : 'Tap any examiner word below to look up or save to Vocab'}
              </p>
            </div>

            {/* Subtle turn submission bar when user has spoken/typed draft or toggled keyboard */}
            {(draftResponse.trim() || keyboardOpen) && (
              <form
                onSubmit={handleSubmitDraft}
                className="mt-5 w-full max-w-lg flex items-center gap-2"
              >
                <label htmlFor="opi-call-response-input" className="sr-only">
                  Your spoken or typed response
                </label>
                <input
                  id="opi-call-response-input"
                  type="text"
                  value={draftResponse}
                  onChange={(e) => onChangeDraft(e.target.value)}
                  placeholder={`Respond in ${LANGUAGE_LABELS[config.language]}…`}
                  className="flex-1 min-h-[48px] rounded-xl border border-[#23303E] bg-[#111922] px-4 py-2 text-sm text-[#E6EDF3] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#D99B26]"
                />
                <button
                  type="submit"
                  disabled={!draftResponse.trim() || isThinking}
                  aria-label="Send response"
                  className="min-h-[52px] min-w-[48px] px-4 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] disabled:opacity-40 transition-colors inline-flex items-center justify-center gap-1.5 shrink-0"
                >
                  <Send className="w-4 h-4" />
                  <span className="hidden sm:inline">Send</span>
                </button>
              </form>
            )}

            {sttError && (
              <div className="mt-2 max-w-md space-y-2">
                <p className="text-xs text-amber-300">{sttError}</p>
                {onOpenPermissions && (
                  <button
                    type="button"
                    onClick={onOpenPermissions}
                    className="inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#7DD3FC] hover:text-white hover:border-[#7DD3FC]/60 transition-colors"
                  >
                    Check iPhone &amp; Mic Permissions
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Practice-Only Live Interactive Transcript (Strictly omitted in Exam mode) */}
          {mode === 'practice' && (
            <section
              data-testid="opi-practice-transcript"
              aria-label="Live practice transcript"
              className="rounded-xl border border-[#23303E] bg-[#111922] flex flex-col flex-1 min-h-[168px] max-h-[340px]"
            >
              <div className="px-4 py-2.5 border-b border-[#23303E] flex items-center justify-between text-xs text-[#94A3B8]">
                <span>Live Transcript · Tap any examiner word to save</span>
                <span className="font-mono tabular-nums text-[#7D8FA3]">{messages.length} turns</span>
              </div>

              <div ref={transcriptContainerRef} className="flex-1 overflow-y-auto p-4 space-y-4">
                {messages.map((msg) => {
                  const isExaminer = msg.role === 'examiner';
                  return (
                    <div key={msg.id} className={`flex flex-col ${isExaminer ? 'items-start' : 'items-end'}`}>
                      <div className="flex items-center gap-2 text-xs text-[#7D8FA3] mb-1 px-1">
                        <span className="font-medium text-[#CBD5E1]">{isExaminer ? 'Examiner' : 'You'}</span>
                        {typeof msg.elapsedSeconds === 'number' && (
                          <span className="font-mono tabular-nums">{formatSecondsClock(msg.elapsedSeconds)}</span>
                        )}
                        {isExaminer && (
                          <button
                            type="button"
                            onClick={() => onSpeakText(msg.text)}
                            aria-label="Replay examiner turn"
                            className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] text-[#94A3B8] hover:text-[#F3C669]"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div
                        className={`max-w-[92%] sm:max-w-[85%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
                          isExaminer
                            ? 'bg-[#16202B] border border-[#253545] text-[#F1F5F9]'
                            : 'bg-[#1D2835] border border-[#2E4054] text-[#E6EDF3]'
                        }`}
                      >
                        {isExaminer ? (
                          <TappableText
                            text={msg.text}
                            activeWord={wordLookup.lookup?.messageId === msg.id ? wordLookup.lookup.word : undefined}
                            onWordTap={(word) => wordLookup.lookUpWord(msg.id, word, msg.text)}
                          />
                        ) : (
                          <p>{msg.text}</p>
                        )}
                      </div>

                      {isExaminer && wordLookup.lookup?.messageId === msg.id && (
                        <WordLookupPopover
                          lookup={wordLookup.lookup}
                          onClose={wordLookup.close}
                          onRetry={wordLookup.retry}
                          onSave={wordLookup.save}
                          loadingLabel="Looking up contextual register…"
                        />
                      )}
                    </div>
                  );
                })}

                {isThinking && (
                  <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D99B26]" />
                    <span>Examiner speaking next…</span>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      </div>

      {/* Bottom Call Control Dock: Push-to-Talk bar OR 3 Round Buttons (Mute, End call, Repeat) */}
      <footer className="px-safe-4 sm:px-6 pt-3.5 pb-safe-4 border-t border-[#1D2835] bg-[#0D141C]/95 shrink-0">
        {isPttMode ? (
          <div className="max-w-md mx-auto space-y-2.5">
            <div className="flex items-center justify-center">
              <PushToTalkButton
                controller={ptt}
                partnerSpeaking={isExaminerSpeaking}
                disabled={!pttReady}
                variant="mobile-dock"
                actionType="capture"
                testIdPrefix="opi-ptt"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="call-btn-repeat"
                onClick={handleRepeatClick}
                disabled={isThinking || messages.length === 0}
                aria-label="Ask examiner to repeat"
                className="inline-flex items-center justify-center gap-1.5 min-h-[48px] px-3.5 rounded-xl border border-[#2E4054] bg-[#16202B] text-xs font-medium text-[#F8FAFC] hover:bg-[#1E2C3A] disabled:opacity-40 transition-colors"
              >
                <RotateCcw className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Repeat</span>
              </button>

              <button
                type="button"
                data-testid="call-btn-end"
                onClick={handleEndClick}
                aria-label="End call"
                className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 rounded-xl bg-[#DC2626] hover:bg-[#EF4444] text-white text-xs sm:text-sm font-semibold shadow-lg shadow-red-950/50 transition-colors"
              >
                <PhoneOff className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>End call</span>
              </button>

              {onChangeInputMode && sttSupported && !sttUnavailable ? (
                <button
                  type="button"
                  data-testid="opi-ptt-mode-toggle"
                  onClick={() => handleSwitchInputMode('hands_free')}
                  aria-label="Switch to Hands-Free open microphone"
                  className="inline-flex items-center justify-center gap-1.5 min-h-[48px] px-3 rounded-xl border border-[#2E4054] bg-[#16202B] text-xs font-medium text-[#CBD5E1] hover:text-white hover:bg-[#1E2C3A] transition-colors whitespace-nowrap"
                >
                  <Mic className="w-3.5 h-3.5 text-[#7DD3FC] shrink-0" aria-hidden="true" />
                  <span>Hands-Free</span>
                </button>
              ) : (
                <span className="w-[88px]" aria-hidden="true" />
              )}
            </div>
          </div>
        ) : (
          <div className="max-w-md mx-auto flex items-center justify-around gap-4">
            {/* 1. Mute */}
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                data-testid="call-btn-mute"
                onClick={onToggleMute}
                aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'}
                aria-pressed={isMuted}
                className={`w-14 h-14 sm:w-16 sm:h-16 rounded-full border flex items-center justify-center transition-colors ${
                  isMuted
                    ? 'border-[#D99B26] bg-[#D99B26]/20 text-[#F3C669]'
                    : 'border-[#2E4054] bg-[#16202B] text-[#F8FAFC] hover:bg-[#1E2C3A]'
                }`}
              >
                {isMuted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
              </button>
              <span className="text-xs font-medium text-[#CBD5E1]">{isMuted ? 'Muted' : 'Mute'}</span>
            </div>

            {/* 2. End Call (Red) */}
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                data-testid="call-btn-end"
                onClick={handleEndClick}
                aria-label="End call"
                className="w-16 h-16 sm:w-[70px] sm:h-[70px] rounded-full bg-[#DC2626] hover:bg-[#EF4444] text-white flex items-center justify-center shadow-lg shadow-red-950/50 transition-colors"
              >
                <PhoneOff className="w-6 h-6 sm:w-7 sm:h-7" />
              </button>
              <span className="text-xs font-semibold text-[#F87171]">End call</span>
            </div>

            {/* 3. Repeat */}
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                data-testid="call-btn-repeat"
                onClick={handleRepeatClick}
                disabled={isThinking || messages.length === 0}
                aria-label="Ask examiner to repeat"
                className="w-14 h-14 sm:w-16 sm:h-16 rounded-full border border-[#2E4054] bg-[#16202B] text-[#F8FAFC] hover:bg-[#1E2C3A] disabled:opacity-40 flex items-center justify-center transition-colors"
              >
                <RotateCcw className="w-5 h-5 sm:w-6 sm:h-6" />
              </button>
              <span className="text-xs font-medium text-[#CBD5E1]">Repeat</span>
            </div>
          </div>
        )}

        {voiceFragile && (
          <p
            data-testid="call-voice-tip"
            className="mt-2 text-center text-[11px] leading-snug text-[#94A3B8] max-w-md mx-auto"
          >
            {IOS_VOICE_TIP}
          </p>
        )}

        {/* Unobtrusive mode & keyboard toggles */}
        {(canUsePttVoice || (sttSupported && !sttUnavailable)) && (
          <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
            {!isPttMode && canUsePttVoice && onChangeInputMode && (
              <button
                type="button"
                data-testid="opi-ptt-mode-toggle"
                onClick={() => handleSwitchInputMode('push_to_talk')}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs font-medium text-[#CBD5E1] hover:text-white transition-colors"
              >
                <Mic className="w-3.5 h-3.5 text-[#D99B26]" aria-hidden="true" />
                <span>Use Push-to-Talk</span>
              </button>
            )}
            {!sttUnavailable && (
              <button
                type="button"
                onClick={() => setShowKeyboard((s) => !s)}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-xs text-[#94A3B8] hover:text-[#E6EDF3] transition-colors"
              >
                <Keyboard className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{showKeyboard ? 'Hide keyboard input' : 'Type answer instead'}</span>
              </button>
            )}
          </div>
        )}
      </footer>
    </div>
  );
};
