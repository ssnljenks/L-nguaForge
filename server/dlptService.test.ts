import assert from 'node:assert/strict';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import test, {after} from 'node:test';
import express from 'express';
import {jsonErrorHandler} from './app.ts';
import {ArticleFetcher} from './articleFetch.ts';
import {BriefService, type StoredBriefItem} from './briefService.ts';
import {DlptService, NO_VALID_QUESTIONS_MESSAGE, PASSAGE_TOO_SHORT_MESSAGE} from './dlptService.ts';
import {DLPT_VERIFY_EMPTY_MESSAGE} from './dlptQuality.ts';
import type {GenerateStructured, StructuredPromptRequest} from './gemini.ts';
import {registerDlptRoutes} from './routes/dlpt.ts';
import {createRoleplayTokenSealer} from './roleplayToken.ts';

console.error = () => {};

const SENTENCE = 'El gobierno anunció un plan para ampliar las bibliotecas públicas en los barrios de la ciudad.';
const RSS_TEXT = Array.from({length: 12}, (_, i) => SENTENCE.replace('un plan', `el plan número ${i + 1}`)).join(' ');

function item(over: Partial<StoredBriefItem>): StoredBriefItem {
  return {
    id: 'news-1',
    title: 'Bibliotecas',
    sourceName: 'Diario Test',
    sourceUrl: 'https://news.test/a1',
    mediaType: 'text',
    language: 'es',
    dialectId: 'neutral_latam',
    publishedAt: '2026-11-30T10:00:00.000Z',
    ilrLevel: '2',
    topic: 'society',
    orientationLine: 'This passage is from a news report.',
    summary: 's',
    matchingDomains: [],
    estimatedMinutes: 1,
    lengthLabel: '~200 words',
    sourceKind: 'feed',
    rawContent: RSS_TEXT,
    studyExcerpt: RSS_TEXT,
    ...over,
  };
}

/** A model that writes valid items quoting the passage, plus one bad item and an invented passage. */
function questionModel(prompts: StructuredPromptRequest[] = []): GenerateStructured {
  return async (req) => {
    if (req.emptyMessage === DLPT_VERIFY_EMPTY_MESSAGE) {
      return {answers: [1, 2, 3, 4, 5].map((question) => ({question, answer: 'A', alsoDefensible: []}))};
    }
    prompts.push(req);
    const block = /<<<BEGIN SOURCE_PASSAGE \w+>>>\n([\s\S]*?)\n<<<END SOURCE_PASSAGE/.exec(req.contents)?.[1] ?? '';
    const quote = block.split(/\s+/).slice(0, 8).join(' ');
    const good = (n: number) => ({
      questionEnglish: `According to the passage, what does the government plan ${n}?`,
      questionType: 'detail',
      correctIndex: 0,
      sourceQuote: quote,
      choices: [
        {text: `To expand public libraries ${n}`, justification: 'The passage says so directly.', trapType: 'none'},
        {text: `To close schools ${n}`, justification: 'The passage never mentions this.', trapType: 'not_in_passage'},
        {text: `To build roads ${n}`, justification: 'Not in the passage at all here.', trapType: 'not_in_passage'},
        {text: `To raise taxes ${n}`, justification: 'Taxes are not discussed anywhere.', trapType: 'not_in_passage'},
      ],
      targetVocabulary: [{term: 'bibliotecas', english: 'libraries'}],
    });
    return {
      passage: 'TEXTO INVENTADO POR EL MODELO',
      questions: [
        {...good(0), sourceQuote: 'una frase que no aparece en ninguna parte del texto'},
        good(1),
        good(2),
        good(3),
      ],
    };
  };
}

test('the pool is real RSS text items; practice passages only when no real passage exists', () => {
  const svc = new BriefService();
  svc.useFixtureItems([
    item({id: 'real-1'}),
    item({id: 'real-short', rawContent: 'Muy corto.', studyExcerpt: 'Muy corto.'}),
    item({id: 'real-short-fetch', rawContent: 'Muy corto.', studyExcerpt: 'Muy corto.', articleFetchAllowed: true}),
    item({id: 'audio-1', mediaType: 'audio', transcript: RSS_TEXT}),
    item({id: 'pt-1', language: 'pt'}),
  ]);
  const es = svc.getDlptPool({language: 'es'});
  assert.equal(es.practiceFallback, false);
  assert.deepEqual(es.items.map((i) => i.id).sort(), ['real-1', 'real-short-fetch']);
  assert.ok(es.items.every((i) => i.sourceKind !== 'practice'));
  assert.deepEqual(
    svc.getDlptPool({language: 'es', topic: 'economy'}).items.filter((i) => i.sourceKind !== 'practice'),
    []
  );

  const empty = new BriefService();
  empty.useFixtureItems([]);
  const fallback = empty.getDlptPool({language: 'pt'});
  assert.equal(fallback.practiceFallback, true);
  assert.ok(fallback.items.length > 0);
  assert.ok(fallback.items.every((i) => i.sourceKind === 'practice'));
});

