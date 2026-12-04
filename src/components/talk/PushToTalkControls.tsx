import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Lock, Mic, Send, X} from 'lucide-react';
import {
  createInitialPttState,
  formatPttDuration,
  isPttMicOpen,
  onPttCancel,
  onPttHoldTimerElapsed,
  onPttKeyboardHoldEnd,
  onPttKeyboardHoldStart,
  onPttPointerCancel,
  onPttPointerDown,
  onPttPointerUp,
  PTT_HOLD_THRESHOLD_MS,
  type PttPhase,
  type PttState,
  type PttTransition,
} from '../../utils/pushToTalk';

export interface UsePushToTalkControllerOptions {
  /** True only when live session is connected in Push-to-Talk mode and ready for input. */
  enabled: boolean;
  onStartTurn: () => boolean;
  onEndTurn: (options?: {cancel?: boolean}) => void;
}

export interface PushToTalkController {
  phase: PttPhase;
  isMicOpen: boolean;
  elapsedSeconds: number;
  handlePointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  handlePointerUp: (e: React.PointerEvent<HTMLButtonElement>) => void;
  handlePointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => void;
  handleCancel: () => void;
  reset: () => void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Coordinates the pure Push-to-Talk gesture state machine with timers, desktop Space/Escape shortcuts,
 * and visibility/blur safety cleanup.
 */
export function usePushToTalkController({
  enabled,
  onStartTurn,
  onEndTurn,
}: UsePushToTalkControllerOptions): PushToTalkController {
  const [phase, setPhase] = useState<PttPhase>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const stateRef = useRef<PttState>(createInitialPttState());
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startTurnRef = useRef(onStartTurn);
  const endTurnRef = useRef(onEndTurn);
  startTurnRef.current = onStartTurn;
  endTurnRef.current = onEndTurn;

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const applyTransition = useCallback(
    (transition: PttTransition) => {
      if (transition.clearHoldTimer) clearHoldTimer();

      if (transition.effect === 'start_turn') {
        const started = startTurnRef.current();
        if (!started) {
          clearHoldTimer();
          stateRef.current = createInitialPttState();
          setPhase('idle');
          return;
        }
      }

      stateRef.current = transition.state;
      setPhase(transition.state.phase);

      if (transition.startHoldTimer) {
        clearHoldTimer();
        holdTimerRef.current = setTimeout(() => {
          holdTimerRef.current = null;
          const next = onPttHoldTimerElapsed(stateRef.current);
          stateRef.current = next.state;
          setPhase(next.state.phase);
        }, PTT_HOLD_THRESHOLD_MS);
      }

      if (transition.effect === 'end_turn') {
        endTurnRef.current();
      } else if (transition.effect === 'cancel_turn') {
        endTurnRef.current({cancel: true});
      }
    },
    [clearHoldTimer]
  );

  const reset = useCallback(() => {
    clearHoldTimer();
    const wasOpen = isPttMicOpen(stateRef.current.phase);
    stateRef.current = createInitialPttState();
    setPhase('idle');
    setElapsedSeconds(0);
    if (wasOpen) endTurnRef.current();
  }, [clearHoldTimer]);

  // Reset immediately whenever PTT mode is disabled or the live call ends.
  useEffect(() => {
    if (!enabled) {
      clearHoldTimer();
      stateRef.current = createInitialPttState();
      setPhase('idle');
      setElapsedSeconds(0);
    }
  }, [clearHoldTimer, enabled]);

  // Live elapsed-seconds counter while holding or tap-locked.
  const isMicOpen = isPttMicOpen(phase);
  useEffect(() => {
    if (!isMicOpen) {
      setElapsedSeconds(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedSeconds(0);
    const intervalId = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 250);
    return () => window.clearInterval(intervalId);
  }, [isMicOpen]);

  // Desktop keyboard shortcuts (hold Space to talk; Escape to cancel tap-lock) + window blur safety.
  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && isPttMicOpen(stateRef.current.phase)) {
        e.preventDefault();
        applyTransition(onPttCancel(stateRef.current));
        return;
      }
      if (e.code !== 'Space' || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableElement(e.target)) return;
      // Don't hijack Space when focused on a regular button/link other than our PTT button.
      if (
        e.target instanceof HTMLElement &&
        (e.target.tagName === 'BUTTON' || e.target.tagName === 'A') &&
        !e.target.dataset.pttButton
      ) {
        return;
      }
      e.preventDefault();
      applyTransition(onPttKeyboardHoldStart(stateRef.current, Date.now()));
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      if (stateRef.current.phase === 'holding' && stateRef.current.activePointerId === null) {
        e.preventDefault();
        applyTransition(onPttKeyboardHoldEnd(stateRef.current));
      }
    };

