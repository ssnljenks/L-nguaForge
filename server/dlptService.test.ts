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

  // Level-aware pool filtering excludes items too short for the requested level.
  svc.useFixtureItems([
    item({id: 'long-for-2'}),
    item({
      id: 'short-for-2',
      rawContent: 'El mercado abre hoy a las siete de la mañana con precios nuevos para todos los vecinos del barrio.',
      studyExcerpt:
        'El mercado abre hoy a las siete de la mañana con precios nuevos para todos los vecinos del barrio.',
    }),
  ]);
  const poolL1 = (await (await fetch(`${base}/dlpt/pool?language=es&level=1&skill=reading&count=3`)).json()) as {
    items: {id: string}[];
  };
  assert.ok(
    poolL1.items.some((i) => i.id === 'short-for-2'),
    '19 words is usable at level 1'
  );
  const poolL2 = (await (await fetch(`${base}/dlpt/pool?language=es&level=2&skill=reading&count=3`)).json()) as {
    items: {id: string}[];
  };
  assert.ok(
    !poolL2.items.some((i) => i.id === 'short-for-2'),
    '19 words is filtered out before building a level 2 set'
  );
  assert.ok(poolL2.items.some((i) => i.id === 'long-for-2'));
});

test('preparePool filters by level, pre-checks fetchable articles in parallel, and keeps reserves', async () => {
  const longArticle = Array.from({length: 6}, () => SENTENCE).join(' ');
  const fetcher = {
    fetchExcerpt: async (url: string) => {
      if (url.includes('good-article')) return {text: longArticle, words: longArticle.split(/\s+/).length};
      return null; // failed or blocked
    },
  };
  const svc = new BriefService({articleFetcher: fetcher as unknown as ArticleFetcher});
  svc.useFixtureItems([
    item({id: 'ready-1', publishedAt: '2026-11-30T10:00:00.000Z'}),
    item({
      id: 'too-short-no-fetch',
      rawContent:
        'Veinte palabras cortas que no alcanzan para nivel dos en una lectura de práctica del sistema de noticias locales hoy.',
      studyExcerpt:
        'Veinte palabras cortas que no alcanzan para nivel dos en una lectura de práctica del sistema de noticias locales hoy.',
    }),
    item({
      id: 'good-article',
      sourceUrl: 'https://news.test/good-article',
      rawContent: 'Resumen corto.',
      studyExcerpt: 'Resumen corto.',
      articleFetchAllowed: true,
    }),
    item({
      id: 'bad-article',
      sourceUrl: 'https://news.test/bad-article',
      rawContent: 'Resumen corto.',
      studyExcerpt: 'Resumen corto.',
      articleFetchAllowed: true,
    }),
  ]);
  const dlpt = new DlptService(svc);
  const pool = await dlpt.preparePool({language: 'es', level: '2', skill: 'reading', targetCount: 3});
  assert.equal(pool.practiceFallback, false);
  assert.deepEqual(
    pool.items.map((i) => i.id),
    ['ready-1', 'good-article']
  );
});

