/**
 * Pure, deterministic state machine for dual-action Push-to-Talk (hold to talk, or quick tap to lock mic).
 *
 * Gesture rules:
 * - Idle + pointerdown: immediately open mic (`start_turn`) so the first syllable is never clipped,
 *   enter `pressing`, and start a 280 ms hold timer.
 * - Pressing + hold timer fires: transition to `holding` (releasing will send the turn).
 * - Pressing + pointerup before 280 ms: quick tap -> transition to `locked` (mic stays open hands-free).
 * - Pressing + pointerup at/after 280 ms (if timer lagged): treat as hold release -> `idle` (`end_turn`).
 * - Holding + pointerup: release sends turn -> `idle` (`end_turn`).
 * - Locked + pointerdown: tapping again finishes and sends turn -> `idle` (`end_turn`).
 * - Any active phase + Cancel: cleanly stops capture -> `idle` (`cancel_turn`).
 * - Pressing/Holding + pointercancel (OS gesture/notification): safely finishes -> `idle` (`end_turn`).
 */

export const PTT_HOLD_THRESHOLD_MS = 280;

export type PttPhase = 'idle' | 'pressing' | 'holding' | 'locked';

export interface PttState {
  phase: PttPhase;
  activePointerId: number | null;
  pressedAtMs: number | null;
}

export type PttEffect = 'none' | 'start_turn' | 'end_turn' | 'cancel_turn';

export interface PttTransition {
  state: PttState;
  effect: PttEffect;
  startHoldTimer: boolean;
  clearHoldTimer: boolean;
}

export const INITIAL_PTT_STATE: Readonly<PttState> = {
  phase: 'idle',
  activePointerId: null,
  pressedAtMs: null,
};

export function createInitialPttState(): PttState {
  return {phase: 'idle', activePointerId: null, pressedAtMs: null};
}

export function isPttMicOpen(phase: PttPhase): boolean {
  return phase !== 'idle';
}

function noop(state: PttState): PttTransition {
  return {state, effect: 'none', startHoldTimer: false, clearHoldTimer: false};
}

export function onPttPointerDown(state: PttState, pointerId: number, nowMs: number): PttTransition {
  if (state.phase === 'idle') {
    return {
      state: {phase: 'pressing', activePointerId: pointerId, pressedAtMs: nowMs},
      effect: 'start_turn',
      startHoldTimer: true,
      clearHoldTimer: false,
    };
  }
  if (state.phase === 'locked') {
    return {
      state: createInitialPttState(),
      effect: 'end_turn',
      startHoldTimer: false,
      clearHoldTimer: true,
    };
  }
  // Ignore secondary touch points while already pressing or holding.
  return noop(state);
}

export function onPttHoldTimerElapsed(state: PttState): PttTransition {
  if (state.phase !== 'pressing') return noop(state);
  return {
    state: {...state, phase: 'holding'},
    effect: 'none',
    startHoldTimer: false,
    clearHoldTimer: false,
  };
}

export function onPttPointerUp(
  state: PttState,
  pointerId: number,
  nowMs: number,
  holdThresholdMs = PTT_HOLD_THRESHOLD_MS
): PttTransition {
  if (state.phase === 'idle' || state.phase === 'locked') return noop(state);
  if (state.activePointerId !== null && state.activePointerId !== pointerId) return noop(state);

  if (state.phase === 'holding') {
    return {
      state: createInitialPttState(),
      effect: 'end_turn',
      startHoldTimer: false,
      clearHoldTimer: true,
    };
  }

  // state.phase === 'pressing'
  const elapsed = state.pressedAtMs !== null ? Math.max(0, nowMs - state.pressedAtMs) : 0;
  if (elapsed >= holdThresholdMs) {
    return {
      state: createInitialPttState(),
      effect: 'end_turn',
      startHoldTimer: false,
      clearHoldTimer: true,
    };
  }

  // Quick tap: latch the mic open hands-free until the next tap or Cancel.
  return {
    state: {phase: 'locked', activePointerId: null, pressedAtMs: null},
    effect: 'none',
    startHoldTimer: false,
    clearHoldTimer: true,
  };
}

export function onPttPointerCancel(state: PttState, pointerId: number): PttTransition {
  if (state.phase !== 'pressing' && state.phase !== 'holding') return noop(state);
  if (state.activePointerId !== null && state.activePointerId !== pointerId) return noop(state);
  return {
    state: createInitialPttState(),
    effect: 'end_turn',
    startHoldTimer: false,
    clearHoldTimer: true,
  };
}

export function onPttCancel(state: PttState): PttTransition {
  if (state.phase === 'idle') return noop(state);
  return {
    state: createInitialPttState(),
    effect: 'cancel_turn',
    startHoldTimer: false,
    clearHoldTimer: true,
  };
}

export function onPttKeyboardHoldStart(state: PttState, nowMs: number): PttTransition {
  if (state.phase !== 'idle') return noop(state);
  return {
    state: {phase: 'holding', activePointerId: null, pressedAtMs: nowMs},
    effect: 'start_turn',
    startHoldTimer: false,
    clearHoldTimer: false,
  };
}

export function onPttKeyboardHoldEnd(state: PttState): PttTransition {
  if (state.phase !== 'holding' || state.activePointerId !== null) return noop(state);
  return {
    state: createInitialPttState(),
    effect: 'end_turn',
    startHoldTimer: false,
    clearHoldTimer: true,
  };
}

export function formatPttDuration(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? `0${secs}` : secs}`;
}
