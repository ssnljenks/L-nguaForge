import assert from 'node:assert/strict';
import test from 'node:test';
import {getInterpStepNumber, getPrepStepNumber, resolveInterpStepState, resolvePrepStepState} from './labFlow.ts';

test('resolvePrepStepState transitions cleanly across ready -> recording -> transcribing -> ready_to_check -> reviewed', () => {
  assert.equal(
    resolvePrepStepState({isRecording: false, isTranscribing: false, hasTranscript: false, hasEvaluation: false}),
    'ready'
  );
  assert.equal(getPrepStepNumber('ready'), 1);

  assert.equal(
    resolvePrepStepState({
      isThinking: true,
      isRecording: false,
      isTranscribing: false,
      hasTranscript: false,
      hasEvaluation: false,
    }),
    'thinking'
  );
  assert.equal(getPrepStepNumber('thinking'), 1);

  assert.equal(
    resolvePrepStepState({isRecording: true, isTranscribing: false, hasTranscript: false, hasEvaluation: false}),
    'recording'
  );
  assert.equal(getPrepStepNumber('recording'), 2);

  assert.equal(
    resolvePrepStepState({isRecording: false, isTranscribing: true, hasTranscript: false, hasEvaluation: false}),
    'transcribing'
  );
  assert.equal(getPrepStepNumber('transcribing'), 2);

  assert.equal(
    resolvePrepStepState({isRecording: false, isTranscribing: false, hasTranscript: true, hasEvaluation: false}),
    'ready_to_check'
  );
  assert.equal(getPrepStepNumber('ready_to_check'), 3);

  assert.equal(
    resolvePrepStepState({isRecording: false, isTranscribing: false, hasTranscript: true, hasEvaluation: true}),
    'reviewed'
  );
  assert.equal(getPrepStepNumber('reviewed'), 3);
});

test('resolveInterpStepState advances naturally from Listen -> Speak -> Check -> Reviewed', () => {
  assert.equal(
    resolveInterpStepState({
      isPlayingAudio: false,
      hasListened: false,
      isRecording: false,
      isTranscribing: false,
      hasRendition: false,
      hasEvaluation: false,
    }),
    'ready_to_listen'
  );
  assert.equal(getInterpStepNumber('ready_to_listen'), 1);

  assert.equal(
    resolveInterpStepState({
      isPlayingAudio: true,
      hasListened: false,
      isRecording: false,
      isTranscribing: false,
      hasRendition: false,
      hasEvaluation: false,
    }),
    'listening'
  );
  assert.equal(getInterpStepNumber('listening'), 1);

  assert.equal(
    resolveInterpStepState({
      isPlayingAudio: false,
      hasListened: true,
      isRecording: false,
      isTranscribing: false,
      hasRendition: false,
      hasEvaluation: false,
    }),
    'ready_to_speak'
  );
  assert.equal(getInterpStepNumber('ready_to_speak'), 2);

  assert.equal(
    resolveInterpStepState({
      isPlayingAudio: false,
      hasListened: true,
      isRecording: true,
      isTranscribing: false,
      hasRendition: false,
      hasEvaluation: false,
    }),
    'recording'
  );
  assert.equal(getInterpStepNumber('recording'), 2);

  assert.equal(
    resolveInterpStepState({
      isPlayingAudio: false,
      hasListened: false,
      isRecording: false,
      isTranscribing: false,
      hasRendition: true,
      hasEvaluation: false,
    }),
    'ready_to_check'
  );
  assert.equal(getInterpStepNumber('ready_to_check'), 3);

  assert.equal(
    resolveInterpStepState({
      isPlayingAudio: false,
      hasListened: true,
      isRecording: false,
      isTranscribing: false,
      hasRendition: true,
      hasEvaluation: true,
    }),
    'reviewed'
  );
  assert.equal(getInterpStepNumber('reviewed'), 3);
});

test('resolveInterpStepState returns ready_for_next_chunk while advancing through warm-up chunks', () => {
  assert.equal(
    resolveInterpStepState({
      isPlayingAudio: false,
      hasListened: true,
      isRecording: false,
      isTranscribing: false,
      hasRendition: true,
      hasEvaluation: false,
      hasNextChunk: true,
    }),
    'ready_for_next_chunk'
  );
  assert.equal(getInterpStepNumber('ready_for_next_chunk'), 2);
});
