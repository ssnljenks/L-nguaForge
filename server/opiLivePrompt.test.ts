import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessLiveOpiTurn,
  assessLiveRoleplayTurn,
  buildOpiLiveSystemInstruction,
  buildOpiOpeningTrigger,
  buildRepeatControlTrigger,
  buildRoleplayLiveSystemInstruction,
  buildRoleplayOpeningTrigger,
  resolveOpiLiveState,
  resolveRoleplayLiveState,
} from './opiLivePrompt.ts';
import {UserFacingError} from './errors.ts';
import {createRoleplayTokenSealer} from './roleplayToken.ts';
import type {GenerateStructured} from './gemini.ts';

test('resolveOpiLiveState builds general ILR OPI instructions with brief story and resume history', () => {
  const state = resolveOpiLiveState(
    {
      language: 'es',
      dialect: 'mexican',
      opi: {
        focusLevel: 'adaptive',
        includeRoleplay: true,
        topicSource: 'brief',
        briefStory: {
          title: 'Nuevas líneas de metro en la ciudad',
          summary: 'Autoridades locales inauguran una expansión del transporte público.',
          orientationLine: 'News item on urban transit.',
          topic: 'society',
        },
        phase: 'level_check',
        workingLevel: 2,
        probeLevel: 3,
        elapsedSeconds: 90,
        candidateTurnCount: 2,
        resumeHistory: [
          {role: 'examiner', text: '¿Cómo es un día típico para usted?'},
          {role: 'candidate', text: 'Trabajo en una oficina y regreso a casa en metro.'},
        ],
      },
    },
    10_000
  );

  assert.equal(state.language, 'es');
  assert.equal(state.workingLevel, 2);
  assert.equal(state.probeLevel, 3);
  assert.equal(state.resumeHistory.length, 2);

  const instruction = buildOpiLiveSystemInstruction(state);
  assert.match(instruction, /GENERAL ILR OPI/);
  assert.match(instruction, /STRICT LANGUAGE LOCK/);
  assert.match(instruction, /Nuevas líneas de metro/);
  assert.match(instruction, /CONTINUING AN INTERVIEW IN PROGRESS/);
  assert.match(instruction, /Do NOT repeat your opening greeting/);

  const opening = buildOpiOpeningTrigger(state);
  assert.match(opening, /warm-up question/i);
});

test('resolveOpiLiveState rejects classification markings in briefStory or resumeHistory', () => {
  assert.throws(
    () =>
      resolveOpiLiveState({
        language: 'es',
        dialect: 'mexican',
        opi: {
          resumeHistory: [{role: 'candidate', text: 'Esto es TOP SECRET//SCI'}],
        },
      }),
    (err: unknown) => err instanceof UserFacingError && err.status === 422
  );
});

test('resolveRoleplayLiveState unseals valid token, enforces expiry on invalid token, and supports replay with known twist', () => {
  const sealer = createRoleplayTokenSealer(['unit-test-roleplay-secret-key-32-bytes']);
  const token = sealer.seal({
    scenarioId: 'rp-1',
    level: 2,
    language: 'es',
    dialect: 'mexican',
    situationEnglish: 'Returning a broken lamp to a local shop.',
    learnerGoal: 'Get a replacement lamp today.',
    register: 'usted',
    characterRole: 'Shop clerk',
    hiddenGoal: 'Needs the original receipt first.',
    complication: 'Store policy prohibits cash refunds after 24 hours.',
  });

  const liveState = resolveRoleplayLiveState(
    {
      language: 'es',
      dialect: 'mexican',
      roleplay: {scenarioToken: token, elapsedSeconds: 0, candidateTurnCount: 0},
    },
    sealer,
    20_000
  );

  assert.equal(liveState.hiddenGoal, 'Needs the original receipt first.');
  assert.equal(liveState.complication, 'Store policy prohibits cash refunds after 24 hours.');
  assert.equal(liveState.register, 'usted');

  const instruction = buildRoleplayLiveSystemInstruction(liveState);
  assert.match(instruction, /Shop clerk/);
  assert.match(instruction, /Needs the original receipt first/);
  assert.match(instruction, /Never reveal, quote, or hint/);

  const opening = buildRoleplayOpeningTrigger(liveState);
  assert.match(opening, /Shop clerk/);
  assert.match(opening, /Do NOT introduce any complication yet/);

  assert.throws(
    () =>
      resolveRoleplayLiveState(
        {
          language: 'es',
          dialect: 'mexican',
          roleplay: {scenarioToken: 'expired-or-tampered-token'},
        },
        sealer
      ),
    (err: unknown) => err instanceof UserFacingError && err.status === 410 && err.code === 'scenario_expired'
  );

  const replayState = resolveRoleplayLiveState(
    {
      language: 'es',
      dialect: 'mexican',
      roleplay: {
        scenarioId: 'rp-replay-1',
        level: 2,
        situationEnglish: 'Returning a broken lamp.',
        learnerGoal: 'Get a replacement lamp.',
        register: 'usted',
        characterRole: 'Shop clerk',
        knownHiddenGoal: 'Needs the original receipt first.',
        knownComplication: 'Store policy prohibits refunds after 24 hours.',
      },
    },
    sealer
  );
  assert.equal(replayState.hiddenGoal, 'Needs the original receipt first.');
});

