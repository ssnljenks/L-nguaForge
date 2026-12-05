import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test, {after} from 'node:test';
import express from 'express';
import {jsonErrorHandler} from './app.ts';
import {
  type AudioLibraryClip,
  defaultAudioLibraryDir,
  loadAudioLibrary,
  loadAudioSources,
  LocalAudioStore,
  nasaSafeQuestion,
  preparedLevels,
  readManifestClips,
  validateClip,
} from './audioLibrary.ts';
import {BriefService} from './briefService.ts';
import {DlptService, NOT_PREPARED_FOR_LEVEL_MESSAGE} from './dlptService.ts';
import {FIXTURES_DIR} from './fakeGemini.ts';
import type {GenerateStructured} from './gemini.ts';
import {registerDlptRoutes} from './routes/dlpt.ts';
import {createRoleplayTokenSealer} from './roleplayToken.ts';

console.error = () => {};

const FIXTURE_LIBRARY = path.join(FIXTURES_DIR, 'audio-library');
const fixtureSources = loadAudioSources(FIXTURE_LIBRARY);
const fixtureClips = readManifestClips(path.join(FIXTURE_LIBRARY, 'manifest.json')) as AudioLibraryClip[];
const approvedEs = () => structuredClone(fixtureClips.find((c) => c.id === 'e2e-lib-es-3')!);

/** A model that fails the test if it is ever called: library clips never reach Gemini. */
const noGemini: GenerateStructured = async () => {
  throw new Error('Gemini must not be called for a reviewed library clip');
};

/** Copies the fixture library to a temp folder so a test can change it. */
function tempLibrary(mutate?: (clips: AudioLibraryClip[]) => AudioLibraryClip[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-audio-lib-'));
  fs.cpSync(FIXTURE_LIBRARY, dir, {recursive: true});
  if (mutate) {
    const clips = mutate(structuredClone(fixtureClips));
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({version: 1, clips}));
  }
  return dir;
}

const reasonsFor = (raw: unknown, audioBaseDir?: string) => {
  const result = validateClip(raw, {sources: fixtureSources, requireApproved: true, audioBaseDir});
  return result.ok ? [] : result.reasons;
};

test('fixture library: only approved clips from verified sources load; the rest are refused with reasons', () => {
  const {clips, skipped} = loadAudioLibrary(FIXTURE_LIBRARY);
  assert.deepEqual(
    clips.map((c) => c.id),
    ['e2e-lib-es-3', 'e2e-lib-pt-2p']
  );
  const reasons = Object.fromEntries(skipped.map((s) => [s.id, s.reasons.join('; ')]));
  assert.match(reasons['e2e-lib-es-pending'], /not approved/);
  assert.match(reasons['e2e-lib-es-excluded'], /excluded, not verified/);
  assert.match(reasons['e2e-lib-es-music'], /requires music removed/);
  // The registry, not the clip, names the source.
  assert.equal(clips[0].sourceName, 'E2E fixture recordings');
  assert.deepEqual(preparedLevels(clips[0]), ['3']);
});

test('manifest validation: every license, review and passage rule is enforced', () => {
  assert.deepEqual(reasonsFor(approvedEs(), FIXTURE_LIBRARY), []);

  const bad = (change: (c: AudioLibraryClip) => void) => {
    const clip = approvedEs();
    change(clip);
    return reasonsFor(clip, FIXTURE_LIBRARY).join('; ');
  };
  assert.match(
    bad((c) => (c.sourceId = 'no-such-source')),
    /unknown source/
  );
  assert.match(
    bad((c) => (c.sourceUrl = 'https://elsewhere.test/clip')),
    /not one of e2e-fixture-open's hosts/
  );
  assert.match(
    bad((c) => (c.licenseName = 'Something else')),
    /does not match the registry/
  );
  assert.match(
    bad((c) => (c.attribution = '')),
    /missing attribution/
  );
  assert.match(
    bad((c) => (c.durationSec = 600)),
    /durationSec/
  );
  assert.match(
    bad((c) => (c.transcript = 'Demasiado corto.')),
    /transcript must be/
  );
  assert.match(
    bad((c) => (c.audioFile = '../manifest.json')),
    /plain file name/
  );
  assert.match(
    bad((c) => (c.audioFile = 'missing.wav')),
    /audio file missing/
  );
  assert.match(
    bad((c) => (c.review = {...c.review!, levelChecked: false})),
    /without transcript, level and question checks/
  );
  assert.match(
    bad((c) => delete c.review),
    /approved without reviewer/
  );
  assert.match(
    bad((c) => (c.questions = {})),
    /no questions/
  );
  // The passage is the transcript: a question whose evidence is not word for word in it is refused.
  assert.match(
    bad((c) => (c.questions['3']![0].sourceQuote = 'una frase que nadie dijo en la grabación')),
    /not word for word/
  );
  assert.match(
    bad((c) => (c.questions['3']![0].correctIndex = 2)),
    /choices disagree/
  );
  assert.match(
    bad((c) => ((c.questions as Record<string, unknown>)['4'] = c.questions['3'])),
    /not a practice level/
  );
});

