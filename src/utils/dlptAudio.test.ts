import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEVICE_SPEECH_CHUNK_MAX_CHARS,
  describeDeviceSpeechError,
  formatAudioFailureDetails,
  normalizeBcp47,
  type PassageAudioStateUpdate,
  pickDeviceVoice,
  resolvePassageDialect,
  runPassageAudioPlayback,
  type SpeechSynthLike,
  speakWithDeviceVoice,
  type UtteranceLike,
  waitForDeviceVoices,
} from './dlptAudio.ts';

function makeUtteranceFactory() {
  const created: Array<UtteranceLike & {text: string}> = [];
  const create = (text: string): UtteranceLike => {
    const u: UtteranceLike & {text: string} = {
      text,
      lang: '',
      voice: undefined,
      onstart: null,
      onend: null,
      onerror: null,
    };
    created.push(u);
    return u;
  };
  return {created, create};
}

test('normalizeBcp47 and resolvePassageDialect honor Mexican Spanish on neutral passages', () => {
  assert.equal(normalizeBcp47('es_MX'), 'es-mx');
  assert.equal(normalizeBcp47(' ES-mx '), 'es-mx');
  assert.equal(resolvePassageDialect('neutral_latam', 'mexican'), 'mexican');
  assert.equal(resolvePassageDialect('', 'mexican'), 'mexican');
  assert.equal(resolvePassageDialect('rioplatense', 'mexican'), 'rioplatense');
  assert.equal(resolvePassageDialect('castilian', 'mexican'), 'castilian');
});

test('pickDeviceVoice prefers exact local dialect (including Android underscore tags), then any local language voice', () => {
  const voices = [
    {lang: 'en-US', localService: true, name: 'English Local'},
    {lang: 'es-MX', localService: false, name: 'Google Spanish Mexico Cloud'},
    {lang: 'es_MX', localService: true, name: 'Spanish Mexico Local'},
    {lang: 'es-ES', localService: true, name: 'Spanish Spain Local'},
  ];
  assert.equal(pickDeviceVoice(voices, 'es-MX', 'es')?.name, 'Spanish Mexico Local');

  // When no es-MX exists, prefer local es-* over cloud es-* (critical behind VPN on LTE).
  const noMx = [
    {lang: 'es-US', localService: false, name: 'Cloud Spanish US'},
    {lang: 'es_ES', localService: true, name: 'Local Spanish ES'},
  ];
  assert.equal(pickDeviceVoice(noMx, 'es-MX', 'es')?.name, 'Local Spanish ES');

  // When only non-Spanish voices exist, return null instead of reading Spanish with an English voice.
  const englishOnly = [
    {lang: 'en-US', localService: true, name: 'English US'},
    {lang: 'fr-FR', localService: true, name: 'French FR'},
  ];
  assert.equal(pickDeviceVoice(englishOnly, 'es-MX', 'es'), null);
});

test('waitForDeviceVoices resolves late-loading Android voices via voiceschanged', async () => {
  let voices: Array<{lang: string; localService: boolean; name: string}> = [];
  const listeners = new Set<() => void>();
  const synth: SpeechSynthLike = {
    getVoices: () => voices,
    cancel: () => {},
    speak: () => {},
    addEventListener: (_type, fn) => listeners.add(fn),
    removeEventListener: (_type, fn) => listeners.delete(fn),
  };

  setTimeout(() => {
    voices = [{lang: 'es_MX', localService: true, name: 'Android es_MX'}];
    for (const fn of listeners) fn();
  }, 20);

  const loaded = await waitForDeviceVoices(synth, 300);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].name, 'Android es_MX');
  assert.equal(listeners.size, 0, 'cleans up voiceschanged listener');
});

test('speakWithDeviceVoice chunks long passages for Android TTS and avoids unnecessary cancel() race', async () => {
  const longPassage = Array.from(
    {length: 12},
    (_, i) => `El ministerio anunció la medida número ${i + 1} para mejorar el transporte público en la capital.`
  ).join(' ');
  assert.ok(longPassage.length > 600);

  let cancelCalls = 0;
  const {created, create} = makeUtteranceFactory();
  const synth: SpeechSynthLike = {
    speaking: false,
    pending: false,
    getVoices: () => [{lang: 'es_MX', localService: true, name: 'Android es_MX'}],
    cancel: () => {
      cancelCalls += 1;
    },
    speak: (u) => {
      setTimeout(() => u.onstart?.(), 0);
      setTimeout(() => u.onend?.(), 5);
    },
  };

  const res = await speakWithDeviceVoice(synth, create, longPassage, 'es-MX', 'es', () => true, {
    voiceWaitMs: 50,
    cancelDelayMs: 5,
  });
  assert.deepEqual(res, {outcome: 'ended'});
  assert.equal(cancelCalls, 0, 'must not call cancel() when idle');
  assert.ok(created.length >= 3, 'long passage must be split into short utterances');
  for (const u of created) {
    assert.ok(u.text.length <= DEVICE_SPEECH_CHUNK_MAX_CHARS, `chunk length ${u.text.length} exceeds limit`);
    assert.equal(u.lang, 'es-MX');
    assert.equal((u.voice as {name?: string})?.name, 'Android es_MX');
  }
});

