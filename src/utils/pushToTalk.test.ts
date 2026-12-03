import test from 'node:test';
import assert from 'node:assert/strict';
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
} from './pushToTalk.ts';
import {getLiveInputModeOption, normalizeLiveInputMode} from './liveMicGate.ts';

test('normalizeLiveInputMode defaults safely to hands_free and preserves push_to_talk', () => {
  assert.equal(normalizeLiveInputMode('push_to_talk'), 'push_to_talk');
  assert.equal(normalizeLiveInputMode('hands_free'), 'hands_free');
  assert.equal(normalizeLiveInputMode(undefined), 'hands_free');
  assert.equal(normalizeLiveInputMode('invalid'), 'hands_free');
  assert.equal(getLiveInputModeOption('push_to_talk').shortLabel, 'Push-to-Talk');
  assert.equal(getLiveInputModeOption('hands_free').shortLabel, 'Hands-Free');
});

test('hold-to-talk opens mic on press, enters holding after threshold, and sends on release', () => {
  const s0 = createInitialPttState();
  assert.equal(s0.phase, 'idle');
  assert.equal(isPttMicOpen(s0.phase), false);

  const t1 = onPttPointerDown(s0, 1, 1000);
  assert.equal(t1.state.phase, 'pressing');
  assert.equal(t1.effect, 'start_turn');
  assert.equal(t1.startHoldTimer, true);
  assert.equal(isPttMicOpen(t1.state.phase), true);

  const t2 = onPttHoldTimerElapsed(t1.state);
  assert.equal(t2.state.phase, 'holding');
  assert.equal(t2.effect, 'none');
  assert.equal(isPttMicOpen(t2.state.phase), true);

  const t3 = onPttPointerUp(t2.state, 1, 1500);
  assert.equal(t3.state.phase, 'idle');
  assert.equal(t3.effect, 'end_turn');
  assert.equal(t3.clearHoldTimer, true);
  assert.equal(isPttMicOpen(t3.state.phase), false);
});

test('pointerup after threshold while timer has not yet fired still counts as hold-and-send', () => {
  const t1 = onPttPointerDown(createInitialPttState(), 4, 2000);
  const t2 = onPttPointerUp(t1.state, 4, 2000 + PTT_HOLD_THRESHOLD_MS + 40);
  assert.equal(t2.state.phase, 'idle');
  assert.equal(t2.effect, 'end_turn');
  assert.equal(t2.clearHoldTimer, true);
});

test('quick tap latches mic locked hands-free until tapped again to send', () => {
  const t1 = onPttPointerDown(createInitialPttState(), 2, 1000);
  assert.equal(t1.effect, 'start_turn');

  // Quick release before 280 ms -> tap-locked (mic stays open, no end_turn yet).
  const t2 = onPttPointerUp(t1.state, 2, 1110);
  assert.equal(t2.state.phase, 'locked');
  assert.equal(t2.effect, 'none');
  assert.equal(t2.clearHoldTimer, true);
  assert.equal(isPttMicOpen(t2.state.phase), true);

  // Tapping again while locked immediately sends and returns to idle.
  const t3 = onPttPointerDown(t2.state, 3, 4000);
  assert.equal(t3.state.phase, 'idle');
  assert.equal(t3.effect, 'end_turn');
  assert.equal(isPttMicOpen(t3.state.phase), false);

  // Matching pointerup for the tap-to-send is a clean no-op.
  const t4 = onPttPointerUp(t3.state, 3, 4080);
  assert.equal(t4.state.phase, 'idle');
  assert.equal(t4.effect, 'none');
});

test('multi-touch secondary pointers are ignored while pressing or holding', () => {
  const t1 = onPttPointerDown(createInitialPttState(), 10, 500);
  const secondaryDown = onPttPointerDown(t1.state, 11, 520);
  assert.equal(secondaryDown.state.phase, 'pressing');
  assert.equal(secondaryDown.effect, 'none');

  const secondaryUp = onPttPointerUp(t1.state, 11, 560);
  assert.equal(secondaryUp.state.phase, 'pressing');
  assert.equal(secondaryUp.effect, 'none');

  const primaryUp = onPttPointerUp(t1.state, 10, 620);
  assert.equal(primaryUp.state.phase, 'locked');
});

test('cancel and pointercancel safely release active turns without leaving mic stuck open', () => {
  const pressed = onPttPointerDown(createInitialPttState(), 7, 100);
  const locked = onPttPointerUp(pressed.state, 7, 180);
  assert.equal(locked.state.phase, 'locked');

  // pointercancel does not kill an intentional tap-lock, while explicit cancel does.
  const ignoredCancel = onPttPointerCancel(locked.state, 7);
  assert.equal(ignoredCancel.state.phase, 'locked');
  assert.equal(ignoredCancel.effect, 'none');

  const cancelled = onPttCancel(locked.state);
  assert.equal(cancelled.state.phase, 'idle');
  assert.equal(cancelled.effect, 'cancel_turn');

  // OS interruption during an active hold cleanly ends the turn.
  const holding = onPttHoldTimerElapsed(onPttPointerDown(createInitialPttState(), 9, 500).state);
  const interrupted = onPttPointerCancel(holding.state, 9);
  assert.equal(interrupted.state.phase, 'idle');
  assert.equal(interrupted.effect, 'end_turn');
});

test('desktop keyboard hold-to-talk starts and ends cleanly without colliding with pointer holds', () => {
  const k1 = onPttKeyboardHoldStart(createInitialPttState(), 1000);
  assert.equal(k1.state.phase, 'holding');
  assert.equal(k1.state.activePointerId, null);
  assert.equal(k1.effect, 'start_turn');

  const k2 = onPttKeyboardHoldEnd(k1.state);
  assert.equal(k2.state.phase, 'idle');
  assert.equal(k2.effect, 'end_turn');

  // Keyboard release must not cut off an active pointer hold.
  const pointerHolding = onPttHoldTimerElapsed(onPttPointerDown(createInitialPttState(), 5, 1000).state);
  const ignoredKeyEnd = onPttKeyboardHoldEnd(pointerHolding.state);
  assert.equal(ignoredKeyEnd.state.phase, 'holding');
  assert.equal(ignoredKeyEnd.effect, 'none');
});

test('formatPttDuration formats elapsed seconds in mm:ss', () => {
  assert.equal(formatPttDuration(0), '0:00');
  assert.equal(formatPttDuration(7), '0:07');
  assert.equal(formatPttDuration(65), '1:05');
  assert.equal(formatPttDuration(-3), '0:00');
  assert.equal(formatPttDuration(Number.NaN), '0:00');
});
