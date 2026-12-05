import React from 'react';
import {Headphones, Loader2, Play, RotateCcw, Volume2} from 'lucide-react';
import type {DlptPassage} from '../../types';
import {formatClipClock, resolvePassageDialect} from '../../utils/dlptAudio';
import type {PassageAudio} from './usePassageAudio';

interface DlptListeningPlayerProps {
  passage: DlptPassage;
  audio: PassageAudio;
  /** Test-like: plays per press (2, with a tone). `null` = Practice: one play per press, as often as you like. */
  plays: number | null;
  tone: boolean;
  /** Use Gemini's natural voice when available (else the device voice). */
  naturalVoice: boolean;
  /** Learner's chosen dialect from Settings (used when a passage has neutral/generic dialect metadata). */
  learnerDialect?: string;
  /** True once the session considers this passage's audio finished (including Continue without audio). */
  audioDone?: boolean;
  /** True when the learner has already answered at least one question on this passage. */
  hasAnswers?: boolean;
  onDone: () => void;
  onContinueWithoutAudio?: () => void;
  onBroken: () => void;
}

/**
 * Test-like: one Play press plays the passage twice with a tone before the second play; after that it is locked.
 * Practice: Play and Replay as often as you like.
 */
export const DlptListeningPlayer: React.FC<DlptListeningPlayerProps> = ({
  passage,
  audio,
  plays,
  tone,
  naturalVoice,
  learnerDialect,
  audioDone = false,
  hasAnswers = false,
  onDone,
  onContinueWithoutAudio,
  onBroken,
}) => {
  const {state} = audio;
  const mine = state.passageId === passage.id;
  const busy = mine && (state.status === 'loading' || state.status === 'playing' || state.status === 'tone');
  const done = state.playsDone[passage.id] ?? 0;
  const limit = plays ?? Infinity;
  const testLike = plays !== null;
  const exhausted = testLike && (done >= limit || audioDone);
  const hasError = mine && state.status === 'error';
  const canContinueWithoutAudio = testLike && !exhausted && (done > 0 || hasAnswers);

  const start = () => {
    if (busy || exhausted) return;
    audio.play({
      passageId: passage.id,
      text: passage.text,
      language: passage.language,
      dialect: resolvePassageDialect(passage.dialectId, learnerDialect),
      times: testLike ? limit - done : 1,
      tone,
      natural: naturalVoice,
      audioClip: passage.audioClip,
      onFinished: onDone,
    });
  };

  let label: string;
  if (mine && state.status === 'loading') label = 'Preparing audio…';
  else if (mine && state.status === 'tone') label = 'Tone… second play next';
  else if (mine && state.status === 'playing')
    label = testLike ? `Playing (${state.playNumber} of ${limit})…` : 'Playing…';
  else if (exhausted)
    label =
      done >= limit
        ? `Played ${limit === 2 ? 'twice' : `${limit} times`} · no more replays`
        : 'Continuing without audio';
  else if (done > 0) label = testLike ? `Play again (${done + 1} of ${limit})` : 'Replay';
  else label = testLike ? `Play audio (plays ${limit === 2 ? 'twice' : `${limit} times`})` : 'Play audio';

  return (
    <div className="pt-2 border-t border-[#23303E] space-y-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          data-testid="dlpt-play-btn"
          onClick={start}
          disabled={busy || exhausted}
          aria-live="polite"
          className={`inline-flex items-center gap-2 px-4 min-h-[52px] rounded-xl text-sm font-semibold transition-colors ${
            exhausted
              ? 'bg-[#16202B] text-[#94A3B8] border border-[#23303E] cursor-not-allowed'
              : busy
                ? 'bg-[#7DD3FC]/15 text-[#7DD3FC] border border-[#7DD3FC]/40 cursor-wait'
                : hasError
                  ? 'bg-[#16202B] text-[#CBD5E1] border border-[#23303E] hover:border-[#D99B26]/50'
                  : 'bg-[#D99B26] text-[#0B1117] hover:bg-[#E5AE42]'
          }`}
        >
          {mine && state.status === 'loading' ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : busy ? (
            <Volume2 className="w-4 h-4 animate-pulse" aria-hidden="true" />
          ) : exhausted ? (
            <Headphones className="w-4 h-4" aria-hidden="true" />
          ) : done > 0 ? (
            <RotateCcw className="w-4 h-4" aria-hidden="true" />
          ) : (
            <Play className="w-4 h-4" aria-hidden="true" />
          )}
          <span>{label}</span>
        </button>
        {mine && state.status === 'playing' && state.voice === 'real' && state.durationSec > 0 && (
          <span data-testid="dlpt-clip-clock" className="font-mono text-xs text-[#94A3B8] tabular-nums">
            {formatClipClock(state.elapsedSec)} / {formatClipClock(state.durationSec)}
          </span>
        )}
        {!exhausted && !busy && !hasError && (
          <span className="text-xs text-[#94A3B8]">
            {testLike ? 'You can answer while it plays. Next appears when it ends.' : 'Replay as often as you like.'}
          </span>
        )}
      </div>

      {mine && state.status === 'blocked' && (
        <div className="space-y-1.5">
          <button
            type="button"
            data-testid="dlpt-audio-resume"
            onClick={audio.resume}
            className="inline-flex items-center gap-2 px-4 min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold"
          >
            <Play className="w-4 h-4" aria-hidden="true" />
            Your browser paused the audio. Tap to continue
          </button>
          {state.errorDetails && (
            <p data-testid="dlpt-audio-blocked-details" className="text-[11px] text-[#94A3B8]">
              Details: {state.errorDetails}
            </p>
          )}
        </div>
      )}

      {hasError && (
        <div
          role="alert"
          data-testid="dlpt-audio-error"
          className="rounded-lg border border-[#F87171]/40 bg-red-950/30 p-3 space-y-2.5"
        >
          <div className="space-y-1">
            <p className="text-xs sm:text-sm text-red-200">
              {state.error ?? 'The audio could not play.'}{' '}
              {canContinueWithoutAudio
                ? 'You can retry the remaining audio, continue without audio, or skip this passage.'
                : 'Try playing the audio again, or skip this passage.'}
            </p>
            {state.errorDetails && (
              <p data-testid="dlpt-audio-error-details" className="text-[11px] text-[#FCA5A5]">
                Details: {state.errorDetails}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!exhausted && (
              <button
                type="button"
                data-testid="dlpt-audio-retry"
                onClick={start}
                className="inline-flex items-center px-4 min-h-[52px] rounded-xl bg-[#D99B26] text-sm font-semibold text-[#0B1117] hover:bg-[#E5AE42] transition-colors"
              >
                Try audio again
              </button>
            )}
            {canContinueWithoutAudio && onContinueWithoutAudio && (
              <button
                type="button"
                data-testid="dlpt-audio-continue"
                onClick={() => {
                  audio.clearError();
                  onContinueWithoutAudio();
                }}
                className="inline-flex items-center px-4 min-h-[52px] rounded-xl border border-[#23303E] bg-[#111922] text-sm font-semibold text-[#E2E8F0] hover:border-[#7DD3FC]/50 transition-colors"
              >
                Continue without audio
              </button>
            )}
            <button
              type="button"
              data-testid="dlpt-audio-skip"
              onClick={() => {
                audio.stop();
                onBroken();
              }}
              className="inline-flex items-center px-4 min-h-[52px] rounded-xl border border-[#23303E] bg-[#111922] text-sm font-semibold text-[#E2E8F0] hover:border-[#F87171]/50 transition-colors"
            >
              Skip this passage
            </button>
          </div>
        </div>
      )}

      {mine && !hasError && state.voice === 'real' && (
        <p data-testid="dlpt-real-audio-note" className="text-[11px] text-[#7D8FA3]">
          {passage.audioClip?.origin === 'library_audio'
            ? 'Original recording from the reviewed audio library. The speech is not edited; only music or branding is removed where the license requires it.'
            : passage.audioClip?.origin === 'unit_bank_audio'
              ? 'Original recording from your unit audio bank.'
              : 'Original public broadcast recording.'}
        </p>
      )}
      {mine && !hasError && state.voice === 'device' && (
        <p data-testid="dlpt-device-voice-note" className="text-xs text-[#94A3B8]">
          Using your phone&apos;s voice
        </p>
      )}
      {mine && !hasError && state.voice === 'natural' && (
        <p className="text-[11px] text-[#7D8FA3]">Natural computer voice reading the article text.</p>
      )}
    </div>
  );
};
