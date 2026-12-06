import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import type {AddressInfo} from 'net';
import {ActivityHandling, type GoogleGenAI, StartSensitivity} from '@google/genai';
import {WebSocket} from 'ws';
import {loadConfig, type ServerConfig} from './config.ts';
import type {GenerateStructured} from './gemini.ts';
import {attachLiveBridge, type LiveBridgeDeps, TALK_NOTE_LIMITS, TalkNoteBudget} from './live.ts';
import {createRoleplayTokenSealer, type RoleplayTokenSealer} from './roleplayToken.ts';

interface FakeLiveConnectConfig {
  systemInstruction?: string;
  speechConfig?: {voiceConfig?: {prebuiltVoiceConfig?: {voiceName?: string}}};
  realtimeInputConfig?: {
    automaticActivityDetection?: {
      disabled?: boolean;
      startOfSpeechSensitivity?: string;
      endOfSpeechSensitivity?: string;
      prefixPaddingMs?: number;
      silenceDurationMs?: number;
    };
    activityHandling?: string;
  };
}

interface FakeLive {
  connectCalls: Array<{config: FakeLiveConnectConfig}>;
  sentAudio: string[];
  sentActivityStarts: number;
  sentActivityEnds: number;
  sentText: string[];
  contextUpdates: string[];
  emit: (message: unknown) => void;
}

const servers: http.Server[] = [];
after(() => servers.forEach((s) => s.close()));

async function startBridge(
  overrides: Partial<ServerConfig> = {},
  analyzeTalkTurn?: LiveBridgeDeps['analyzeTalkTurn'],
  extraDeps?: {generate?: GenerateStructured; roleplayTokens?: RoleplayTokenSealer}
) {
  const fake: FakeLive = {
    connectCalls: [],
    sentAudio: [],
    sentActivityStarts: 0,
    sentActivityEnds: 0,
    sentText: [],
    contextUpdates: [],
    emit: () => {},
  };
  const client = {
    live: {
      connect: async (params: {config: FakeLiveConnectConfig; callbacks: {onmessage: (m: unknown) => void}}) => {
        fake.connectCalls.push(params);
        fake.emit = params.callbacks.onmessage;
        return {
          sendRealtimeInput: (input: {
            audio?: {data: string};
            activityStart?: Record<string, never>;
            activityEnd?: Record<string, never>;
          }) => {
            if (input.audio?.data) fake.sentAudio.push(input.audio.data);
            if (input.activityStart !== undefined) fake.sentActivityStarts += 1;
            if (input.activityEnd !== undefined) fake.sentActivityEnds += 1;
          },
          sendClientContent: (c: {turns: {parts: {text: string}[]}[]}) => fake.sentText.push(c.turns[0].parts[0].text),
          sendContextUpdate: (u: {systemInstruction: string}) => fake.contextUpdates.push(u.systemInstruction),
          close: () => {},
        };
      },
    },
  } as unknown as GoogleGenAI;
  const server = http.createServer();
  servers.push(server);
  const config = {...loadConfig({TRUST_PROXY: '0'}), ...overrides};
  attachLiveBridge(server, config, {
    getClient: () => client,
    analyzeTalkTurn,
    generate: extraDeps?.generate,
    roleplayTokens: extraDeps?.roleplayTokens,
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address() as AddressInfo;
  return {fake, url: `ws://127.0.0.1:${port}/ws/live`, origin: `http://127.0.0.1:${port}`};
}

interface Received {
  json: Record<string, unknown>[];
  binary: Buffer[];
}

function connect(url: string, origin?: string): Promise<{ws: WebSocket; received: Received}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, origin ? {headers: {Origin: origin}} : {});
    const received: Received = {json: [], binary: []};
    ws.on('message', (data, isBinary) => {
      if (isBinary) received.binary.push(data as Buffer);
      else received.json.push(JSON.parse(String(data)));
    });
    ws.once('open', () => resolve({ws, received}));
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.once('error', reject);
  });
}

