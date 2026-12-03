import test from 'node:test';
import assert from 'node:assert/strict';
import {type GoogleGenAI, Type} from '@google/genai';
import {ClientAbortedError, UserFacingError} from './errors.ts';
import {
  backoffDelayMs,
  BUDGETS,
  createGeminiGenerator,
  parseModelJson,
  resolveThinkingLevelForModel,
  type RetryDeps,
  ThinkingLevel,
  TIMEOUT_MESSAGE,
  withRetry,
} from './gemini.ts';
import {analyzeLiveTalkTurn, resolveTalkSessionContext} from './talkPrompt.ts';

function apiError(status: number) {
  return Object.assign(new Error(`HTTP ${status}`), {status});
}

/** Deterministic deps: sleeping advances a fake clock instantly. */
function fakeDeps(): RetryDeps & {sleeps: number[]} {
  let now = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => now,
    random: () => 0,
    sleep: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  };
}

const BUDGET = {attemptTimeoutMs: 1_000, totalBudgetMs: 10_000, maxAttempts: 3};

test('backoffDelayMs grows exponentially with bounded jitter', () => {
  assert.equal(
    backoffDelayMs(0, () => 0),
    600
  );
  assert.equal(
    backoffDelayMs(1, () => 0),
    1200
  );
  assert.equal(
    backoffDelayMs(2, () => 0),
    2400
  );
  assert.equal(
    backoffDelayMs(0, () => 1),
    900
  );
});

test('withRetry retries transient errors with backoff, then succeeds', async () => {
  const deps = fakeDeps();
  let calls = 0;
  const result = await withRetry(
    async () => {
      calls++;
      if (calls < 3) throw apiError(calls === 1 ? 503 : 429);
      return 'ok';
    },
    BUDGET,
    undefined,
    deps
  );
  assert.equal(result, 'ok');
  assert.equal(calls, 3);
  assert.deepEqual(deps.sleeps, [600, 1200]);
});

test('withRetry does not retry non-transient errors', async () => {
  const deps = fakeDeps();
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        throw apiError(403);
      },
      BUDGET,
      undefined,
      deps
    ),
    /HTTP 403/
  );
  assert.equal(calls, 1);
});

test('withRetry stops at maxAttempts and rethrows the last error', async () => {
  const deps = fakeDeps();
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        throw apiError(503);
      },
      BUDGET,
      undefined,
      deps
    ),
    /HTTP 503/
  );
  assert.equal(calls, 3);
});

test('withRetry gives up early when the next backoff would exceed the total budget', async () => {
  const deps = fakeDeps();
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        throw apiError(503);
      },
      {attemptTimeoutMs: 1_000, totalBudgetMs: 3_000, maxAttempts: 5},
      undefined,
      deps
    )
  );
  // t=0: 600 ms backoff + 2 s minimum attempt fits in 3 s; t=600: 1200 ms + 2 s does not.
  assert.equal(calls, 2);
});

test('withRetry aborts a hung attempt at the per-attempt timeout and reports a timeout', async () => {
  const hang = (signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), {once: true});
    });
  // AbortSignal.timeout timers are unref'd; keep the event loop alive like the HTTP server does.
  const keepAlive = setInterval(() => {}, 1_000);
  const started = Date.now();
  await assert.rejects(
    withRetry(hang, {attemptTimeoutMs: 50, totalBudgetMs: 60, maxAttempts: 3}),
    (err: unknown) => err instanceof UserFacingError && err.status === 504 && err.message === TIMEOUT_MESSAGE
  );
  assert.ok(Date.now() - started < 1_000);
  clearInterval(keepAlive);
});

test('withRetry stops immediately when the caller aborts', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    withRetry(
      async () => {
        calls++;
        controller.abort();
        throw apiError(503);
      },
      BUDGET,
      controller.signal,
      fakeDeps()
    ),
    (err: unknown) => err instanceof ClientAbortedError
  );
  assert.equal(calls, 1);
});

