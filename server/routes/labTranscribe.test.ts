import assert from 'node:assert/strict';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import express from 'express';
import {jsonErrorHandler} from '../app.ts';
import type {TranscribeSpeech, TranscribeSpeechRequest} from '../gemini.ts';
import {createRoleplayTokenSealer} from '../roleplayToken.ts';
import {registerLabRoutes} from './lab.ts';

async function withLabTranscribeServer(
  transcribeSpeech: TranscribeSpeech | undefined,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express();
  const router = express.Router();
  router.use('/lab/transcribe', express.raw({type: ['audio/*', 'application/octet-stream'], limit: '6mb'}));
  router.use(express.json({limit: '1mb'}));
  registerLabRoutes(router, {
    generate: async () => ({}),
    synthesizeSpeech: async () => ({audio: Buffer.alloc(0), mimeType: 'audio/wav'}),
    transcribeSpeech,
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

test('POST /api/lab/transcribe accepts 5MB long-form audio and forwards spokenLanguage hint', async () => {
  const calls: TranscribeSpeechRequest[] = [];
  await withLabTranscribeServer(
    async (req) => {
      calls.push(req);
      return {transcript: 'First, improving regional port coordination reduces delays.'};
    },
    async (baseUrl) => {
      // 5 MB payload simulates a full 90-second monologue cleanly within the 6 MB cap.
      const largePayload = Buffer.alloc(5 * 1024 * 1024, 0x2a);
      const enRes = await fetch(`${baseUrl}/api/lab/transcribe?language=es&dialect=mexican&spokenLanguage=en`, {
        method: 'POST',
        headers: {'Content-Type': 'audio/webm;codecs=opus'},
        body: largePayload,
      });
      assert.equal(enRes.status, 200);
      assert.deepEqual(await enRes.json(), {
        transcript: 'First, improving regional port coordination reduces delays.',
      });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].spokenLanguage, 'en');
      assert.equal(calls[0].language, 'es');

      const targetRes = await fetch(`${baseUrl}/api/lab/transcribe?language=pt&dialect=br_standard`, {
        method: 'POST',
        headers: {'Content-Type': 'audio/mp4'},
        body: Buffer.alloc(512, 0x11),
      });
      assert.equal(targetRes.status, 200);
      assert.equal(calls[1].spokenLanguage, 'target');
      assert.equal(calls[1].mimeType, 'audio/mp4');
    }
  );
});

test('POST /api/lab/transcribe rejects short, unsupported, oversized (>6MB), and classified transcripts', async () => {
  let called = 0;
  await withLabTranscribeServer(
    async () => {
      called += 1;
      return {transcript: 'TOP SECRET // SCI classified material'};
    },
    async (baseUrl) => {
      const shortRes = await fetch(`${baseUrl}/api/lab/transcribe?language=es`, {
        method: 'POST',
        headers: {'Content-Type': 'audio/webm'},
        body: Buffer.alloc(32, 1),
      });
      assert.equal(shortRes.status, 400);
      assert.equal(called, 0);

      const hugeRes = await fetch(`${baseUrl}/api/lab/transcribe?language=es`, {
        method: 'POST',
        headers: {'Content-Type': 'audio/webm'},
        body: Buffer.alloc(6 * 1024 * 1024 + 1024, 1),
      });
      assert.equal(hugeRes.status, 413);
      assert.equal(called, 0);

      const classifiedRes = await fetch(`${baseUrl}/api/lab/transcribe?language=es`, {
        method: 'POST',
        headers: {'Content-Type': 'audio/webm'},
        body: Buffer.alloc(256, 1),
      });
      assert.equal(classifiedRes.status, 422);
      assert.equal(called, 1);
    }
  );
});