test('bad questions are discarded and regenerated once when quality checks drop too many items', async () => {
  const svc = new BriefService();
  svc.useFixtureItems([item({id: 'regen-1'})]);
  const dlpt = new DlptService(svc);
  let genCalls = 0;
  const model: GenerateStructured = async (req) => {
    if (req.emptyMessage === DLPT_VERIFY_EMPTY_MESSAGE) {
      return {answers: [1, 2, 3, 4].map((question) => ({question, answer: 'A', alsoDefensible: []}))};
    }
    genCalls += 1;
    const block = /<<<BEGIN SOURCE_PASSAGE \w+>>>\n([\s\S]*?)\n<<<END SOURCE_PASSAGE/.exec(req.contents)?.[1] ?? '';
    const quote = block.split(/\s+/).slice(0, 8).join(' ');
    if (genCalls === 1) {
      // First pass returns only 1 valid question + 1 ungrounded item (level 2 reading wants 2).
      return {
        questions: [
          {
            questionEnglish: 'According to the passage, what did the government announce?',
            questionType: 'main_idea',
            correctIndex: 0,
            sourceQuote: quote,
            choices: [
              {text: 'An expansion of public libraries', justification: 'Stated in the opening.', trapType: 'none'},
              {
                text: 'A closure of public libraries',
                justification: 'Opposite of the passage.',
                trapType: 'wrong_detail',
              },
              {text: 'A new metro line in town', justification: 'Not mentioned in text.', trapType: 'not_in_passage'},
              {text: 'A rise in municipal taxes', justification: 'Not mentioned in text.', trapType: 'not_in_passage'},
            ],
            targetVocabulary: [{term: 'bibliotecas', english: 'libraries'}],
          },
          {
            questionEnglish: 'Bad question with fake quote',
            questionType: 'detail',
            correctIndex: 0,
            sourceQuote: 'texto que nunca aparece en el pasaje',
            choices: [
              {text: 'Choice A text', justification: 'Not supported here.', trapType: 'none'},
              {text: 'Choice B text', justification: 'Not supported here.', trapType: 'not_in_passage'},
              {text: 'Choice C text', justification: 'Not supported here.', trapType: 'not_in_passage'},
              {text: 'Choice D text', justification: 'Not supported here.', trapType: 'not_in_passage'},
            ],
            targetVocabulary: [],
          },
        ],
      };
    }
    // Second pass fills the missing question without duplicating the first stem.
    assert.match(req.contents, /Do NOT repeat or paraphrase/);
    return {
      questions: [
        {
          questionEnglish: 'Where will the new library plan take place according to the report?',
          questionType: 'detail',
          correctIndex: 0,
          sourceQuote: quote,
          choices: [
            {text: 'In neighborhoods across the city', justification: 'Directly stated in text.', trapType: 'none'},
            {
              text: 'Only in rural farming villages',
              justification: 'Contradicts city neighborhoods.',
              trapType: 'wrong_detail',
            },
            {
              text: 'Inside university laboratories',
              justification: 'Not mentioned at all.',
              trapType: 'not_in_passage',
            },
            {
              text: 'In neighboring foreign capitals',
              justification: 'Not mentioned at all.',
              trapType: 'not_in_passage',
            },
          ],
          targetVocabulary: [{term: 'barrios', english: 'neighborhoods'}],
        },
      ],
    };
  };

  const payload = await dlpt.buildPassage(svc.getItemById('regen-1')!, 'reading', '2', model);
  assert.equal(genCalls, 2, 'regenerates once to recover missing questions');
  assert.equal(payload.questions.length, 2);
});

test('server logs per-step DLPT timings without logging passage content', async () => {
  const {setLogSink} = await import('./logger.ts');
  const lines: string[] = [];
  const restore = setLogSink((line) => lines.push(line));
  try {
    const svc = new BriefService();
    svc.useFixtureItems([item({id: 'timing-1', title: 'SECRET_TITLE_TOKEN'})]);
    const dlpt = new DlptService(svc);
    await dlpt.preparePool({language: 'es', level: '2', skill: 'reading', targetCount: 3});
    await dlpt.buildPassage(svc.getItemById('timing-1')!, 'reading', '2', questionModel());

    const events = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    const poolLog = events.find((e) => e.event === 'dlpt_pool');
    const passageLog = events.find((e) => e.event === 'dlpt_passage_timing');
    assert.ok(poolLog && typeof poolLog.totalMs === 'number');
    assert.ok(passageLog);
    assert.equal(passageLog.outcome, 'ok');
    assert.equal(typeof passageLog.sourceResolveMs, 'number');
    assert.equal(typeof passageLog.excerptMs, 'number');
    assert.equal(typeof passageLog.generateMs, 'number');
    assert.equal(typeof passageLog.deterministicCheckMs, 'number');
    assert.equal(typeof passageLog.verifyMs, 'number');
    assert.equal(typeof passageLog.totalMs, 'number');

    const joined = lines.join('\n');
    assert.ok(!joined.includes('bibliotecas públicas'), 'passage content must never appear in logs');
    assert.ok(!joined.includes('SECRET_TITLE_TOKEN'), 'passage title must never appear in logs');
  } finally {
    restore();
  }
});

