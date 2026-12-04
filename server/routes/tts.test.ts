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
  toPlayableAudio,
  TTS_CIRCUIT_OPEN_MS,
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
  fn: (baseUrl: string) => Promise<void>,
  now: () => number = Date.now
): Promise<void> {
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerTtsRoutes(
    router,
    {
      generate: async () => ({}),
      synthesizeSpeech,
      roleplayTokens: createRoleplayTokenSealer(['test-secret']),
    },
    new TtsAudioCache(),
    now
  );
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

const speak = (baseUrl: string, text: string) =>
  fetch(`${baseUrl}/api/tts/speak`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({text, language: 'es', dialect: 'neutral_latam', lang: 'es-MX', persona: 'examiner'}),
  });

test('an unknown TTS model fails fast with 503 and stops calling Gemini for 10 minutes (browser voice takes over)', async () => {
  let calls = 0;
  let clock = 1_000_000;
  await withTtsServer(
    async () => {
      calls += 1;
      throw Object.assign(new Error('models/gemini-3.8-flash-lite-tts is not found for API version v1beta'), {
        status: 404,
      });
    },
    async (baseUrl) => {
      const first = await speak(baseUrl, 'Buenos días, ¿cómo está usted?');
      assert.equal(first.status, 503);
      assert.equal((await first.json()).code, 'tts_unavailable');
      assert.equal(calls, 1);

      const second = await speak(baseUrl, 'Otra frase distinta para el examinador.');
      assert.equal(second.status, 503);
      assert.equal(calls, 1, 'circuit open: no further Gemini calls');

      clock += TTS_CIRCUIT_OPEN_MS + 1;
      await speak(baseUrl, 'Una tercera frase después de la pausa.');
      assert.equal(calls, 2, 'retried once the circuit closes');
    },
    () => clock
  );
});

test('a transient TTS failure does not open the circuit', async () => {
  let calls = 0;
  await withTtsServer(
    async () => {
      calls += 1;
      throw Object.assign(new Error('UNAVAILABLE: high demand'), {status: 503});
    },
    async (baseUrl) => {
      assert.equal((await speak(baseUrl, 'Primera frase de prueba.')).status, 503);
      assert.equal((await speak(baseUrl, 'Segunda frase de prueba.')).status, 503);
      assert.equal(calls, 2);
    }
  );
});

test('text over the limit is refused, not truncated; non-audio output is refused; raw PCM is wrapped as WAV', async () => {
  let calls = 0;
  await withTtsServer(
    async () => {
      calls += 1;
      return {audio: Buffer.from('<html>not audio</html>'), mimeType: 'text/html'};
    },
    async (baseUrl) => {
      const long = await speak(baseUrl, 'palabra '.repeat(200));
      assert.equal(long.status, 413);
      assert.equal(calls, 0);

      const html = await speak(baseUrl, 'Frase corta.');
      assert.equal(html.status, 502);
      assert.notEqual(html.headers.get('content-type'), 'text/html');
    }
  );

  const pcm = Buffer.alloc(480, 1);
  const wrapped = toPlayableAudio(pcm, 'audio/L16;codec=pcm;rate=24000');
  assert.ok(wrapped);
  assert.equal(wrapped.mimeType, 'audio/wav');
  assert.equal(wrapped.audio.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(wrapped.audio.readUInt32LE(24), 24000);
  assert.equal(wrapped.audio.length, 44 + 480);

  // Headerless PCM16 mislabeled as audio/wav or empty mimeType gets a valid WAV header
  const mislabeledWav = toPlayableAudio(pcm, 'audio/wav');
  assert.ok(mislabeledWav);
  assert.equal(mislabeledWav.mimeType, 'audio/wav');
  assert.equal(mislabeledWav.audio.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(mislabeledWav.audio.length, 44 + 480);

  const emptyMime = toPlayableAudio(pcm, '');
  assert.ok(emptyMime);
  assert.equal(emptyMime.mimeType, 'audio/wav');
  assert.equal(emptyMime.audio.subarray(0, 4).toString('ascii'), 'RIFF');

  // Streaming WAV with placeholder 0xFFFFFFFF sizes is repaired for Chrome Android & Safari
  const streamingWav = Buffer.from(wrapped.audio);
  streamingWav.writeUInt32LE(0xffffffff, 4);
  streamingWav.writeUInt32LE(0xffffffff, 40);
  const repaired = toPlayableAudio(streamingWav, 'audio/wav');
  assert.ok(repaired);
  assert.equal(repaired.audio.readUInt32LE(4), streamingWav.length - 8);
  assert.equal(repaired.audio.readUInt32LE(40), 480);

  // Non-audio payloads mislabeled as audio/wav or empty mimeType are still rejected
  assert.equal(toPlayableAudio(Buffer.from('<html>oops</html>'), 'audio/wav'), null);
  assert.equal(toPlayableAudio(Buffer.from('{"error":"bad"}'), ''), null);
  assert.equal(toPlayableAudio(pcm, 'application/json'), null);
});