test('speakWithDeviceVoice fails cleanly with "no Spanish voice found on this device" when only English voices exist', async () => {
  const logs: Array<{stage: string; info: Record<string, unknown>}> = [];
  let speakCalled = false;
  const {create} = makeUtteranceFactory();
  const synth: SpeechSynthLike = {
    getVoices: () => [{lang: 'en-US', localService: true, name: 'English US'}],
    cancel: () => {},
    speak: () => {
      speakCalled = true;
    },
  };

  const res = await speakWithDeviceVoice(synth, create, 'Buenos días.', 'es-MX', 'es', () => true, {
    onLogError: (stage, info) => logs.push({stage, info}),
  });
  assert.equal(speakCalled, false);
  assert.equal(res.outcome, 'error');
  if (res.outcome === 'error') {
    assert.equal(res.detail, 'no Spanish voice found on this device');
  }
  assert.equal(logs[0]?.stage, 'device_voice_missing');
});

test('natural voice fetch failure and open circuit breaker fall back immediately to device voice without an error', async () => {
  const updates: Array<Partial<PassageAudioStateUpdate>> = [];
  const completed: number[] = [];
  let finished = false;
  let fetchCalls = 0;

  // 1) Fetch fails with 503 -> device voice succeeds immediately
  await runPassageAudioPlayback(
    {
      passageId: 'p1',
      text: 'El tren llegará a las ocho de la mañana.',
      language: 'es',
      dialect: 'mexican',
      times: 1,
      tone: false,
      natural: true,
      baseDone: 0,
      onFinished: () => {
        finished = true;
      },
    },
    {
      alive: () => true,
      isNaturalAvailable: () => true,
      isOnline: () => true,
      hasDeviceVoice: true,
      fetchNatural: async () => {
        fetchCalls += 1;
        throw Object.assign(new Error('503'), {status: 503, code: 'tts_unavailable'});
      },
      describeFetchError: () => 'natural voice unavailable',
      playNatural: async () => ({outcome: 'ended'}),
      speakDevice: async (_text, lang) => {
        assert.equal(lang, 'es-MX');
        // Voice must already be marked 'device' while speaking so "Using your phone's voice" shows right away.
        assert.ok(updates.some((u) => u.voice === 'device'));
        return {outcome: 'ended'};
      },
      playTone: async () => {},
      waitForResume: async () => {},
      onState: (patch) => updates.push(patch),
      onPlayCompleted: (n) => completed.push(n),
    }
  );

  assert.equal(fetchCalls, 1);
  assert.equal(finished, true);
  assert.deepEqual(completed, [1]);
  assert.equal(
    updates.some((u) => u.status === 'error'),
    false,
    'fallback success must never show an error'
  );

  // 2) Circuit breaker open (isNaturalAvailable() === false) -> skips fetch completely and uses device voice immediately
  let circuitFetchCalls = 0;
  const circuitUpdates: Array<Partial<PassageAudioStateUpdate>> = [];
  await runPassageAudioPlayback(
    {
      passageId: 'p2',
      text: 'Segunda noticia de prueba.',
      language: 'es',
      dialect: 'mexican',
      times: 1,
      tone: false,
      natural: true,
      baseDone: 0,
    },
    {
      alive: () => true,
      isNaturalAvailable: () => false,
      isOnline: () => true,
      hasDeviceVoice: true,
      fetchNatural: async () => {
        circuitFetchCalls += 1;
        return 'blob:never';
      },
      describeFetchError: () => 'natural voice unavailable',
      playNatural: async () => ({outcome: 'ended'}),
      speakDevice: async () => ({outcome: 'ended'}),
      playTone: async () => {},
      waitForResume: async () => {},
      onState: (patch) => circuitUpdates.push(patch),
      onPlayCompleted: () => {},
    }
  );
  assert.equal(circuitFetchCalls, 0);
  assert.equal(circuitUpdates[0]?.voice, 'device');
  assert.equal(
    circuitUpdates.some((u) => u.status === 'error'),
    false
  );
});