test('license conditions: music, branding and the NASA wording rule', () => {
  const music = (over: Partial<AudioLibraryClip['processing']>, stem?: string) => {
    const clip = approvedEs();
    clip.sourceId = 'e2e-fixture-music';
    clip.licenseName = fixtureSources.get('e2e-fixture-music')!.licenseName;
    clip.processing = {...clip.processing, ...over};
    if (stem) clip.questions['3']![0].question = stem;
    return reasonsFor(clip).join('; ');
  };
  assert.match(music({}), /requires music removed/);
  assert.equal(music({musicRemoved: true, brandingRemoved: true}), '');
  assert.match(
    music({musicRemoved: true, brandingRemoved: true}, 'According to NASA, what is the archive for?'),
    /forbids in AI-written text/
  );

  const q = approvedEs().questions['3']![0];
  assert.equal(nasaSafeQuestion(q), true);
  assert.equal(nasaSafeQuestion({...q, options: ['NASA says so', ...q.options.slice(1)]}), false);
  assert.equal(nasaSafeQuestion({...q, question: 'What does the nasal sound suggest?'}), true);
});

test('the real registry matches docs/audio-licenses.md, and the live manifest holds only valid approved clips', () => {
  const sources = loadAudioSources(defaultAudioLibraryDir());
  const status = Object.fromEntries([...sources.values()].map((s) => [s.id, s.status]));
  assert.deepEqual(status, {
    'coerll-spe': 'verified',
    'nasa-universo-curioso': 'verified_conditional',
    'radio-senado': 'verified_conditional',
    'radio-camara': 'verified_conditional',
    'coerll-conversa-brasileira': 'verified',
    'coerll-pce': 'verified',
    'coerll-ta-falado': 'verified',
    'coerll-lingua-da-gente': 'verified',
    'coerll-clicabrasil': 'excluded',
  });
  assert.deepEqual(sources.get('nasa-universo-curioso')!.conditions.forbiddenQuestionTerms, ['NASA']);
  assert.equal(sources.get('nasa-universo-curioso')!.conditions.removeMusic, true);
  assert.equal(sources.get('radio-senado')!.conditions.nonCommercial, true);
  assert.equal(sources.get('radio-camara')!.conditions.keepJinglesUnmodified, true);

  const live = readManifestClips(path.join(defaultAudioLibraryDir(), 'manifest.json'));
  const {clips, skipped} = loadAudioLibrary(defaultAudioLibraryDir());
  assert.equal(skipped.length, 0, JSON.stringify(skipped));
  assert.equal(clips.length, live.length);
});

test('local store: files never resolve outside the audio folder', async () => {
  const dir = tempLibrary();
  const store = new LocalAudioStore(dir);
  assert.equal(store.has('lib-es-3.wav'), true);
  const {buffer, mimeType} = await store.read('lib-es-3.wav');
  assert.ok(buffer.length > 1000);
  assert.match(mimeType, /audio\/(wav|x-wav|wave)/);
  for (const name of ['../manifest.json', '/etc/passwd', 'missing.wav', 'notes.txt']) {
    assert.equal(store.has(name), false, name);
  }
  fs.writeFileSync(path.join(os.tmpdir(), 'lf-outside.wav'), Buffer.alloc(2048));
  fs.symlinkSync(path.join(os.tmpdir(), 'lf-outside.wav'), path.join(dir, 'audio', 'escape.wav'));
  assert.equal(store.has('escape.wav'), false);
  await assert.rejects(store.read('escape.wav'));
});

test('library clips are DLPT Listening only: never in the Brief feed or reading, first in the listening pool', () => {
  const briefs = new BriefService({fetchImpl: async () => new Response('', {status: 500})});
  briefs.useAudioLibrary(FIXTURE_LIBRARY);
  assert.equal(briefs.audioLibrarySize(), 2);
  const feed = briefs.getFeed({language: 'es', mediaType: 'all', topic: 'all'} as never);
  assert.ok(!feed.items.some((i) => i.id.startsWith('e2e-lib-')));
  assert.equal(briefs.getItemById('e2e-lib-es-3'), undefined, 'other tabs cannot open a library clip');
  assert.ok(briefs.getDlptItem('e2e-lib-es-3'));

  const listening = briefs.getDlptPool({language: 'es', skill: 'listening', level: '3'});
  assert.equal(listening.items[0].id, 'e2e-lib-es-3');
  const reading = briefs.getDlptPool({language: 'es', skill: 'reading', level: '3'});
  assert.ok(!reading.items.some((i) => i.id.startsWith('e2e-lib-')));

  const poolItem = briefs.toDlptPoolItem(briefs.getDlptItem('e2e-lib-es-3')!);
  assert.equal(poolItem.sourceKind, 'audio_library');
  assert.equal(poolItem.audioOrigin, 'library_audio');
  assert.deepEqual(poolItem.preparedLevels, ['3']);
  assert.match(poolItem.attribution ?? '', /CC BY 4\.0/);
  assert.ok(!('libraryAudioFile' in poolItem) && !('transcript' in poolItem));
});