    const handleVisibilityOrBlur = () => {
      if (isPttMicOpen(stateRef.current.phase)) {
        reset();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleVisibilityOrBlur);
    document.addEventListener('visibilitychange', handleVisibilityOrBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleVisibilityOrBlur);
      document.removeEventListener('visibilitychange', handleVisibilityOrBlur);
    };
  }, [applyTransition, enabled, reset]);

  useEffect(() => () => clearHoldTimer(), [clearHoldTimer]);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (!enabled) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events in tests or older browsers may not support capture
      }
      applyTransition(onPttPointerDown(stateRef.current, e.pointerId, Date.now()));
    },
    [applyTransition, enabled]
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (!enabled) return;
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore release failures
        }
      }
      applyTransition(onPttPointerUp(stateRef.current, e.pointerId, Date.now()));
    },
    [applyTransition, enabled]
  );

  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (!enabled) return;
      applyTransition(onPttPointerCancel(stateRef.current, e.pointerId));
    },
    [applyTransition, enabled]
  );

  const handleCancel = useCallback(() => {
    if (!enabled) return;
    applyTransition(onPttCancel(stateRef.current));
  }, [applyTransition, enabled]);

  return {
    phase,
    isMicOpen,
    elapsedSeconds,
    handlePointerDown,
    handlePointerUp,
    handlePointerCancel,
    handleCancel,
    reset,
  };
}

interface PushToTalkButtonProps {
  controller: PushToTalkController;
  partnerSpeaking: boolean;
  disabled: boolean;
  variant: 'stage' | 'mobile-dock';
  /** 'send' for live streaming (Talk); 'capture' for turn-based speech capture (OPI). */
  actionType?: 'send' | 'capture';
  /** Prefix for data-testid attributes (defaults to 'talk-ptt'). */
  testIdPrefix?: string;
}

/**
 * Dual-action Hold-to-Talk / Tap-to-Lock button.
 * - Idle: Amber primary CTA ("Hold or tap to talk", or "Press to interrupt" while partner speaks).
 * - Pressing / Holding: Active emerald capture state ("Release to send" or "Release to stop mic").
 * - Tap-Locked: High-contrast locked state ("Mic locked · Tap to send/stop") with adjacent Cancel button.
 */
export const PushToTalkButton: React.FC<PushToTalkButtonProps> = ({
  controller,
  partnerSpeaking,
  disabled,
  variant,
  actionType = 'send',
  testIdPrefix = 'talk-ptt',
}) => {
  const {phase, elapsedSeconds, handlePointerDown, handlePointerUp, handlePointerCancel, handleCancel} = controller;
  const isHolding = phase === 'holding' || phase === 'pressing';
  const isLocked = phase === 'locked';
  const timerLabel = formatPttDuration(elapsedSeconds);

  const label = isLocked
    ? actionType === 'capture'
      ? 'Mic locked · Tap to stop'
      : 'Mic locked · Tap to send'
    : isHolding
      ? actionType === 'capture'
        ? 'Release to stop mic'
        : 'Release to send'
      : partnerSpeaking
        ? 'Press to interrupt & speak'
        : 'Hold or tap to talk';

  const testId = variant === 'mobile-dock' ? `${testIdPrefix}-btn-mobile` : `${testIdPrefix}-btn`;
  const cancelTestId = variant === 'mobile-dock' ? `${testIdPrefix}-cancel-mobile` : `${testIdPrefix}-cancel`;

  const buttonClasses = isLocked
    ? 'border-2 border-[#D99B26] bg-[#1D2A24] text-[#F8FAFC] hover:bg-[#23332C]'
    : isHolding
      ? 'border-2 border-emerald-300 bg-emerald-400 text-[#0B1117] scale-[0.985]'
      : 'bg-[#D99B26] text-[#0B1117] hover:bg-[#E5AE42] active:scale-[0.985]';

  return (
    <div
      className={
        variant === 'mobile-dock'
          ? 'flex-1 flex items-center gap-2 min-w-0'
          : 'w-full max-w-sm flex items-center justify-center gap-2.5'
      }
    >
      <button
        type="button"
        data-testid={testId}
        data-ptt-button="true"
        data-ptt-phase={phase}
        disabled={disabled}
        aria-pressed={phase !== 'idle'}
        aria-label={label}
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onContextMenu={(e) => e.preventDefault()}
        className={`flex-1 inline-flex items-center justify-center gap-2.5 min-h-[56px] px-5 rounded-xl text-sm font-semibold transition-all touch-none select-none disabled:opacity-45 ${buttonClasses}`}
      >
        {isLocked ? (
          <Lock className="w-4 h-4 text-[#F3C669] shrink-0" aria-hidden="true" />
        ) : isHolding ? (
          actionType === 'capture' ? (
            <Mic className="w-4 h-4 animate-pulse shrink-0" aria-hidden="true" />
          ) : (
            <Send className="w-4 h-4 shrink-0" aria-hidden="true" />
          )
        ) : (
          <Mic className="w-4 h-4 shrink-0" aria-hidden="true" />
        )}
        <span className="truncate">{label}</span>
        {(isHolding || isLocked) && (
          <span className={`font-mono text-xs tabular-nums shrink-0 ${isLocked ? 'text-[#F3C669]' : 'text-[#0B1117]'}`}>
            {timerLabel}
          </span>
        )}
      </button>

      {isLocked && (
        <button
          type="button"
          data-testid={cancelTestId}
          onClick={handleCancel}
          aria-label="Cancel locked microphone"
          className="min-h-[56px] min-w-[52px] px-3 rounded-xl border border-[#2E4054] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#475569] transition-colors flex items-center justify-center gap-1 shrink-0"
        >
          <X className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">Cancel</span>
        </button>
      )}
    </div>
  );
};