test('natural decode failure falls back to device voice; if both fail, reports exact stage Details without secrets or text', async () => {
  const secretText = 'Texto secreto del pasaje que nunca debe aparecer en los detalles.';
  const updates: Array<Partial<PassageAudioStateUpdate>> = [];
  const logs: Array<{stage: string; info: Record<string, unknown>}> = [];

  await runPassageAudioPlayback(
    {
      passageId: 'p-decode',
      text: secretText,
      language: 'es',
      dialect: 'mexican',
      times: 1,
      tone: false,
      natural: true,
      baseDone: 0,
    },
    {
      alive: () => true,
      isNaturalAvailable: () => true,
      isOnline: () => true,
      hasDeviceVoice: true,
      fetchNatural: async () => 'blob:bad-wav',
      describeFetchError: () => 'natural voice unavailable',
      playNatural: async () => ({outcome: 'error', detail: 'audio format not supported'}),
      speakDevice: async () => ({outcome: 'error', detail: 'no Spanish voice found on this device'}),
      playTone: async () => {},
      waitForResume: async () => {},
      onState: (patch) => updates.push(patch),
      onPlayCompleted: () => {},
      onLogError: (stage, info) => logs.push({stage, info}),
    }
  );

  const errState = updates.find((u) => u.status === 'error');
  assert.ok(errState);
  assert.equal(errState?.error, 'The audio could not play on this device.');
  assert.equal(errState?.errorDetails, 'audio format not supported; no Spanish voice found on this device');
  assert.equal(JSON.stringify(logs).includes('Texto secreto'), false, 'never log passage text');
});

test('playback blocked transitions to blocked with Details and resumes cleanly on tap', async () => {
  const updates: Array<Partial<PassageAudioStateUpdate>> = [];
  const completed: number[] = [];
  let playAttempt = 0;
  let resumeResolver: (() => void) | null = null;

  const run = runPassageAudioPlayback(
    {
      passageId: 'p-blocked',
      text: 'El informe explica los resultados.',
      language: 'es',
      dialect: 'mexican',
      times: 1,
      tone: false,
      natural: true,
      baseDone: 0,
    },
    {
      alive: () => true,
      isNaturalAvailable: () => true,
      isOnline: () => true,
      hasDeviceVoice: true,
      fetchNatural: async () => 'blob:ok',
      describeFetchError: () => 'natural voice unavailable',
      playNatural: async () => {
        playAttempt += 1;
        return playAttempt === 1
          ? {outcome: 'blocked', detail: 'playback blocked by the browser'}
          : {outcome: 'ended'};
      },
      speakDevice: async () => ({outcome: 'ended'}),
      playTone: async () => {},
      waitForResume: () =>
        new Promise<void>((resolve) => {
          resumeResolver = resolve;
        }),
      onState: (patch) => updates.push(patch),
      onPlayCompleted: (n) => completed.push(n),
    }
  );

  await new Promise((r) => setTimeout(r, 15));
  const blocked = updates.find((u) => u.status === 'blocked');
  assert.ok(blocked);
  assert.equal(blocked?.errorDetails, 'playback blocked by the browser');
  assert.ok(resumeResolver);
  (resumeResolver as () => void)();

  await run;
  assert.equal(playAttempt, 2);
  assert.deepEqual(completed, [1]);
  assert.equal(updates[updates.length - 1]?.status, 'idle');
});

test('Test-like mode plays twice with a tone in between and counts both plays', async () => {
  const stages: string[] = [];
  const completed: number[] = [];
  let toneCount = 0;
  let finished = false;

  await runPassageAudioPlayback(
    {
      passageId: 'p-test',
      text: 'Noticia breve para escuchar dos veces.',
      language: 'es',
      dialect: 'mexican',
      times: 2,
      tone: true,
      natural: true,
      baseDone: 0,
      onFinished: () => {
        finished = true;
      },
    },
    {
      alive: () => true,
      isNaturalAvailable: () => true,
      isOnline: () => true,
      hasDeviceVoice: true,
      fetchNatural: async () => 'blob:ok',
      describeFetchError: () => 'natural voice unavailable',
      playNatural: async () => {
        stages.push('play');
        return {outcome: 'ended'};
      },
      speakDevice: async () => ({outcome: 'ended'}),
      playTone: async () => {
        toneCount += 1;
        stages.push('tone');
      },
      waitForResume: async () => {},
      onState: () => {},
      onPlayCompleted: (n) => completed.push(n),
    }
  );

  assert.deepEqual(stages, ['play', 'tone', 'play']);
  assert.equal(toneCount, 1);
  assert.deepEqual(completed, [1, 2]);
  assert.equal(finished, true);
});

