import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BlobUrlLruCache,
  buildClientTtsCacheKey,
  clampNaturalPlaybackRate,
  clearClientTtsCacheForTests,
  describeNaturalFetchError,
  describeNaturalPlaybackError,
  fetchNaturalSpeechAudio,
  isNaturalSpeechAvailable,
  NATURAL_SPEECH_BACKOFF_MS,
  NATURAL_SPEECH_UNAVAILABLE_BACKOFF_MS,
  NaturalSpeechHttpError,
  normalizeClientTtsText,
  playNaturalAudioBlob,
  resetNaturalSpeechAvailabilityForTests,
} from './ttsService';

test('BlobUrlLruCache evicts least-recently used Blob URLs and invokes revoke callback', () => {
  const revoked: string[] = [];
  const cache = new BlobUrlLruCache(2, (url) => revoked.push(url));

  cache.set('k1', 'blob:one');
  cache.set('k2', 'blob:two');
  assert.equal(cache.size, 2);

  // Access k1 so k2 becomes oldest
  assert.equal(cache.get('k1'), 'blob:one');

  cache.set('k3', 'blob:three');
  assert.equal(cache.size, 2);
  assert.equal(cache.get('k2'), null);
  assert.equal(cache.get('k1'), 'blob:one');
  assert.equal(cache.get('k3'), 'blob:three');
  assert.deepEqual(revoked, ['blob:two']);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.deepEqual(revoked, ['blob:two', 'blob:one', 'blob:three']);
});

test('buildClientTtsCacheKey normalizes whitespace and separates voices, personas, and languages', () => {
  assert.equal(normalizeClientTtsText('  Hola\n   mundo  '), 'Hola mundo');
  const a = buildClientTtsCacheKey({
    text: 'Buenos días, candidato.',
    lang: 'es-MX',
    language: 'es',
    dialect: 'es-MX',
    voiceName: 'Kore',
    persona: 'examiner',
  });
  const b = buildClientTtsCacheKey({
    text: '  Buenos   días,\ncandidato. ',
    lang: 'es-MX',
    language: 'es',
    dialect: 'es-MX',
    voiceName: 'Kore',
    persona: 'examiner',
  });
  const diffVoice = buildClientTtsCacheKey({
    text: 'Buenos días, candidato.',
    lang: 'es-MX',
    language: 'es',
    dialect: 'es-MX',
    voiceName: 'Fenrir',
    persona: 'examiner',
  });
  const enCue = buildClientTtsCacheKey({
    text: 'Let us try a role-play.',
    lang: 'en-US',
    language: 'es',
    dialect: 'es-MX',
    voiceName: 'Kore',
    persona: 'examiner',
  });

  assert.equal(a, b);
  assert.notEqual(a, diffVoice);
  assert.match(enCue, /\|en\|/);
});

test('clampNaturalPlaybackRate bounds values safely between 0.75 and 1.35', () => {
  assert.equal(clampNaturalPlaybackRate(undefined), 1.0);
  assert.equal(clampNaturalPlaybackRate(Number.NaN), 1.0);
  assert.equal(clampNaturalPlaybackRate(0.4), 0.75);
  assert.equal(clampNaturalPlaybackRate(1.1), 1.1);
  assert.equal(clampNaturalPlaybackRate(2.0), 1.35);
});

test('after natural voice fails, the device voice is used without another request for a while', async () => {
  const realFetch = globalThis.fetch;
  const reply = (status: number, body: unknown) =>
    (async () =>
      new Response(JSON.stringify(body), {status, headers: {'Content-Type': 'application/json'}})) as typeof fetch;
  const req = {text: 'Buenos días', lang: 'es-MX', language: 'es' as const, dialect: 'neutral_latam'};
  try {
    // Configuration error on the server (unknown model): long pause.
    resetNaturalSpeechAvailabilityForTests();
    clearClientTtsCacheForTests();
    globalThis.fetch = reply(503, {error: 'Natural voice is unavailable', code: 'tts_unavailable'});
    await assert.rejects(() => fetchNaturalSpeechAudio(req));
    assert.equal(isNaturalSpeechAvailable(), false);
    assert.equal(isNaturalSpeechAvailable(Date.now() + NATURAL_SPEECH_BACKOFF_MS + 1_000), false);
    assert.equal(isNaturalSpeechAvailable(Date.now() + NATURAL_SPEECH_UNAVAILABLE_BACKOFF_MS + 1_000), true);

    // Transient server error: short pause.
    resetNaturalSpeechAvailabilityForTests();
    globalThis.fetch = reply(503, {error: 'busy'});
    await assert.rejects(() => fetchNaturalSpeechAudio({...req, text: 'Otra frase'}));
    assert.equal(isNaturalSpeechAvailable(), false);
    assert.equal(isNaturalSpeechAvailable(Date.now() + NATURAL_SPEECH_BACKOFF_MS + 1_000), true);

    // A problem with this one text (too long) does not pause natural voice.
    resetNaturalSpeechAvailabilityForTests();
    globalThis.fetch = reply(413, {error: 'too long'});
    await assert.rejects(() => fetchNaturalSpeechAudio({...req, text: 'Una tercera frase'}));
    assert.equal(isNaturalSpeechAvailable(), true);
  } finally {
    globalThis.fetch = realFetch;
    resetNaturalSpeechAvailabilityForTests();
    clearClientTtsCacheForTests();
  }
});