test('assessLiveOpiTurn skips rating during warmup and advances phase deterministically', async () => {
  let calls = 0;
  const fakeGenerate: GenerateStructured = async () => {
    calls += 1;
    return {
      examinerText: 'ok',
      phase: 'level_check',
      workingLevel: 2,
      probeLevel: 3,
      targetFunctionKey: 'l2_narration_timeframes',
      lastTurnAssessment: {
        functionKey: 'l2_concrete_descriptions',
        outcome: 'sustained',
        evidence: 'Clear concrete description of daily routine.',
      },
      nextReason: 'Continue level check',
    };
  };

  const state = resolveOpiLiveState(
    {
      language: 'es',
      dialect: 'mexican',
      opi: {phase: 'warmup', workingLevel: 2, probeLevel: 3, includeRoleplay: false},
    },
    1000
  );

  const warmupResult = await assessLiveOpiTurn({
    state,
    userText: 'Hola, trabajo en una oficina en el centro.',
    examinerText: 'Buenos días, ¿cómo es su día típico?',
    generate: fakeGenerate,
    nowMs: 130_000,
  });

  assert.equal(calls, 0, 'warmup turn does not call rating model');
  assert.equal(warmupResult.phase, 'level_check');
  assert.equal(warmupResult.contextChanged, true);

  const ratedResult = await assessLiveOpiTurn({
    state,
    userText: 'Ayer tuve que organizar una reunión con mis compañeros y después visité a mi familia.',
    examinerText: 'Cuénteme qué hizo ayer.',
    generate: fakeGenerate,
    nowMs: 180_000,
  });

  assert.equal(calls, 1);
  assert.equal(ratedResult.lastTurnAssessment.outcome, 'sustained');
  assert.equal(state.assessments.length, 1);
});

test('assessLiveRoleplayTurn triggers complication on pacing and never returns hiddenGoal or complication text', async () => {
  const sealer = createRoleplayTokenSealer(['unit-test-roleplay-secret-key-32-bytes']);
  const token = sealer.seal({
    scenarioId: 'rp-2',
    level: 2,
    language: 'es',
    dialect: 'mexican',
    situationEnglish: 'Returning a broken lamp.',
    learnerGoal: 'Get a replacement.',
    register: 'usted',
    characterRole: 'Shop clerk',
    hiddenGoal: 'SECRET_HIDDEN_GOAL_MARKER',
    complication: 'SECRET_COMPLICATION_MARKER',
  });

  const state = resolveRoleplayLiveState(
    {language: 'es', dialect: 'mexican', roleplay: {scenarioToken: token, candidateTurnCount: 1}},
    sealer,
    1000
  );

  const fakeGenerate: GenerateStructured = async () => ({
    characterText: 'Lo siento, sin recibo no puedo hacer devolución.',
    complicationIntroduced: true,
    resolved: false,
    assessment: {
      functionKey: 'l2_resolve_complication',
      outcome: 'partial',
      evidence: 'Caller explained the issue politely.',
    },
  });

  const result = await assessLiveRoleplayTurn({
    state,
    userText: 'Compré esta lámpara ayer pero no enciende.',
    characterText: 'Buenos días, ¿en qué le puedo ayudar?',
    generate: fakeGenerate,
    nowMs: 90_000,
  });

  assert.equal(result.complicationIntroduced, true);
  assert.equal(result.resolved, false);
  assert.equal(result.contextChanged, true);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes('SECRET_HIDDEN_GOAL_MARKER'));
  assert.ok(!serialized.includes('SECRET_COMPLICATION_MARKER'));

  const repeatPrompt = buildRepeatControlTrigger('Spanish', 'usted');
  assert.match(repeatPrompt, /INTERNAL_REPEAT/);
  assert.match(repeatPrompt, /usted/);
});