test('Level 3 reading rejects 1-paragraph snippets, caps multi-paragraph passages at 3 nuance items, and guides prompt on nuance', async () => {
  const svc = new BriefService();
  const shortDigest = Array.from({length: 4}, () => SENTENCE).join(' ');
  const multiParaL3 = [
    Array.from({length: 6}, (_, i) => SENTENCE.replace('un plan', `la iniciativa ${i + 1}`)).join(' '),
    Array.from({length: 6}, (_, i) => SENTENCE.replace('un plan', `el debate ${i + 1}`)).join(' '),
    Array.from({length: 6}, (_, i) => SENTENCE.replace('un plan', `la evaluación ${i + 1}`)).join(' '),
  ].join('\n\n');
  svc.useFixtureItems([
    item({id: 'digest-l3', ilrLevel: '3', rawContent: shortDigest, studyExcerpt: shortDigest}),
    item({id: 'full-l3', ilrLevel: '3', rawContent: multiParaL3, studyExcerpt: multiParaL3}),
  ]);
  const dlpt = new DlptService(svc);

  // Pool preparation filters out the 60-word single-paragraph digest before a Level 3 set starts.
  const pool = await dlpt.preparePool({language: 'es', level: '3', skill: 'reading', targetCount: 3});
  assert.deepEqual(
    pool.items.map((i) => i.id),
    ['full-l3']
  );

  // Direct buildPassage also rejects the short single-paragraph digest at Level 3.
  await assert.rejects(
    () => dlpt.buildPassage(svc.getItemById('digest-l3')!, 'reading', '3', questionModel()),
    (err: Error & {status?: number}) => err.status === 422 && err.message === PASSAGE_TOO_SHORT_MESSAGE
  );

  // Multi-paragraph Level 3 reading passage gets <= 3 non-detail nuance/inference questions and includes nuance guidance.
  const prompts: StructuredPromptRequest[] = [];
  const level3Model: GenerateStructured = async (req) => {
    if (req.emptyMessage === DLPT_VERIFY_EMPTY_MESSAGE) {
      return {answers: [1, 2, 3, 4, 5].map((question) => ({question, answer: 'A', alsoDefensible: []}))};
    }
    prompts.push(req);
    const block = /<<<BEGIN SOURCE_PASSAGE \w+>>>\n([\s\S]*?)\n<<<END SOURCE_PASSAGE/.exec(req.contents)?.[1] ?? '';
    const quote = block.split(/\s+/).slice(0, 8).join(' ');
    const mk = (n: number, questionType: string, stem: string) => ({
      questionEnglish: stem,
      questionType,
      correctIndex: 0,
      sourceQuote: quote,
      choices: [
        {text: `Nuanced interpretation ${n}`, justification: 'Supported by the passage.', trapType: 'none'},
        {text: `Literal misreading ${n}`, justification: 'Too literal.', trapType: 'wrong_detail'},
        {text: `Unsupported claim ${n}`, justification: 'Not in text.', trapType: 'not_in_passage'},
        {text: `Overstated conclusion ${n}`, justification: 'Goes too far.', trapType: 'over_inference'},
      ],
      targetVocabulary: [{term: 'bibliotecas', english: 'libraries'}],
    });
    return {
      questions: [
        mk(1, 'detail', 'According to the passage, what happened?'), // must be rejected at Level 3
        mk(2, 'inference', 'What does the author imply about the neighborhood program?'),
        mk(3, 'speaker_attitude', 'What is the writer’s overall tone toward the official announcement?'),
        mk(4, 'main_idea', 'What is the central point of the passage as a whole?'),
        mk(5, 'vocabulary_in_context', 'In the passage, "bibliotecas" refers to'),
      ],
    };
  };

  const payload = await dlpt.buildPassage(svc.getItemById('full-l3')!, 'reading', '3', level3Model);
  assert.ok(payload.passage.text.includes('\n\n'), 'multi-paragraph structure preserved');
  assert.equal(payload.questions.length, 3, 'Level 3 reading capped at 3 questions (never 4)');
  assert.ok(
    payload.questions.every((q) => q.questionType !== 'detail'),
    'literal detail items are rejected at Level 3'
  );
  assert.match(prompts[0].contents, /NUANCE, IMPLICIT MEANING/i);
});