test('a natural clip that never starts, or never advances, counts as blocked instead of stalling the call', async () => {
  type PlayMode = 'pending' | 'stuck' | 'plays';
  let mode: PlayMode = 'pending';
  class FakeAudio {
    src = '';
    muted = false;
    volume = 1;
    playbackRate = 1;
    preload = '';
    currentTime = 0;
    ended = false;
    paused = true;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onplay: (() => void) | null = null;
    play() {
      if (mode === 'pending') return new Promise<void>(() => {});
      this.paused = false;
      if (mode === 'plays') {
        setTimeout(() => {
          this.currentTime = 0.5;
        }, 5);
        setTimeout(() => {
          this.ended = true;
          this.onended?.();
        }, 30);
      }
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  }
  const g = globalThis as unknown as {Audio?: unknown};
  const realAudio = g.Audio;
  g.Audio = FakeAudio;
  const run = (m: PlayMode) =>
    new Promise<string>((resolve) => {
      mode = m;
      playNaturalAudioBlob(
        'blob:x',
        1,
        {onEnd: () => resolve('end'), onBlocked: () => resolve('blocked'), onError: () => resolve('error')},
        {startTimeoutMs: 40, progressCheckMs: 60}
      );
    });
  try {
    assert.equal(await run('pending'), 'blocked', 'play() never settles');
    assert.equal(await run('stuck'), 'blocked', 'playing but currentTime never moves');
    assert.equal(await run('plays'), 'end', 'a normal clip ends normally');
  } finally {
    g.Audio = realAudio;
  }
});

test('describeNaturalFetchError and describeNaturalPlaybackError map stage failures to safe user-facing details', () => {
  assert.equal(
    describeNaturalFetchError(new NaturalSpeechHttpError(503, 'tts_unavailable')),
    'natural voice unavailable'
  );
  assert.equal(describeNaturalFetchError(new NaturalSpeechHttpError(504, undefined)), 'natural voice timed out');
  assert.equal(describeNaturalFetchError(new NaturalSpeechHttpError(429, undefined)), 'natural voice rate limited');
  assert.equal(describeNaturalFetchError(new NaturalSpeechHttpError(502, undefined)), 'audio format not supported');
  assert.equal(describeNaturalFetchError(new DOMException('aborted', 'AbortError')), 'natural voice timed out');

  assert.equal(describeNaturalPlaybackError(null, 4), 'audio format not supported');
  assert.equal(describeNaturalPlaybackError(null, 3), 'audio decoding failed');
  assert.equal(
    describeNaturalPlaybackError(new DOMException('gesture needed', 'NotAllowedError')),
    'playback blocked by the browser'
  );
  assert.equal(describeNaturalPlaybackError(new DOMException('bad audio', 'EncodingError')), 'audio decoding failed');
});

test('pauseNaturalAudio suspends the stall watchdog, setNaturalPlaybackRate updates speed live, and resume finishes cleanly', async () => {
  const {
    isNaturalAudioPaused,
    pauseNaturalAudio,
    resetSharedAudioForTests,
    resumeNaturalAudio,
    setNaturalPlaybackRate,
    stopNaturalAudio,
  } = await import('./ttsService');

  const holder: {audio: FakePausableAudio | null} = {audio: null};
  class FakePausableAudio {
    src = '';
    muted = false;
    volume = 1;
    playbackRate = 1;
    preload = '';
    currentTime = 0;
    ended = false;
    paused = true;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onplay: (() => void) | null = null;
    constructor() {
      holder.audio = this;
    }
    play() {
      this.paused = false;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  }

  const g = globalThis as unknown as {Audio?: unknown};
  const realAudio = g.Audio;
  resetSharedAudioForTests();
  g.Audio = FakePausableAudio;

  let blockedCount = 0;
  let endedCount = 0;

  try {
    playNaturalAudioBlob(
      'blob:pause-test',
      1,
      {
        onBlocked: () => {
          blockedCount += 1;
        },
        onEnd: () => {
          endedCount += 1;
        },
      },
      {startTimeoutMs: 40, progressCheckMs: 50}
    );

    await new Promise((r) => setTimeout(r, 15));
    assert.equal(pauseNaturalAudio(), true);
    assert.equal(isNaturalAudioPaused(), true);
    assert.equal(holder.audio?.paused, true);

    // Wait well past progressCheckMs while paused: must NOT trigger onBlocked!
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(blockedCount, 0);

    // Adjust playback rate live while paused
    setNaturalPlaybackRate(0.85);
    assert.equal(holder.audio?.playbackRate, 0.85);

    // Resume and advance currentTime, then finish
    assert.equal(resumeNaturalAudio(), true);
    assert.equal(isNaturalAudioPaused(), false);
    assert.equal(holder.audio?.paused, false);
    if (holder.audio) {
      holder.audio.currentTime = 1.2;
      holder.audio.ended = true;
      holder.audio.onended?.();
    }
    assert.equal(endedCount, 1);
    assert.equal(blockedCount, 0);
  } finally {
    stopNaturalAudio();
    resetSharedAudioForTests();
    g.Audio = realAudio;
  }
});
