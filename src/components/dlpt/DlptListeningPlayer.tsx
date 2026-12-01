import React from 'react';
import {Headphones, Loader2, Play, RotateCcw, Volume2} from 'lucide-react';
import type {DlptPassage} from '../../types';
import type {PassageAudio} from './usePassageAudio';

interface DlptListeningPlayerProps {
  passage: DlptPassage;
  audio: PassageAudio;
  /** Test-like: plays per press (2, with a tone). `null` = Practice: one play per press, as often as you like. */
  plays: number | null;
  tone: boolean;
  /** Use Gemini's natural voice when available (else the device voice). */
  naturalVoice: boolean;
  onDone: () => void;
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
  onDone,
  onBroken,
}) => {
  const {state} = audio;
  const mine = state.passageId === passage.id;
  const busy = mine && (state.status === 'loading' || state.status === 'playing' || state.status === 'tone');
  const done = state.playsDone[passage.id] ?? 0;
  const limit = plays ?? Infinity;
  const exhausted = done >= limit;
  const testLike = plays !== null;

  const start = () => {
    if (busy || exhausted) return;
    audio.play({
      passageId: passage.id,
      text: passage.text,
      language: passage.language,
      dialect: passage.dialectId,
      times: testLike ? limit - done : 1,
      tone,
      natural: naturalVoice,
      onFinished: onDone,
    });
  };

  let label: string;
  if (mine && state.status === 'loading') label = 'Preparing audio…';
  else if (mine && state.status === 'tone') label = 'Tone… second play next';
  else if (mine && state.status === 'playing')
    label = testLike ? `Playing (${state.playNumber} of ${limit})…` : 'Playing…';
  else if (exhausted) label = `Played ${limit === 2 ? 'twice' : `${limit} times`} · no more replays`;
  else if (done > 0) label = 'Replay';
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
        {!exhausted && !busy && (
          <span className="text-xs text-[#94A3B8]">
            {testLike ? 'You can answer while it plays. Next appears when it ends.' : 'Replay as often as you like.'}
          </span>
        )}
      </div>

      {mine && state.status === 'blocked' && (
        <button
          type="button"
          data-testid="dlpt-audio-resume"
          onClick={audio.resume}
          className="inline-flex items-center gap-2 px-4 min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold"
        >
          <Play className="w-4 h-4" aria-hidden="true" />
          Your browser paused the audio. Tap to continue
        </button>
      )}

      {mine && state.status === 'error' && (
        <div role="alert" className="rounded-lg border border-[#F87171]/40 bg-red-950/30 p-3 space-y-2">
          <p className="text-xs sm:text-sm text-red-200">
            {state.error ?? 'The audio could not play.'} This passage can't be used for listening here.
          </p>
          <button
            type="button"
            data-testid="dlpt-audio-skip"
            onClick={onBroken}
            className="inline-flex items-center px-4 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-xs font-semibold text-[#E2E8F0]"
          >
            Skip this passage
          </button>
        </div>
      )}

      {mine && state.voice && (
        <p className="text-[11px] text-[#7D8FA3]">
          {state.voice === 'natural'
            ? 'Natural computer voice reading the article text.'
            : 'Your device’s voice is reading the article text (the natural voice is unavailable right now).'}
        </p>
      )}
    </div>
  );
};