test('a passage is a verbatim opening of the source text; the model only writes questions; bad ones are dropped', async () => {
  const svc = new BriefService();
  svc.useFixtureItems([item({})]);
  const dlpt = new DlptService(svc);
  const prompts: StructuredPromptRequest[] = [];
  const payload = await dlpt.buildPassage(svc.getItemById('news-1')!, 'reading', '2', questionModel(prompts));
  assert.ok(RSS_TEXT.startsWith(payload.passage.text), 'excerpt is an unmodified prefix of the RSS text');
  assert.ok(!payload.passage.text.includes('INVENTADO'));
  assert.ok(payload.passage.words < RSS_TEXT.split(/\s+/).length);
  assert.equal(payload.passage.passageSource, 'rss');
  assert.equal(payload.passage.sourceName, 'Diario Test');
  assert.equal(payload.passage.sourceUrl, 'https://news.test/a1');
  assert.equal(payload.passage.targetLevel, '2');
  assert.equal(payload.questions.length, 2, 'level 2 reading: 2 questions');
  assert.ok(
    payload.questions.every((q) => !q.sourceQuote?.includes('no aparece')),
    'the unsupported item is dropped'
  );
  assert.match(prompts[0].contents, /<<<BEGIN SOURCE_PASSAGE/);
  assert.doesNotMatch(prompts[0].contents, /googleSearch/i);

  // Cached: the same passage at the same level costs no second call.
  await dlpt.buildPassage(svc.getItemById('news-1')!, 'reading', '2', questionModel(prompts));
  assert.equal(prompts.length, 1);
  // A level 1 listening passage is shorter.
  const short = await dlpt.buildPassage(svc.getItemById('news-1')!, 'listening', '1', questionModel(prompts));
  assert.ok(short.passage.words < payload.passage.words);
  assert.equal(short.questions.length, 1);
});

test('too-short text and question sets that all fail validation are refused with a clear message', async () => {
  const svc = new BriefService();
  svc.useFixtureItems([item({id: 'tiny', rawContent: 'Hoy llueve.', studyExcerpt: 'Hoy llueve.'})]);
  const dlpt = new DlptService(svc);
  await assert.rejects(
    () => dlpt.buildPassage(svc.getItemById('tiny')!, 'reading', '2', questionModel()),
    (err: Error & {status?: number}) => err.status === 422 && err.message === PASSAGE_TOO_SHORT_MESSAGE
  );
  svc.useFixtureItems([item({id: 'ok'})]);
  await assert.rejects(
    () => dlpt.buildPassage(svc.getItemById('ok')!, 'reading', '2', async () => ({questions: [{junk: true}]})),
    (err: Error & {status?: number}) => err.status === 502 && err.message === NO_VALID_QUESTIONS_MESSAGE
  );
});

test('a short snippet uses the article’s opening paragraphs only where the source allows it', async () => {
  const article = Array.from({length: 6}, () => SENTENCE).join(' ');
  const fetcher = {fetchExcerpt: async () => ({text: article, words: article.split(/\s+/).length})};
  const svc = new BriefService({articleFetcher: fetcher as unknown as ArticleFetcher});
  svc.useFixtureItems([
    item({id: 'allowed', rawContent: 'Bibliotecas nuevas.', articleFetchAllowed: true}),
    item({id: 'not-allowed', rawContent: 'Bibliotecas nuevas.'}),
  ]);
  const allowed = await svc.resolveSourceText(svc.getItemById('allowed')!);
  assert.deepEqual(allowed, {text: article, source: 'article'});
  const notAllowed = await svc.resolveSourceText(svc.getItemById('not-allowed')!);
  assert.deepEqual(notAllowed, {text: 'Bibliotecas nuevas.', source: 'rss'});
});

const servers: http.Server[] = [];
after(() => servers.forEach((s) => s.close()));

test('routes: pool returns metadata only; passage validates input and returns text with questions', async () => {
  const svc = new BriefService();
  svc.useFixtureItems([item({}), item({id: 'audio-x', mediaType: 'audio', transcript: RSS_TEXT})]);
  const app = express();
  app.use(express.json());
  const router = express.Router();
  registerDlptRoutes(router, {generate: questionModel(), roleplayTokens: createRoleplayTokenSealer(['x'])}, svc);
  app.use('/api', router);
  app.use(jsonErrorHandler);
  const server = http.createServer(app);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const pool = (await (await fetch(`${base}/dlpt/pool?language=es`)).json()) as {items: Record<string, unknown>[]};
  assert.deepEqual(
    pool.items.map((i) => i.id),
    ['news-1']
  );
  assert.equal(pool.items[0].sourceUrl, 'https://news.test/a1');
  assert.ok(!('rawContent' in pool.items[0]) && !('text' in pool.items[0]), 'no text in the pool');

  const post = (body: unknown) =>
    fetch(`${base}/dlpt/passage`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify(body),
    });
  assert.equal((await post({id: 'news-1', skill: 'reading', level: '4'})).status, 400);
  assert.equal((await post({skill: 'reading', level: '2'})).status, 400);
  assert.equal((await post({id: 'nope', skill: 'reading', level: '2'})).status, 404);
  assert.equal((await post({id: 'audio-x', skill: 'listening', level: '2'})).status, 404);
  const ok = await post({id: 'news-1', skill: 'listening', level: '2+'});
  assert.equal(ok.status, 200);
  const payload = (await ok.json()) as {passage: {text: string}; questions: unknown[]};
  assert.ok(RSS_TEXT.startsWith(payload.passage.text));
  assert.ok(payload.questions.length > 0);
});
