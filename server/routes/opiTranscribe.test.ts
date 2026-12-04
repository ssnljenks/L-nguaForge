import assert from 'node:assert/strict';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import express from 'express';
import {jsonErrorHandler} from '../app.ts';
import type {TranscribeSpeech, TranscribeSpeechRequest} from '../gemini.ts';
import {createRoleplayTokenSealer} from '../roleplayToken.ts';
import {registerOpiRoutes} from './opi.ts';

async function withOpiTranscribeServer(
  transcribeSpeech: TranscribeSpeech | undefined,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express();
  const router = express.Router();
  router.use('/opi/transcribe', express.raw({type: ['audio/*', 'application/octet-stream'], limit: '4mb'}));
  router.use(express.json({limit: '1mb'}));
  registerOpiRoutes(router, {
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

test('POST /api/opi/transcribe accepts valid audio/webm and audio/mp4 clips and forwards language & dialect', async () => {
  const calls: TranscribeSpeechRequest[] = [];
  await withOpiTranscribeServer(
    async (req) => {
      calls.push(req);
      return {transcript: 'Trabajo en una oficina en el centro.'};
    },
    async (baseUrl) => {
      const payload = Buffer.alloc(512, 0x2a);
      const webmRes = await fetch(`${baseUrl}/api/opi/transcribe?language=es&dialect=mexican`, {
        method: 'POST',
        headers: {'Content-Type': 'audio/webm;codecs=opus'},
        body: payload,
      });
      assert.equal(webmRes.status, 200);
      assert.deepEqual(await webmRes.json(), {transcript: 'Trabajo en una oficina en el centro.'});
      assert.equal(calls.length, 1);
      assert.equal(calls[0].mimeType, 'audio/webm');
      assert.equal(calls[0].language, 'es');
      assert.match(calls[0].dialectLabel, /Mexican/i);
      assert.equal(calls[0].audio.length, 512);

      const mp4Res = await fetch(`${baseUrl}/api/opi/transcribe?language=pt&dialect=br_standard`, {
        method: 'POST',
        headers: {'Content-Type': 'audio/mp4'},
        body: payload,
      });
      assert.equal(mp4Res.status, 200);
      assert.equal(calls.length, 2);
      assert.equal(calls[1].mimeType, 'audio/mp4');
      assert.equal(calls[1].language, 'pt');
      assert.match(calls[1].dialectLabel, /Brazilian/i);
    }
  );
});

test('POST /api/opi/transcribe rejects short, unsupported-MIME, oversized, and classified payloads', async () => {
  let called = 0;
  await withOpiTranscribeServer(
    async () => {
      called += 1;
      return {transcript: 'TOP SECRET // NOFORN classified brief'};
    },
    async (baseUrl) => {
      // 1. Unsupported Content-Type -> 400
      const htmlRes = await fetch(`${baseUrl}/api/opi/transcribe?language=es`, {
        method: 'POST',
        headers: {'Content-Type': 'text/html'},
        body: '<html>not audio</html>'.repeat(20),
      });
      assert.equal(htmlRes.status, 400);
      assert.match((await htmlRes.json()).error, /unsupported audio/i);
      assert.equal(called, 0);

      // 2. Too-short audio (< 100 bytes) -> 400
      const shortRes = await fetch(`${baseUrl}/api/opi/transcribe?language=es`, {
        method: 'POST',
        headers: {'Content-Type': 'audio/webm'},
        body: Buffer.alloc(32, 1),
      });
      assert.equal(shortRes.status, 400);
      assert.match((await shortRes.json()).error, /too short/i);
      assert.equal(called, 0);

      // 3. Oversized audio (> 4 MB) -> 413
      const hugeRes = await fetch(`${baseUrl}/api/opi/transcribe?language=es`, {
        method: 'POST',
        headers: {'Content-Type': 'audio/webm'},
        body: Buffer.alloc(4 * 1024 * 1024 + 1024, 1),
      });
      assert.equal(hugeRes.status, 413);
      assert.equal(called, 0);

      // 4. Classification guard rejects classified transcript -> 422
      const classifiedRes = await fetch(`${baseUrl}/api/opi/transcribe?language=es`, {
        method: 'POST',
        headers: {'Content-Type': 'audio/webm'},
        body: Buffer.alloc(256, 1),
      });
      assert.equal(classifiedRes.status, 422);
      assert.equal(called, 1);
    }
  );
});

test('POST /api/opi/transcribe returns 503 when speech transcriber is unavailable', async () => {
  await withOpiTranscribeServer(undefined, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/opi/transcribe?language=es`, {
      method: 'POST',
      headers: {'Content-Type': 'audio/webm'},
      body: Buffer.alloc(256, 1),
    });
    assert.equal(res.status, 503);
  });
});