test('describeDeviceSpeechError and formatAudioFailureDetails produce clean, deduplicated stage reasons', () => {
  assert.equal(describeDeviceSpeechError('language-unavailable', 'es'), 'no Spanish voice found on this device');
  assert.equal(describeDeviceSpeechError('voice-unavailable', 'pt'), 'no Portuguese voice found on this device');
  assert.equal(describeDeviceSpeechError('not-allowed', 'es'), 'playback blocked by the browser');
  assert.equal(describeDeviceSpeechError('network', 'es'), 'device voice unavailable offline or behind VPN');
  assert.equal(
    formatAudioFailureDetails('natural voice unavailable', 'no Spanish voice found on this device'),
    'natural voice unavailable; no Spanish voice found on this device'
  );
  assert.equal(
    formatAudioFailureDetails('playback blocked by the browser', 'playback blocked by the browser'),
    'playback blocked by the browser'
  );
});

test('runPassageAudioPlayback plays bounded real-audio clips twice with tone and zero TTS calls in Test-like mode', async () => {
  const stages: string[] = [];
  const completed: number[] = [];
  const updates: Array<Partial<PassageAudioStateUpdate>> = [];
  let fetchNaturalCalls = 0;
  let speakDeviceCalls = 0;
  let finished = false;

  await runPassageAudioPlayback(
    {
      passageId: 'real-broadcast-1',
      text: 'Transcripción verificada de la emisora pública.',
      language: 'es',
      dialect: 'mexican',
      times: 2,
      tone: true,
      natural: true,
      baseDone: 0,
      audioClip: {
        url: '/api/dlpt/audio/real-broadcast-1',
        startSec: 4,
        endSec: 64,
        origin: 'broadcast_audio',
      },
      onFinished: () => {
        finished = true;
      },
    },
    {
      alive: () => true,
      isNaturalAvailable: () => true,
      isOnline: () => true,
      hasDeviceVoice: true,
      fetchNatural: async () => {
        fetchNaturalCalls += 1;
        return 'blob:unused';
      },
      describeFetchError: () => 'unused',
      playNatural: async () => ({outcome: 'ended'}),
      playAudioClip: async (clip, onProgress) => {
        stages.push(`clip:${clip.url}:${clip.startSec}-${clip.endSec}`);
        onProgress(12, 60);
        return {outcome: 'ended'};
      },
      speakDevice: async () => {
        speakDeviceCalls += 1;
        return {outcome: 'ended'};
      },
      playTone: async () => {
        stages.push('tone');
      },
      waitForResume: async () => {},
      onState: (patch) => updates.push(patch),
      onPlayCompleted: (n) => completed.push(n),
    }
  );

  assert.equal(fetchNaturalCalls, 0);
  assert.equal(speakDeviceCalls, 0);
  assert.deepEqual(stages, [
    'clip:/api/dlpt/audio/real-broadcast-1:4-64',
    'tone',
    'clip:/api/dlpt/audio/real-broadcast-1:4-64',
  ]);
  assert.deepEqual(completed, [1, 2]);
  assert.equal(finished, true);
  assert.ok(updates.some((u) => u.voice === 'real' && u.elapsedSec === 12 && u.durationSec === 60));
});

test('runPassageAudioPlayback reports honest error without faking TTS when a real audio clip fails', async () => {
  const updates: Array<Partial<PassageAudioStateUpdate>> = [];
  let speakDeviceCalls = 0;

  await runPassageAudioPlayback(
    {
      passageId: 'real-broken-1',
      text: 'Transcripción verificada.',
      language: 'es',
      dialect: 'mexican',
      times: 1,
      tone: false,
      natural: true,
      baseDone: 0,
      audioClip: {
        url: '/api/dlpt/audio/real-broken-1',
        startSec: 0,
        endSec: 45,
        origin: 'unit_bank_audio',
      },
    },
    {
      alive: () => true,
      isNaturalAvailable: () => true,
      isOnline: () => true,
      hasDeviceVoice: true,
      fetchNatural: async () => 'blob:unused',
      describeFetchError: () => 'unused',
      playNatural: async () => ({outcome: 'ended'}),
      playAudioClip: async () => ({outcome: 'error', detail: 'network error loading audio'}),
      speakDevice: async () => {
        speakDeviceCalls += 1;
        return {outcome: 'ended'};
      },
      playTone: async () => {},
      waitForResume: async () => {},
      onState: (patch) => updates.push(patch),
      onPlayCompleted: () => {},
    }
  );

  assert.equal(speakDeviceCalls, 0);
  const last = updates.at(-1);
  assert.equal(last?.status, 'error');
  assert.equal(last?.voice, 'real');
  assert.equal(last?.errorDetails, 'network error loading audio');
});