test('uses MODELS.standard (gemini-3.8-flash), caps a passage at 3 Gemini calls, and prefers verified items', async () => {
  const {MODELS} = await import('./config.ts');
  const svc = new BriefService();
  svc.useFixtureItems([item({id: 'cap-test', ilrLevel: '2'})]);
  const dlpt = new DlptService(svc);

  // Case 1: pass 1 passes deterministic checks (>= count=2), verify drops 1, regen runs as call 3; no 4th call!
  const modelsUsed: string[] = [];
  let totalGeminiCalls = 0;
  let verifyCalls = 0;
  let genCalls = 0;
  const capModel: GenerateStructured = async (req) => {
    totalGeminiCalls += 1;
    modelsUsed.push(req.model);
    if (req.emptyMessage === DLPT_VERIFY_EMPTY_MESSAGE) {
      verifyCalls += 1;
      // Keep only question 1 (type: inference), reject question 2 so regen is triggered within the 3-call cap.
      return {
        answers: [
          {question: 1, answer: 'A', alsoDefensible: []},
          {question: 2, answer: 'B', alsoDefensible: []},
        ],
      };
    }
    genCalls += 1;
    const block = /<<<BEGIN SOURCE_PASSAGE \w+>>>\n([\s\S]*?)\n<<<END SOURCE_PASSAGE/.exec(req.contents)?.[1] ?? '';
    const quote = block.split(/\s+/).slice(0, 8).join(' ');
    const makeItem = (n: number, qType: string, stem: string) => ({
      questionEnglish: stem,
      questionType: qType,
      correctIndex: 0,
      sourceQuote: quote,
      choices: [
        {text: `Verified answer concept ${n}`, justification: 'Supported directly.', trapType: 'none'},
        {text: `Unmentioned district plan ${n}`, justification: 'Not in passage.', trapType: 'not_in_passage'},
        {text: `Different budget target ${n}`, justification: 'Wrong detail.', trapType: 'wrong_detail'},
        {text: `Unsupported claim about schools ${n}`, justification: 'Not in passage.', trapType: 'not_in_passage'},
      ],
      targetVocabulary: [{term: 'bibliotecas', english: 'libraries'}],
    });
    if (genCalls === 1) {
      return {
        questions: [
          makeItem(1, 'inference', 'What does the passage imply about city libraries?'),
          makeItem(2, 'main_idea', 'What is the main focus of the municipal announcement?'),
        ],
      };
    }
    return {
      questions: [
        makeItem(3, 'detail', 'Where will the new plan be implemented across town?'),
        makeItem(4, 'inference', 'What can be concluded about public access to books?'),
      ],
    };
  };

  const res = await dlpt.buildPassage(svc.getItemById('cap-test')!, 'reading', '2', capModel);
  assert.equal(totalGeminiCalls, 3, 'never exceeds 3 Gemini calls per passage');
  assert.equal(verifyCalls, 1, 'does not make a 4th verify call after regen when 2 calls were already spent');
  assert.equal(genCalls, 2);
  assert.equal(modelsUsed[0], MODELS.standard, 'initial question generation uses gemini-3.8-flash');
  assert.equal(modelsUsed[2], MODELS.standard, 'regeneration uses gemini-3.8-flash');
  assert.equal(res.questions.length, 2);
  // Verified item from pass 1 must always be kept ahead of unverified regen fill items.
  assert.equal(res.questions[0].question, 'What does the passage imply about city libraries?');

  // Case 2: deterministic shortfall on pass 1 regenerates BEFORE verifyAnswers so all items verify in 3 calls.
  const svc2 = new BriefService();
  svc2.useFixtureItems([item({id: 'det-short', ilrLevel: '2'})]);
  const dlpt2 = new DlptService(svc2);
  const callOrder: string[] = [];
  let gen2 = 0;
  const detShortModel: GenerateStructured = async (req) => {
    if (req.emptyMessage === DLPT_VERIFY_EMPTY_MESSAGE) {
      callOrder.push('verify');
      return {answers: [1, 2, 3].map((question) => ({question, answer: 'A', alsoDefensible: []}))};
    }
    gen2 += 1;
    callOrder.push(`gen${gen2}`);
    assert.equal(req.model, MODELS.standard);
    const block = /<<<BEGIN SOURCE_PASSAGE \w+>>>\n([\s\S]*?)\n<<<END SOURCE_PASSAGE/.exec(req.contents)?.[1] ?? '';
    const quote = block.split(/\s+/).slice(0, 8).join(' ');
    const mk = (id: number, stem: string, qQuote = quote) => ({
      questionEnglish: stem,
      questionType: id === 1 ? 'main_idea' : 'detail',
      correctIndex: 0,
      sourceQuote: qQuote,
      choices: [
        {text: `Plan choice alpha ${id}`, justification: 'Stated clearly.', trapType: 'none'},
        {text: `Unrelated transit policy ${id}`, justification: 'Not mentioned.', trapType: 'not_in_passage'},
        {text: `Hospital privatization effort ${id}`, justification: 'Not mentioned.', trapType: 'not_in_passage'},
        {text: `Foreign trade tariff rule ${id}`, justification: 'Not mentioned.', trapType: 'not_in_passage'},
      ],
      targetVocabulary: [{term: 'bibliotecas', english: 'libraries'}],
    });
    if (gen2 === 1) {
      return {
        questions: [
          mk(1, 'What is the main focus of the report?'),
          mk(2, 'Broken quote question', 'palabras totalmente inventadas fuera del texto'),
        ],
      };
    }
    return {questions: [mk(3, 'According to the report, what does the government announce?')]};
  };

  const res2 = await dlpt2.buildPassage(svc2.getItemById('det-short')!, 'reading', '2', detShortModel);
  assert.deepEqual(
    callOrder,
    ['gen1', 'gen2', 'verify'],
    'regenerates before verify so total stays at 3 verified calls'
  );
  assert.equal(res2.questions.length, 2);
});

