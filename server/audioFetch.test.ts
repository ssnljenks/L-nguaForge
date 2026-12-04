import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AudioFetchError,
  AudioSliceCache,
  fetchBoundedAudio,
  parseByteRangeHeader,
  resolveAudioMimeType,
} from './audioFetch.ts';
import {FeedFetchError} from './feedFetch.ts';

const publicDns = async () => ['93.184.216.34'];
const privateDns = async () => ['169.254.169.254'];

test('resolveAudioMimeType accepts audio MIMEs and rejects HTML/JSON', () => {
  assert.equal(resolveAudioMimeType('audio/mpeg; charset=binary', 'https://cdn.rtve.es/ep1.mp3'), 'audio/mpeg');
  assert.equal(resolveAudioMimeType('audio/x-wav', 'https://cdn.rtp.pt/clip.wav'), 'audio/wav');
  assert.equal(resolveAudioMimeType('application/octet-stream', 'https://cdn.rtp.pt/clip.m4a'), 'audio/mp4');
  assert.equal(resolveAudioMimeType('text/html; charset=utf-8', 'https://cdn.rtve.es/ep1.mp3'), null);
  assert.equal(resolveAudioMimeType('application/json', 'https://cdn.rtve.es/ep1.mp3'), null);
});

test('fetchBoundedAudio blocks private/localhost URLs and private DNS answers (SSRF protection)', async () => {
  const noopFetch = (async () => {
    throw new Error('fetch should not be called');
  }) as unknown as typeof fetch;

  await assert.rejects(
    () => fetchBoundedAudio('http://127.0.0.1/clip.mp3', {fetchImpl: noopFetch, resolveHost: publicDns}),
    AudioFetchError
  );
  await assert.rejects(
    () => fetchBoundedAudio('http://169.254.169.254/latest/meta-data', {fetchImpl: noopFetch, resolveHost: publicDns}),
    AudioFetchError
  );
  await assert.rejects(
    () => fetchBoundedAudio('https://evil.test/clip.mp3', {fetchImpl: noopFetch, resolveHost: privateDns}),
    FeedFetchError
  );
});

test('fetchBoundedAudio rejects non-audio MIME types and caps oversized streams', async () => {
  await assert.rejects(
    () =>
      fetchBoundedAudio('https://public.radio/ep.mp3', {
        resolveHost: publicDns,
        fetchImpl: (async () =>
          new Response('<html>not audio</html>', {
            status: 200,
            headers: {'content-type': 'text/html'},
          })) as unknown as typeof fetch,
      }),
    AudioFetchError
  );

  const big = new Uint8Array(4096).fill(0x55);
  let sentRange: string | null = null;
  const slice = await fetchBoundedAudio('https://public.radio/ep.mp3', {
    resolveHost: publicDns,
    maxBytes: 1024,
    fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      sentRange = headers.get('range');
      return new Response(big, {
        status: 200,
        headers: {'content-type': 'audio/mpeg'},
      });
    }) as unknown as typeof fetch,
  });

  assert.equal(sentRange, 'bytes=0-1023');
  assert.equal(slice.mimeType, 'audio/mpeg');
  assert.equal(slice.buffer.length, 1024);
  assert.equal(slice.truncated, true);
});

test('fetchBoundedAudio rejects redirects to private hosts and redirect loops', async () => {
  await assert.rejects(
    () =>
      fetchBoundedAudio('https://public.radio/start.mp3', {
        resolveHost: publicDns,
        fetchImpl: (async () =>
          new Response(null, {
            status: 302,
            headers: {location: 'http://10.0.0.5/internal.mp3'},
          })) as unknown as typeof fetch,
      }),
    AudioFetchError
  );

  await assert.rejects(
    () =>
      fetchBoundedAudio('https://public.radio/loop.mp3', {
        resolveHost: publicDns,
        maxRedirects: 2,
        fetchImpl: (async () =>
          new Response(null, {
            status: 302,
            headers: {location: 'https://public.radio/loop.mp3'},
          })) as unknown as typeof fetch,
      }),
    AudioFetchError
  );
});

test('parseByteRangeHeader handles partial, open-ended, suffix, and invalid ranges', () => {
  assert.equal(parseByteRangeHeader(undefined, 1000), null);
  assert.deepEqual(parseByteRangeHeader('bytes=0-99', 1000), {start: 0, end: 99});
  assert.deepEqual(parseByteRangeHeader('bytes=500-', 1000), {start: 500, end: 999});
  assert.deepEqual(parseByteRangeHeader('bytes=0-99999', 1000), {start: 0, end: 999});
  assert.deepEqual(parseByteRangeHeader('bytes=-200', 1000), {start: 800, end: 999});
  assert.equal(parseByteRangeHeader('bytes=1000-1200', 1000), 'invalid');
  assert.equal(parseByteRangeHeader('bytes=500-100', 1000), 'invalid');
  assert.equal(parseByteRangeHeader('items=0-10', 1000), 'invalid');
});

test('AudioSliceCache evicts LRU entries and expires stale items', () => {
  let now = 1000;
  const cache = new AudioSliceCache(2, 5000, () => now);
  const s1 = {buffer: Buffer.from('a'.repeat(100)), mimeType: 'audio/mpeg', truncated: false};
  const s2 = {buffer: Buffer.from('b'.repeat(100)), mimeType: 'audio/mpeg', truncated: false};
  const s3 = {buffer: Buffer.from('c'.repeat(100)), mimeType: 'audio/mpeg', truncated: false};

  cache.set('k1', s1);
  cache.set('k2', s2);
  assert.equal(cache.get('k1'), s1); // refreshes k1
  cache.set('k3', s3); // evicts k2
  assert.equal(cache.get('k2'), null);
  assert.equal(cache.get('k1'), s1);

  now += 6000;
  assert.equal(cache.get('k1'), null);
});