test('parseModelJson strips code fences and rejects empty, invalid or non-object output', () => {
  assert.deepEqual(parseModelJson('```json\n{"a":1}\n```', 'empty'), {a: 1});
  assert.throws(() => parseModelJson('   ', 'Nothing came back.'), /Nothing came back/);
  assert.throws(() => parseModelJson('{not json', 'empty'), /unreadable/);
  assert.throws(() => parseModelJson('[1,2]', 'empty'), /unexpected/);
});

test('resolveThinkingLevelForModel promotes MINIMAL to LOW on Gemini 4 models only', () => {
  for (const model of ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-argon', 'gemini-4-carbon']) {
    assert.equal(resolveThinkingLevelForModel(model, ThinkingLevel.MINIMAL), ThinkingLevel.LOW);
    assert.equal(resolveThinkingLevelForModel(model, ThinkingLevel.LOW), ThinkingLevel.LOW);
    assert.equal(resolveThinkingLevelForModel(model, ThinkingLevel.MEDIUM), ThinkingLevel.MEDIUM);
    assert.equal(resolveThinkingLevelForModel(model, ThinkingLevel.HIGH), ThinkingLevel.HIGH);
  }
  assert.equal(resolveThinkingLevelForModel('gemini-3.1-flash-lite', ThinkingLevel.MINIMAL), ThinkingLevel.MINIMAL);
  assert.equal(resolveThinkingLevelForModel('gemini-3.8-flash', ThinkingLevel.LOW), ThinkingLevel.LOW);
});

test('createGeminiGenerator normalizes MINIMAL to LOW before calling Gemini 4 models', async () => {
  const seenThinkingLevels: ThinkingLevel[] = [];
  const fakeClient = {
    models: {
      generateContent: async (params: {config?: {thinkingConfig?: {thinkingLevel?: ThinkingLevel}}}) => {
        if (params.config?.thinkingConfig?.thinkingLevel) {
          seenThinkingLevels.push(params.config.thinkingConfig.thinkingLevel);
        }
        return {text: '{"ok":true}'};
      },
    },
  } as unknown as GoogleGenAI;

  const generate = createGeminiGenerator(() => fakeClient);
  const res = await generate({
    model: 'gemini-4-hydrogen',
    contents: 'test',
    thinkingLevel: ThinkingLevel.MINIMAL,
    responseSchema: {type: Type.OBJECT, properties: {ok: {type: Type.BOOLEAN}}},
    emptyMessage: 'empty',
    budget: BUDGETS.fast,
  });
  assert.deepEqual(res, {ok: true});
  assert.deepEqual(seenThinkingLevels, [ThinkingLevel.LOW]);
});

test('analyzeLiveTalkTurn requests ThinkingLevel.LOW instead of unsupported MINIMAL for gemini-4-hydrogen', async () => {
  const ctx = resolveTalkSessionContext({
    language: 'es',
    dialect: 'rioplatense',
    tutorId: 'es-ba-mateo',
    correctionMode: 'recast',
  });
  let capturedModel = '';
  let capturedThinkingLevel: ThinkingLevel | undefined;

  const note = await analyzeLiveTalkTurn({
    ctx,
    userText: 'Tengo mucho trabajo hoy.',
    tutorText: '¡Qué laburo, che!',
    generate: async (req) => {
      capturedModel = req.model;
      capturedThinkingLevel = req.thinkingLevel;
      return {
        recastNote: 'Mateo recast you: locals in Buenos Aires say laburo for trabajo.',
        pickedUp: [{term: 'laburo', meaning: 'work / job', regionTag: 'Rioplatense', kind: 'word'}],
      };
    },
  });

  assert.equal(capturedModel, 'gemini-4-hydrogen');
  assert.equal(capturedThinkingLevel, ThinkingLevel.LOW);
  assert.match(note.recastNote ?? '', /laburo/);
  assert.equal(note.pickedUp.length, 1);
});