test('serving: approved questions and the verbatim transcript, with no Gemini call; other levels are refused', async () => {
  const briefs = new BriefService({fetchImpl: async () => new Response('', {status: 500})});
  briefs.useAudioLibrary(FIXTURE_LIBRARY);
  const dlpt = new DlptService(briefs);
  const clip = briefs.getDlptItem('e2e-lib-es-3')!;

  const prepared = await dlpt.preparePool({
    language: 'es',
    skill: 'listening',
    level: '3',
    audioPreference: 'real_only',
  });
  assert.deepEqual(
    prepared.items.map((i) => i.id),
    ['e2e-lib-es-3']
  );
  const atTwo = await dlpt.preparePool({language: 'es', skill: 'listening', level: '2', audioPreference: 'real_only'});
  assert.deepEqual(atTwo.items, [], 'a clip without approved questions at this level is not offered');

  const payload = await dlpt.buildPassage(clip, 'listening', '3', noGemini);
  assert.equal(payload.passage.text, approvedEs().transcript);
  assert.equal(payload.passage.passageSource, 'transcript');
  assert.equal(payload.passage.sourceKind, 'audio_library');
  assert.match(payload.passage.attribution ?? '', /Test audio/);
  assert.equal(payload.passage.licenseName, 'CC BY 4.0');
  assert.deepEqual(payload.passage.audioClip, {
    url: '/api/dlpt/audio/e2e-lib-es-3',
    startSec: 0,
    endSec: 2,
    origin: 'library_audio',
    durationSec: 2,
  });
  assert.deepEqual(
    payload.questions.map((q) => q.id),
    ['q-e2e-lib-es-3-3-1', 'q-e2e-lib-es-3-3-2']
  );

  await assert.rejects(dlpt.buildPassage(clip, 'listening', '2', noGemini), {
    status: 422,
    message: NOT_PREPARED_FOR_LEVEL_MESSAGE,
  });
  await assert.rejects(dlpt.buildPassage(clip, 'reading', '3', noGemini), {status: 422});
});

const servers: http.Server[] = [];
after(() => servers.forEach((s) => s.close()));

test('routes: library passage and audio (with Range), never for reading or unknown ids', async () => {
  const briefs = new BriefService({fetchImpl: async () => new Response('', {status: 500})});
  briefs.useAudioLibrary(FIXTURE_LIBRARY);
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerDlptRoutes(router, {generate: noGemini, roleplayTokens: createRoleplayTokenSealer(['x'])}, briefs);
  app.use('/api', router);
  app.use(jsonErrorHandler);
  const server = http.createServer(app);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const pool = (await (
    await fetch(`${base}/dlpt/pool?language=pt&skill=listening&level=2%2B&audioPreference=real_only`)
  ).json()) as {items: Array<Record<string, unknown>>; realAudioCount: number};
  assert.deepEqual(
    pool.items.map((i) => i.id),
    ['e2e-lib-pt-2p']
  );
  assert.equal(pool.realAudioCount, 1);

  const post = (body: unknown) =>
    fetch(`${base}/dlpt/passage`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify(body),
    });
  const ok = await post({id: 'e2e-lib-pt-2p', skill: 'listening', level: '2+'});
  assert.equal(ok.status, 200);
  const payload = (await ok.json()) as {passage: {text: string}; questions: unknown[]};
  assert.match(payload.passage.text, /^Olha, a feira do bairro/);
  assert.equal(payload.questions.length, 2);
  assert.equal((await post({id: 'e2e-lib-pt-2p', skill: 'reading', level: '2+'})).status, 404);
  assert.equal((await post({id: 'e2e-lib-es-pending', skill: 'listening', level: '3'})).status, 404);

  const full = await fetch(`${base}/dlpt/audio/e2e-lib-pt-2p`);
  assert.equal(full.status, 200);
  const bytes = Buffer.from(await full.arrayBuffer());
  assert.deepEqual(bytes, fs.readFileSync(path.join(FIXTURE_LIBRARY, 'audio', 'lib-pt-2p.wav')));
  const part = await fetch(`${base}/dlpt/audio/e2e-lib-pt-2p`, {headers: {range: 'bytes=0-99'}});
  assert.equal(part.status, 206);
  assert.equal((await part.arrayBuffer()).byteLength, 100);
  assert.equal((await fetch(`${base}/dlpt/audio/e2e-lib-es-music`)).status, 404);
});