async function waitFor(check: () => boolean, label: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out waiting for ${label}`);
}

test('rejects upgrades from other origins', async () => {
  const {url} = await startBridge();
  await assert.rejects(connect(url), /HTTP 403/);
  await assert.rejects(connect(url, 'https://evil.example'), /HTTP 403/);
});

test('binary mic frames are forwarded and binary audio is returned when requested', async () => {
  const {fake, url, origin} = await startBridge();
  const {ws, received} = await connect(url, origin);
  ws.send(JSON.stringify({type: 'start', language: 'es', dialect: 'rioplatense', binaryAudio: true}));
  await waitFor(() => received.json.some((m) => m.type === 'ready'), 'ready');
  assert.match(fake.connectCalls[0].config.systemInstruction ?? '', /Rioplatense/);

  const pcm = Buffer.from(new Int16Array([1, -2, 300]).buffer);
  ws.send(pcm, {binary: true});
  ws.send(Buffer.from([1, 2, 3]), {binary: true}); // odd length: not valid PCM16, dropped
  await waitFor(() => fake.sentAudio.length === 1, 'forwarded audio');
  assert.equal(fake.sentAudio[0], pcm.toString('base64'));

  const modelPcm = Buffer.from([10, 0, 20, 0]);
  fake.emit({serverContent: {modelTurn: {parts: [{inlineData: {data: modelPcm.toString('base64')}}]}}});
  await waitFor(() => received.binary.length === 1, 'binary audio');
  assert.deepEqual(received.binary[0], modelPcm);
  ws.close();
});

test('legacy clients still get JSON/base64 audio', async () => {
  const {fake, url, origin} = await startBridge();
  const {ws, received} = await connect(url, origin);
  ws.send(JSON.stringify({type: 'start', language: 'pt'}));
  await waitFor(() => received.json.some((m) => m.type === 'ready'), 'ready');
  ws.send(JSON.stringify({type: 'audio', data: 'AAAA'}));
  await waitFor(() => fake.sentAudio.length === 1, 'legacy audio');
  fake.emit({serverContent: {modelTurn: {parts: [{inlineData: {data: 'BBBB'}}]}}});
  await waitFor(() => received.json.some((m) => m.type === 'audio'), 'json audio');
  assert.equal(received.binary.length, 0);
  ws.close();
});

test('enforces the per-IP concurrent session cap', async () => {
  const {url, origin} = await startBridge({maxLiveSessionsPerIp: 1});
  const first = await connect(url, origin);
  const second = await connect(url, origin);
  const closeCode = await new Promise<number>((resolve) => second.ws.once('close', resolve));
  assert.equal(closeCode, 1013);
  assert.match(String(second.received.json[0]?.error), /maximum number of live voice sessions/);
  first.ws.close();
});

test('Talk live session builds tutor system prompt and emits talk_note on turnComplete', async () => {
  const {fake, url, origin} = await startBridge({maxLiveSessionsPerIp: 4}, async (_ctx, userText, tutorText) => ({
    recastNote:
      userText.includes('trabajo') && tutorText.includes('laburo')
        ? 'He recast you: porteños say laburo for trabajo.'
        : undefined,
    pickedUp: [{term: 'laburo', meaning: 'work / job', regionTag: 'Rioplatense', kind: 'word'}],
  }));
  const {ws, received} = await connect(url, origin);
  ws.send(
    JSON.stringify({
      type: 'start',
      language: 'es',
      dialect: 'rioplatense',
      tutorId: 'es-ba-mateo',
      sceneId: 'asado',
      workTalk: false,
      domain: 'maritime_surveillance',
      slangLevel: 3,
      correctionMode: 'recast',
      binaryAudio: true,
    })
  );
  await waitFor(() => received.json.some((m) => m.type === 'ready'), 'ready');
  const prompt = fake.connectCalls[0].config.systemInstruction ?? '';
  assert.match(prompt, /Mateo/);
  assert.match(prompt, /Buenos Aires/);
  assert.ok(!prompt.includes('Maritime Surveillance'));

  fake.emit({serverContent: {inputTranscription: {text: 'Tengo mucho trabajo hoy.'}}});
  fake.emit({serverContent: {outputTranscription: {text: '¡Qué laburo, che!'}}});
  fake.emit({serverContent: {turnComplete: true}});

  await waitFor(() => received.json.some((m) => m.type === 'talk_note'), 'talk_note');
  const note = received.json.find((m) => m.type === 'talk_note');
  assert.match(String(note?.recastNote), /laburo/);
  assert.equal((note?.pickedUp as unknown[])?.length, 1);
  ws.close();
});

test('typed live text with classification markings is rejected without ending the call (REVIEW H-4)', async () => {
  const {fake, url, origin} = await startBridge();
  const {ws, received} = await connect(url, origin);
  ws.send(JSON.stringify({type: 'start', language: 'es'}));
  await waitFor(() => received.json.some((m) => m.type === 'ready'), 'ready');

  ws.send(JSON.stringify({type: 'text', text: 'Resumen SECRET//NOFORN del informe'}));
  await waitFor(() => received.json.some((m) => m.type === 'text_rejected'), 'text_rejected');
  assert.equal(fake.sentText.length, 0, 'marked text never reaches Gemini');
  assert.ok(!received.json.some((m) => m.type === 'error' || m.type === 'closed'), 'session stays open');

  ws.send(JSON.stringify({type: 'text', text: 'Hola, ¿qué tal?'}));
  await waitFor(() => fake.sentText.length === 1, 'clean text forwarded');
  assert.equal(fake.sentText[0], 'Hola, ¿qué tal?');
  ws.close();
});

test('TalkNoteBudget allows a burst, refills slowly and has a hard cap (REVIEW M-8)', () => {
  let now = 0;
  const budget = new TalkNoteBudget({burst: 2, refillMs: 1000, maxPerSession: 3}, () => now);
  assert.equal(budget.tryTake(), true);
  assert.equal(budget.tryTake(), true);
  assert.equal(budget.tryTake(), false, 'burst spent');
  now = 999;
  assert.equal(budget.tryTake(), false, 'not refilled yet');
  now = 1000;
  assert.equal(budget.tryTake(), true, 'one refilled');
  now = 100_000;
  assert.equal(budget.tryTake(), false, 'hard cap per session');
});

async function startTalk(analyzeTalkTurn: LiveBridgeDeps['analyzeTalkTurn']) {
  const bridge = await startBridge({maxLiveSessionsPerIp: 8}, analyzeTalkTurn);
  const {ws, received} = await connect(bridge.url, bridge.origin);
  ws.send(JSON.stringify({type: 'start', language: 'es', dialect: 'rioplatense', tutorId: 'es-ba-mateo'}));
  await waitFor(() => received.json.some((m) => m.type === 'ready'), 'ready');
  const turn = (user: string, tutor = '¡Qué bueno, che! Contame más.') => {
    bridge.fake.emit({serverContent: {inputTranscription: {text: user}}});
    bridge.fake.emit({serverContent: {outputTranscription: {text: tutor}}});
    bridge.fake.emit({serverContent: {turnComplete: true}});
  };
  return {ws, received, turn};
}

test('very short learner turns get no Talk note model call (REVIEW M-8)', async () => {
  let calls = 0;
  const {ws, turn} = await startTalk(async () => {
    calls++;
    return {pickedUp: []};
  });
  for (const short of ['Sí.', 'Ok', 'No sé', '  ', '¡Claro!']) turn(short);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls, 0);
  turn('Ayer fui al mercado con mi hermana.');
  await waitFor(() => calls === 1, 'note for a real turn');
  ws.close();
});

test('Talk notes are capped per connection, with one in flight at a time (REVIEW M-8)', async () => {
  let calls = 0;
  let release: () => void = () => {};
  const {ws, turn} = await startTalk(async () => {
    calls++;
    await new Promise<void>((r) => (release = r));
    return {pickedUp: []};
  });
  turn('Primera frase bastante larga.');
  turn('Segunda frase bastante larga.');
  await waitFor(() => calls === 1, 'first note');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 1, 'second turn skipped while a note is in flight');

  // Rapid turns: only the burst is spent, however many turns arrive.
  for (let i = 0; i < 20; i++) {
    release();
    await new Promise((r) => setTimeout(r, 2));
    turn(`Otra frase número ${i} con varias palabras.`);
    await new Promise((r) => setTimeout(r, 2));
  }
  release();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, TALK_NOTE_LIMITS.burst);
  ws.close();
});

test('Talk live session enforces tutor gender-matched voice, strict language lock, and unified Hands-Free VAD config', async () => {
  const {fake, url, origin} = await startBridge({maxLiveSessionsPerIp: 6});

  // Mateo (male) must get male voice Fenrir even if client sends female voice Zephyr.
  // Legacy micSensitivity fields are accepted for backwards compatibility and map to the unified Hands-Free VAD.
  const mateoConn = await connect(url, origin);
  mateoConn.ws.send(
    JSON.stringify({
      type: 'start',
      language: 'es',
      dialect: 'rioplatense',
      tutorId: 'es-ba-mateo',
      voiceName: 'Zephyr',
      micSensitivity: 'noisy',
    })
  );
  await waitFor(() => mateoConn.received.json.some((m) => m.type === 'ready'), 'mateo ready');
  const mateoCfg = fake.connectCalls[0].config;
  assert.equal(mateoCfg.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName, 'Fenrir');
  assert.equal(mateoConn.received.json[0]?.voiceName, 'Fenrir');
  assert.equal(
    mateoCfg.realtimeInputConfig?.automaticActivityDetection?.startOfSpeechSensitivity,
    StartSensitivity.START_SENSITIVITY_LOW
  );
  assert.equal(mateoCfg.realtimeInputConfig?.activityHandling, ActivityHandling.START_OF_ACTIVITY_INTERRUPTS);
  assert.match(mateoCfg.systemInstruction ?? '', /STRICT LANGUAGE LOCK/);
  assert.match(mateoCfg.systemInstruction ?? '', /NEVER switch to French/);
  assert.match(mateoCfg.systemInstruction ?? '', /BACKGROUND NOISE RULE/);
  assert.match(mateoCfg.systemInstruction ?? '', /male local tutor/);

  // Explicit Tap-to-Interrupt suppresses trailing audio/transcript from an in-flight model turn until turnComplete.
  fake.emit({
    serverContent: {
      modelTurn: {parts: [{inlineData: {data: Buffer.from([1, 2, 3, 4]).toString('base64')}}]},
      outputTranscription: {text: 'Primera parte '},
    },
  });
  await waitFor(() => mateoConn.received.json.some((m) => m.type === 'output_transcript'), 'first transcript');

  mateoConn.ws.send(JSON.stringify({type: 'interrupt'}));
  await new Promise((r) => setTimeout(r, 15));

  const audioCountBefore = mateoConn.received.json.filter((m) => m.type === 'audio').length;
  const transcriptCountBefore = mateoConn.received.json.filter((m) => m.type === 'output_transcript').length;
  fake.emit({
    serverContent: {
      modelTurn: {parts: [{inlineData: {data: Buffer.from([5, 6, 7, 8]).toString('base64')}}]},
      outputTranscription: {text: 'texto tardío que debe ignorarse'},
    },
  });
  fake.emit({serverContent: {turnComplete: true}});
  await waitFor(() => mateoConn.received.json.some((m) => m.type === 'turn_complete'), 'aborted turn_complete');
  assert.equal(mateoConn.received.json.filter((m) => m.type === 'audio').length, audioCountBefore);
  assert.equal(mateoConn.received.json.filter((m) => m.type === 'output_transcript').length, transcriptCountBefore);

  // Subsequent turn after turnComplete flows through normally.
  fake.emit({
    serverContent: {
      outputTranscription: {text: 'Respuesta nueva'},
    },
  });
  await waitFor(
    () => mateoConn.received.json.some((m) => m.type === 'output_transcript' && m.text === 'Respuesta nueva'),
    'next turn transcript'
  );
  mateoConn.ws.close();

  // Valeria (female) must get female voice Kore even if client sends male voice Fenrir.
  const valeriaConn = await connect(url, origin);
  valeriaConn.ws.send(
    JSON.stringify({
      type: 'start',
      language: 'es',
      dialect: 'colombian_andean',
      tutorId: 'es-med-valeria',
      voiceName: 'Fenrir',
    })
  );
  await waitFor(() => valeriaConn.received.json.some((m) => m.type === 'ready'), 'valeria ready');
  const valeriaCfg = fake.connectCalls[1].config;
  assert.equal(valeriaCfg.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName, 'Kore');
  assert.equal(valeriaCfg.realtimeInputConfig?.activityHandling, ActivityHandling.START_OF_ACTIVITY_INTERRUPTS);
  assert.match(valeriaCfg.systemInstruction ?? '', /female local tutor/);
  valeriaConn.ws.close();

  // Tiago (male, Portuguese) must get male voice Charon even if client sends female voice Zephyr.
  const tiagoConn = await connect(url, origin);
  tiagoConn.ws.send(
    JSON.stringify({
      type: 'start',
      language: 'pt',
      dialect: 'eu_portuguese',
      tutorId: 'pt-lis-tiago',
      voiceName: 'Zephyr',
    })
  );
  await waitFor(() => tiagoConn.received.json.some((m) => m.type === 'ready'), 'tiago ready');
  const tiagoCfg = fake.connectCalls[2].config;
  assert.equal(tiagoCfg.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName, 'Charon');
  assert.match(tiagoCfg.systemInstruction ?? '', /ONLY Portuguese/);
  tiagoConn.ws.close();
});

test('Push-to-Talk disables automatic VAD, allows immediate interruption, drops idle audio, and forwards activity signals', async () => {
  const {fake, url, origin} = await startBridge({maxLiveSessionsPerIp: 4});
  const {ws, received} = await connect(url, origin);
  ws.send(
    JSON.stringify({
      type: 'start',
      language: 'es',
      dialect: 'rioplatense',
      tutorId: 'es-ba-mateo',
      inputMode: 'push_to_talk',
      binaryAudio: true,
    })
  );
  await waitFor(() => received.json.some((m) => m.type === 'ready'), 'ptt ready');

  assert.equal(received.json[0]?.inputMode, 'push_to_talk');
  const cfg = fake.connectCalls[0].config;
  assert.deepEqual(cfg.realtimeInputConfig?.automaticActivityDetection, {disabled: true});
  assert.equal(cfg.realtimeInputConfig?.activityHandling, ActivityHandling.START_OF_ACTIVITY_INTERRUPTS);

  const pcm = Buffer.from(new Int16Array([100, -200, 300, -400]).buffer);

  // Audio sent while manual activity is closed must be dropped so ambient TV/noise cannot reach Gemini.
  ws.send(pcm, {binary: true});
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(fake.sentAudio.length, 0);

  // Open turn -> duplicate start ignored -> audio forwarded -> close turn -> stray audio dropped again.
  ws.send(JSON.stringify({type: 'activity_start'}));
  ws.send(JSON.stringify({type: 'activity_start'}));
  ws.send(pcm, {binary: true});
  await waitFor(() => fake.sentActivityStarts === 1 && fake.sentAudio.length === 1, 'ptt turn audio');
  assert.equal(fake.sentActivityStarts, 1);

  ws.send(JSON.stringify({type: 'activity_end'}));
  ws.send(JSON.stringify({type: 'activity_end'}));
  ws.send(pcm, {binary: true});
  await waitFor(() => fake.sentActivityEnds === 1, 'ptt turn end');
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(fake.sentActivityEnds, 1);
  assert.equal(fake.sentAudio.length, 1);
  ws.close();
});

test('OPI live mode auto-triggers opening greeting, supports activity_cancel & repeat, and emits opi_state', async () => {
  const fakeGenerate: GenerateStructured = async () => ({
    examinerText: 'ok',
    phase: 'level_check',
    workingLevel: 2,
    probeLevel: 3,
    targetFunctionKey: 'l2_narration_timeframes',
    lastTurnAssessment: {
      functionKey: 'l2_concrete_descriptions',
      outcome: 'sustained',
      evidence: 'Candidate described daily schedule concretely.',
    },
    nextReason: 'Continue checking Level 2 floor.',
  });

  const {fake, url, origin} = await startBridge({maxLiveSessionsPerIp: 4}, undefined, {generate: fakeGenerate});
  const {ws, received} = await connect(url, origin);
  ws.send(
    JSON.stringify({
      type: 'start',
      mode: 'opi',
      language: 'es',
      dialect: 'mexican',
      inputMode: 'push_to_talk',
      binaryAudio: true,
      opi: {
        focusLevel: 'adaptive',
        includeRoleplay: true,
        phase: 'level_check',
        workingLevel: 2,
        probeLevel: 3,
        elapsedSeconds: 95,
        candidateTurnCount: 1,
      },
    })
  );

  await waitFor(() => received.json.some((m) => m.type === 'ready'), 'opi ready');
  const ready = received.json.find((m) => m.type === 'ready');
  assert.ok(ready?.opiState, 'ready includes initial opiState');
  assert.equal(fake.sentText.length, 1, 'fresh OPI call triggers opening greeting automatically');
  assert.match(fake.sentText[0], /INTERNAL_START/);

  // activity_cancel closes manual turn without calling activityEnd so ambient noise is discarded.
  ws.send(JSON.stringify({type: 'activity_start'}));
  ws.send(JSON.stringify({type: 'activity_cancel'}));
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(fake.sentActivityStarts, 1);
  assert.equal(fake.sentActivityEnds, 0);

  // repeat sends INTERNAL_REPEAT without adding a candidate turn.
  ws.send(JSON.stringify({type: 'repeat'}));
  await waitFor(() => fake.sentText.length === 2, 'repeat trigger');
  assert.match(fake.sentText[1], /INTERNAL_REPEAT/);

  // Completed candidate + examiner turn triggers background assessment and emits opi_state.
  fake.emit({serverContent: {inputTranscription: {text: 'Trabajo en una oficina cerca del centro.'}}});
  fake.emit({serverContent: {outputTranscription: {text: 'Cuénteme qué hizo ayer después del trabajo.'}}});
  fake.emit({serverContent: {turnComplete: true}});

  await waitFor(() => received.json.some((m) => m.type === 'opi_state'), 'opi_state emitted');
  const opiStateMsg = received.json.find((m) => m.type === 'opi_state');
  assert.equal(opiStateMsg?.workingLevel, 2);
  assert.ok(opiStateMsg?.lastTurnAssessment);
  ws.close();
});

test('Role-play live mode unseals token, rejects expired tokens with scenario_expired, and never leaks secrets over WS', async () => {
  const sealer = createRoleplayTokenSealer(['ws-test-roleplay-secret-key-32-bytes']);
  const HIDDEN_GOAL = 'SECRET_GOAL_NEVER_OVER_WIRE';
  const COMPLICATION = 'SECRET_COMPLICATION_NEVER_OVER_WIRE';
  const token = sealer.seal({
    scenarioId: 'rp-live-1',
    level: 2,
    language: 'es',
    dialect: 'mexican',
    situationEnglish: 'Returning a defective kettle.',
    learnerGoal: 'Get a replacement kettle.',
    register: 'usted',
    characterRole: 'Shop clerk',
    hiddenGoal: HIDDEN_GOAL,
    complication: COMPLICATION,
  });

  const fakeGenerate: GenerateStructured = async () => ({
    characterText: 'Sin recibo no puedo hacer devolución.',
    complicationIntroduced: true,
    resolved: false,
    assessment: {
      functionKey: 'l2_resolve_complication',
      outcome: 'partial',
      evidence: 'Caller asked politely about a replacement.',
    },
  });

  const {fake, url, origin} = await startBridge({maxLiveSessionsPerIp: 6}, undefined, {
    generate: fakeGenerate,
    roleplayTokens: sealer,
  });

  // 1. Expired / tampered token returns error with code 'scenario_expired'
  const badConn = await connect(url, origin);
  badConn.ws.send(
    JSON.stringify({
      type: 'start',
      mode: 'roleplay',
      language: 'es',
      dialect: 'mexican',
      roleplay: {scenarioToken: 'invalid-token'},
    })
  );
  await waitFor(() => badConn.received.json.some((m) => m.type === 'error'), 'expired error');
  assert.equal(badConn.received.json[0]?.code, 'scenario_expired');
  badConn.ws.close();

  // 2. Valid token connects, keeps hiddenGoal/complication in systemInstruction only, and emits clean roleplay_state
  const goodConn = await connect(url, origin);
  goodConn.ws.send(
    JSON.stringify({
      type: 'start',
      mode: 'roleplay',
      language: 'es',
      dialect: 'mexican',
      inputMode: 'push_to_talk',
      roleplay: {scenarioToken: token, candidateTurnCount: 1, elapsedSeconds: 90},
    })
  );
  await waitFor(() => goodConn.received.json.some((m) => m.type === 'ready'), 'roleplay ready');
  assert.match(fake.connectCalls[0].config.systemInstruction ?? '', new RegExp(HIDDEN_GOAL));

  fake.emit({serverContent: {inputTranscription: {text: 'Compré esta tetera ayer pero no funciona.'}}});
  fake.emit({serverContent: {outputTranscription: {text: 'Lo siento, necesito ver el recibo original.'}}});
  fake.emit({serverContent: {turnComplete: true}});

  await waitFor(() => goodConn.received.json.some((m) => m.type === 'roleplay_state'), 'roleplay_state');
  const allWireFrames = JSON.stringify(goodConn.received.json);
  assert.ok(!allWireFrames.includes(HIDDEN_GOAL), 'hiddenGoal never sent over WebSocket');
  assert.ok(!allWireFrames.includes(COMPLICATION), 'complication never sent over WebSocket');
  assert.ok(fake.contextUpdates.length >= 1, 'complication transition pushes updated context');
  goodConn.ws.close();
});
