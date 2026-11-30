import assert from 'node:assert/strict';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import express from 'express';
import {jsonErrorHandler} from '../app.ts';
import {buildFakeWavBuffer} from '../fakeGemini.ts';
import type {SynthesizeSpeech, SynthesizeSpeechRequest} from '../gemini.ts';
import {createRoleplayTokenSealer} from '../roleplayToken.ts';
import {
  buildTtsCacheKey,
  buildTtsStyleInstruction,
  normalizeTtsText,
  registerTtsRoutes,
  TtsAudioCache,
} from './tts.ts';

test('TtsAudioCache supports hits, LRU eviction by count and bytes, and TTL expiration', () => {
  const cache = new TtsAudioCache({maxEntries: 2, maxBytes: 10, ttlMs: 1000});
  const clipA = Buffer.from([1, 2, 3, 4]);
  const clipB = Buffer.from([5, 6, 7, 8]);
  const clipC = Buffer.from([9, 10, 11, 12]);

  cache.set('a', clipA, 'audio/wav', 100);
  cache.set('b', clipB, 'audio/wav', 200);
  assert.equal(cache.size, 2);
  assert.equal(cache.bytes, 8);

  // Touch 'a' so 'b' becomes least-recently used
  assert.deepEqual(cache.get('a', 300)?.audio, clipA);

  // Adding 'c' exceeds both maxEntries (2) and maxBytes (10), evicting 'b'
  cache.set('c', clipC, 'audio/wav', 400);
  assert.equal(cache.get('b', 450), null);
  assert.deepEqual(cache.get('a', 450)?.audio, clipA);
  assert.deepEqual(cache.get('c', 450)?.audio, clipC);
  assert.equal(cache.size, 2);
  assert.equal(cache.bytes, 8);

  // TTL expiration after 1000 ms
  assert.equal(cache.get('a', 1500), null);
  assert.equal(cache.size, 1);
});

test('normalizeTtsText and buildTtsCacheKey collapse whitespace consistently', () => {
  assert.equal(normalizeTtsText('  Hola,   ¿cómo\n estás?  '), 'Hola, ¿cómo estás?');
  const k1 = buildTtsCacheKey({voiceName: 'Kore', style: 'examiner', text: 'Hola mundo'});
  const k2 = buildTtsCacheKey({voiceName: 'Kore', style: 'examiner', text: '  Hola   mundo \n'});
  const k3 = buildTtsCacheKey({voiceName: 'Fenrir', style: 'examiner', text: 'Hola mundo'});
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
});

test('buildTtsStyleInstruction adapts to language, dialect, and persona', () => {
  const esExaminer = buildTtsStyleInstruction({language: 'es', dialectLabel: 'Mexican', persona: 'examiner'});
  assert.match(esExaminer, /Mexican Spanish/i);
  assert.match(esExaminer, /examiner/i);

  const ptBriefing = buildTtsStyleInstruction({language: 'pt', dialectLabel: 'Brazilian', persona: 'briefing'});
  assert.match(ptBriefing, /Brazilian Portuguese/i);
  assert.match(ptBriefing, /briefing/i);

  const enCue = buildTtsStyleInstruction({language: 'en', dialectLabel: 'American English', persona: 'examiner'});
  assert.match(enCue, /American English/i);
});

async function withTtsServer(
  synthesizeSpeech: SynthesizeSpeech,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerTtsRoutes(router, {
    generate: async () => ({}),
    searchGrounded: async () => ({text: '', groundingChunks: [], webSearchQueries: []}),
    synthesizeSpeech,
    roleplayTokens: createRoleplayTokenSealer(['test-secret']),
  });
  app.use('/api', router);
  app.use(jsonErrorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const {port} = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('POST /api/tts/speak caches WAV output, falls back invalid voice to Kore, and validates input', async () => {
  const calls: SynthesizeSpeechRequest[] = [];
  const wav = buildFakeWavBuffer(0.05);

  await withTtsServer(
    async (req) => {
      calls.push(req);
      return {audio: wav, mimeType: 'audio/wav'};
    },
    async (baseUrl) => {
      // 1. First request -> MISS, synthesizes WAV
      const first = await fetch(`${baseUrl}/api/tts/speak`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          text: 'Buenos días, ¿cómo estuvo su semana?',
          language: 'es',
          dialect: 'es-MX',
          voiceName: 'Zephyr',
          persona: 'examiner',
        }),
      });
      assert.equal(first.status, 200);
      assert.equal(first.headers.get('content-type'), 'audio/wav');
      assert.equal(first.headers.get('x-tts-cache'), 'MISS');
      const firstBytes = Buffer.from(await first.arrayBuffer());
      assert.equal(firstBytes.subarray(0, 4).toString('ascii'), 'RIFF');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].voiceName, 'Zephyr');

      // 2. Identical text with extra whitespace -> HIT, zero additional synthesizer calls
      const second = await fetch(`${baseUrl}/api/tts/speak`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          text: '  Buenos días,   ¿cómo estuvo su semana?  ',
          language: 'es',
          dialect: 'es-MX',
          voiceName: 'Zephyr',
          persona: 'examiner',
        }),
      });
      assert.equal(second.status, 200);
      assert.equal(second.headers.get('x-tts-cache'), 'HIT');
      assert.equal(calls.length, 1);

      // 3. Invalid voice name falls back cleanly to Kore
      const third = await fetch(`${baseUrl}/api/tts/speak`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          text: 'Let us try a brief role-play.',
          lang: 'en-US',
          voiceName: 'InvalidVoice',
          persona: 'examiner',
        }),
      });
      assert.equal(third.status, 200);
      assert.equal(calls.length, 2);
      assert.equal(calls[1].voiceName, 'Kore');
      assert.match(calls[1].style ?? '', /American English/i);

      // 4. Empty text -> 400
      const emptyRes = await fetch(`${baseUrl}/api/tts/speak`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({text: '   '}),
      });
      assert.equal(emptyRes.status, 400);

      // 5. Classified banner text -> 422
      const classifiedRes = await fetch(`${baseUrl}/api/tts/speak`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({text: 'TOP SECRET // NOFORN memo'}),
      });
      assert.equal(classifiedRes.status, 422);
    }
  );
});
