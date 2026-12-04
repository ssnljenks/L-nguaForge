import test from 'node:test';
import assert from 'node:assert/strict';
import {mergePttDraft, resolveOpiCallStatusLine, shouldAutoListenInOpi} from './opiPushToTalk';

test('mergePttDraft builds cleanly from an empty base draft', () => {
  assert.equal(mergePttDraft('', 'Trabajo en una oficina', ''), 'Trabajo en una oficina');
  assert.equal(mergePttDraft('   ', '', 'en el centro'), 'en el centro');
  assert.equal(mergePttDraft('', 'Trabajo', 'en casa'), 'Trabajo en casa');
});

test('mergePttDraft appends a second Push-to-Talk burst without overwriting prior text', () => {
  assert.equal(
    mergePttDraft('Trabajo en una oficina.', 'También estudio español.', ''),
    'Trabajo en una oficina. También estudio español.'
  );
  assert.equal(
    mergePttDraft('  Primero voy al trabajo.  ', 'Después', '  almuerzo con colegas.  '),
    'Primero voy al trabajo. Después almuerzo con colegas.'
  );
});

test('mergePttDraft preserves base draft when spoken burst is empty', () => {
  assert.equal(mergePttDraft('Mi respuesta anterior.', '', ''), 'Mi respuesta anterior.');
  assert.equal(mergePttDraft('  Mi respuesta anterior.  ', '   ', ' '), 'Mi respuesta anterior.');
  assert.equal(mergePttDraft('', '  ', ''), '');
});

test('shouldAutoListenInOpi stays false in push_to_talk mode regardless of call state', () => {
  assert.equal(
    shouldAutoListenInOpi({
      inputMode: 'push_to_talk',
      callActive: true,
      isMuted: false,
      sttSupported: true,
    }),
    false
  );
});

test('shouldAutoListenInOpi enables auto-listen in hands_free only when active, unmuted, and supported', () => {
  assert.equal(
    shouldAutoListenInOpi({
      inputMode: 'hands_free',
      callActive: true,
      isMuted: false,
      sttSupported: true,
    }),
    true
  );
  assert.equal(
    shouldAutoListenInOpi({
      inputMode: 'hands_free',
      callActive: true,
      isMuted: true,
      sttSupported: true,
    }),
    false
  );
  assert.equal(
    shouldAutoListenInOpi({
      inputMode: 'hands_free',
      callActive: false,
      isMuted: false,
      sttSupported: true,
    }),
    false
  );
  assert.equal(
    shouldAutoListenInOpi({
      inputMode: 'hands_free',
      callActive: true,
      isMuted: false,
      sttSupported: false,
    }),
    false
  );
});

test('resolveOpiCallStatusLine reflects Push-to-Talk phases and priorities', () => {
  const base = {
    isThinking: false,
    isExaminerSpeaking: false,
    isMuted: false,
    isListening: false,
    isPttMode: true,
    pttPhase: 'idle' as const,
    mode: 'exam' as const,
    phase: 'level_check' as const,
    messageCount: 1,
    speakerLabel: 'Examiner',
  };

  assert.equal(resolveOpiCallStatusLine({...base, isConnecting: true}), 'Connecting live voice…');
  assert.equal(resolveOpiCallStatusLine(base), 'Mic off · Hold or tap to talk');
  assert.equal(resolveOpiCallStatusLine({...base, pttPhase: 'pressing'}), 'Listening · Release to send');
  assert.equal(resolveOpiCallStatusLine({...base, pttPhase: 'holding'}), 'Listening · Release to send');
  assert.equal(resolveOpiCallStatusLine({...base, pttPhase: 'locked'}), 'Mic locked · Tap to send');
  assert.equal(
    resolveOpiCallStatusLine({...base, mode: 'practice', phase: 'wind_down', messageCount: 3}),
    'Mic off · Hold or tap to wrap up'
  );
  assert.equal(resolveOpiCallStatusLine({...base, isExaminerSpeaking: true}), 'Examiner speaking…');
  assert.equal(resolveOpiCallStatusLine({...base, isTranscribing: true}), 'Transcribing your answer…');
  assert.equal(
    resolveOpiCallStatusLine({...base, isThinking: true, speakerLabel: 'Partner'}),
    'Partner thinking…'
  );
});

test('resolveOpiCallStatusLine preserves Hands-Free status lines', () => {
  const base = {
    isThinking: false,
    isExaminerSpeaking: false,
    isMuted: false,
    isListening: false,
    isPttMode: false,
    pttPhase: 'idle' as const,
    mode: 'exam' as const,
    phase: 'level_check' as const,
    messageCount: 1,
    speakerLabel: 'Examiner',
  };

  assert.equal(resolveOpiCallStatusLine({...base, isMuted: true}), 'Microphone muted');
  assert.equal(resolveOpiCallStatusLine({...base, isListening: true}), 'Listening to you…');
  assert.equal(resolveOpiCallStatusLine(base), 'Your turn to answer');
  assert.equal(
    resolveOpiCallStatusLine({...base, mode: 'practice', phase: 'wind_down', isListening: true}),
    'Listening to you… · Wrapping up'
  );
  assert.equal(
    resolveOpiCallStatusLine({...base, mode: 'practice', phase: 'wind_down', isListening: false}),
    'Wrapping up the call…'
  );
});