test('DlptService.buildPassage forwards author and CC BY 3.0 license attribution onto the passage payload', async () => {
  const svc = new BriefService();
  svc.useFixtureItems([
    item({
      id: 'gv-attr',
      sourceName: 'Global Voices en Español',
      author: 'Laura Vidal',
      licenseName: 'CC BY 3.0',
      licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
    }),
  ]);
  const dlpt = new DlptService(svc);
  const built = await dlpt.buildPassage(svc.getItemById('gv-attr')!, 'reading', '2', questionModel());
  assert.equal(built.passage.author, 'Laura Vidal');
  assert.equal(built.passage.licenseName, 'CC BY 3.0');
  assert.equal(built.passage.licenseUrl, 'https://creativecommons.org/licenses/by/3.0/');
});

test('real audio is never transcribed while a learner waits: only recordings with a prepared transcript are served', async () => {
  const briefs = new BriefService({fetchImpl: async () => new Response('', {status: 500})});
  const unprepared = item({
    id: 'broadcast-unprepared',
    mediaType: 'audio',
    audioUrl: 'https://radio.test/episode-1.mp3',
    audioOrigin: 'broadcast_audio',
    rawContent: undefined,
    studyExcerpt: undefined,
    transcript: undefined,
  });
  const prepared = item({
    id: 'broadcast-prepared',
    mediaType: 'audio',
    audioUrl: 'https://radio.test/episode-2.mp3',
    audioOrigin: 'broadcast_audio',
    rawContent: undefined,
    studyExcerpt: RSS_TEXT,
    transcript: RSS_TEXT,
    audioClipStartSec: 3,
    audioClipEndSec: 61,
  });
  briefs.useFixtureItems([unprepared, prepared]);
  assert.equal(briefs.isRealAudioCandidate(unprepared), false);
  assert.equal(briefs.isRealAudioCandidate(prepared), true);

  const pool = briefs.getDlptPool({language: 'es', skill: 'listening', level: '2', audioPreference: 'real_only'});
  assert.deepEqual(
    pool.items.map((i) => i.id),
    ['broadcast-prepared']
  );

  // Building the prepared passage makes only question-writing calls: no audio is fetched and nothing is transcribed.
  const prompts: StructuredPromptRequest[] = [];
  const payload = await new DlptService(briefs).buildPassage(prepared, 'listening', '2', questionModel(prompts));
  assert.equal(payload.passage.passageSource, 'transcript');
  assert.equal(payload.passage.audioClip?.startSec, 3);
  assert.equal(payload.passage.audioClip?.endSec, 61);
  assert.ok(prompts.length >= 1);
  assert.ok(prompts.every((p) => typeof p.contents === 'string'));
});
