import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {type AudioLibraryClip, loadAudioLibrary, readManifestClips} from '../server/audioLibrary.ts';
import {BriefService} from '../server/briefService.ts';
import {DLPT_VERIFY_EMPTY_MESSAGE} from '../server/dlptQuality.ts';
import {DlptService} from '../server/dlptService.ts';
import {FIXTURES_DIR} from '../server/fakeGemini.ts';
import type {GenerateStructured} from '../server/gemini.ts';
import {type IngestDeps, parseIngestArgs, probeDurationSec, runFfmpeg, runIngest} from './audio-ingest.ts';
import {applySheet, publishApproved} from './audio-review.ts';
import {clipWer, renderWerMarkdown, werReport} from './audio-wer.ts';
import {
  cleanOfficialTranscript,
  clipWordRange,
  estimateCost,
  ffmpegCutArgs,
  heuristicLevel,
  levelFeatures,
  matchOfficialTranscript,
  normalizeSegments,
  parseLevels,
  planClips,
  SpendCapError,
  SpendTracker,
  suggestLevel,
  type TimedSegment,
  wordErrorRate,
} from './audioIngestLib.ts';
import {parseReviewSheet, renderReviewSheet} from './audioReviewSheet.ts';

console.error = () => {};

const SENTENCES = [
  'La biblioteca del barrio abrió una sala nueva para los vecinos.',
  'Los jóvenes vienen por la tarde a estudiar y a usar las computadoras.',
  'La directora dice que el horario se amplió hasta las nueve de la noche.',
  'Muchos padres agradecen el espacio porque en casa no hay silencio.',
  'El ayuntamiento prometió más libros el año que viene, aunque sin fecha exacta.',
  'Algunos vecinos piden también talleres de lectura para los mayores.',
  'Por ahora, la sala se llena casi todos los días de la semana.',
  'Los bibliotecarios esperan que el presupuesto no se recorte otra vez.',
];

/** 4 seconds per sentence, with a music break and a jingle in the middle. */
function episodeSegments(): TimedSegment[] {
  const segs: TimedSegment[] = [{startSec: 0, endSec: 6, kind: 'jingle', text: ''}];
  let t = 6;
  SENTENCES.forEach((text, i) => {
    if (i === 4) {
      segs.push({startSec: t, endSec: t + 5, kind: 'music', text: ''});
      t += 5;
    }
    segs.push({startSec: t, endSec: t + 4, kind: 'speech', text, speaker: 'Host'});
    t += 4.2;
  });
  return segs;
}

test('segments: malformed entries are dropped and speech without words is not speech', () => {
  const segs = normalizeSegments(
    [
      {startSec: 5, endSec: 9, kind: 'speech', text: '  Hola   a todos. '},
      {startSec: 0, endSec: 5, kind: 'jingle', text: 'tan tan'},
      {startSec: 9, endSec: 8, kind: 'speech', text: 'backwards'},
      {startSec: 9, endSec: 10, kind: 'speech', text: ''},
      {startSec: 10, endSec: 12, kind: 'weird', text: 'x'},
      'nonsense',
    ],
    60
  );
  assert.deepEqual(
    segs.map((s) => [s.kind, s.text]),
    [
      ['jingle', ''],
      ['speech', 'Hola a todos.'],
      ['noise', ''],
      ['noise', ''],
    ]
  );
});

test('cutting: clips follow sentence boundaries, stay within the level length, and never cross music or jingles', () => {
  const segs = episodeSegments();
  const clips = planClips(segs, {language: 'es', targetLevel: '1+', removeMusic: true, maxClips: 5});
  const range = clipWordRange('1+', 'es');
  assert.ok(clips.length >= 2);
  for (const clip of clips) {
    assert.ok(clip.words >= range.min && clip.words <= range.max, `words ${clip.words}`);
    assert.equal(clip.text, clip.segments.map((s) => s.text).join(' '));
    // No music or jingle overlaps the cut.
    for (const s of segs.filter((x) => x.kind !== 'speech')) {
      assert.ok(
        clip.endSec <= s.startSec || clip.startSec >= s.endSec,
        `clip ${clip.startSec}-${clip.endSec} overlaps ${s.kind}`
      );
    }
  }
  // The music break splits the episode: no clip holds sentences from both sides of it.
  assert.ok(clips.every((c) => !(c.text.includes('silencio') && c.text.includes('ayuntamiento'))));
  assert.equal(planClips(segs, {language: 'es', targetLevel: '1+', removeMusic: true, maxClips: 1}).length, 1);
});

test('cutting: speech over music is skipped only when the license requires music removed', () => {
  const segs = episodeSegments().map((s) => (s.kind === 'speech' ? {...s, musicUnderSpeech: true} : s));
  assert.equal(planClips(segs, {language: 'es', targetLevel: '1', removeMusic: true, maxClips: 5}).length, 0);
  assert.ok(planClips(segs, {language: 'es', targetLevel: '1', removeMusic: false, maxClips: 5}).length > 0);
});

test('ffmpeg arguments: mono MP3, exact window, short fades', () => {
  const args = ffmpegCutArgs('in.m4v', 'out.mp3', 12.5, 72.25);
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4), ['-ss', '12.50', '-t', '59.75']);
  assert.ok(args.includes('-vn') && args.includes('-ac') && args.at(-1) === 'out.mp3');
  assert.match(args[args.indexOf('-af') + 1], /afade=t=in:d=0\.08,afade=t=out:st=59\.67:d=0\.08/);
});

test('official transcripts: cues and speaker labels removed; used only where they match the clip', () => {
  const official = `[Música Light and Bright Underscore, por David Harms]
HOST NOELIA GONZÁLEZ: Bienvenidos a otro episodio. Hoy hablamos del agua en la Luna.
DRA. ANA PÉREZ: Sí, Noelia. El hielo está en los cráteres que nunca reciben luz del sol.
[Música]`;
  assert.equal(
    cleanOfficialTranscript(official),
    'Bienvenidos a otro episodio. Hoy hablamos del agua en la Luna. Sí, Noelia. El hielo está en los cráteres que nunca reciben luz del sol.'
  );
  const machine = 'si noelia el hielo esta en los crateres que nunca reciben la luz del sol';
  const match = matchOfficialTranscript(machine, official);
  assert.ok(match);
  assert.equal(match.text.startsWith('Sí, Noelia.'), true);
  assert.ok(match.text.endsWith('sol.'));
  assert.ok(match.wer <= 0.2);
  assert.equal(matchOfficialTranscript('otra cosa completamente distinta que nadie dijo aquí', official), null);
});

test('word error rate ignores accents, case and punctuation', () => {
  assert.equal(wordErrorRate('¡Hola, María!', 'hola maria'), 0);
  assert.equal(wordErrorRate('uno dos tres cuatro', 'uno tres cuatro cinco'), 0.5);
  assert.equal(wordErrorRate('', ''), 0);
});

test('level estimate: denser, faster speech rates higher; disagreement is flagged for the reviewer', () => {
  const easy = levelFeatures('Hola. Me llamo Ana. Vivo en Lima. Me gusta el sol.', 10, 'es');
  const hard = levelFeatures(
    'Aunque las autoridades sostienen que la reestructuración presupuestaria resulta imprescindible, los sindicatos advierten que, si no se garantizan contrapartidas verificables, la conflictividad laboral podría intensificarse, porque la desconfianza institucional acumulada durante décadas condiciona cualquier negociación.',
    14,
    'es'
  );
  const rank = ['1', '1+', '2', '2+', '3'];
  assert.ok(rank.indexOf(heuristicLevel(hard).level) > rank.indexOf(heuristicLevel(easy).level));
  assert.equal(heuristicLevel(easy).reasons.length, 5);
  assert.deepEqual(suggestLevel('2', '2+'), {suggested: '2+'});
  assert.match(suggestLevel('1', '3').note ?? '', /decide by listening/);
});

test('cost estimate and spend cap', () => {
  const before = estimateCost(30 * 60, 4, 1, new Date('2026-12-05'));
  const after = estimateCost(30 * 60, 4, 1, new Date('2027-01-02'));
  assert.equal(before.transcribeUsd, 0.15);
  assert.ok(after.questionsUsd > before.questionsUsd, 'flash price doubles in 2027');
  assert.ok(before.totalUsd < 1);

  const tracker = new SpendTracker(0.1);
  tracker.reserve(0.06, 'first');
  assert.throws(() => tracker.reserve(0.06, 'second'), SpendCapError);
  tracker.settle(0.06, 0.01);
  tracker.reserve(0.06, 'second');
  tracker.settle(0.06, 0.02);
  assert.equal(tracker.spentUsd, 0.03);
});

test('arguments: unverified sources and bad flags are refused', () => {
  assert.deepEqual(parseLevels('2, 2+'), ['2', '2+']);
  assert.equal(parseLevels('2,4'), null);
  assert.throws(() => parseIngestArgs(['--input', 'x.mp3']), /--source/);
  const opts = parseIngestArgs([
    '--source',
    'coerll-spe',
    '--input',
    'x.m4v',
    '--source-url',
    'https://www.laits.utexas.edu/spe/x',
    '--dry-run',
  ]);
  assert.equal(opts.maxSpendUsd, 2);
  assert.equal(opts.targetLevel, '2');
  assert.equal(opts.dryRun, true);
});

// ---------------------------------------------------------------------------
// The whole flow: ingest -> review sheet -> publish -> served by the DLPT service
// ---------------------------------------------------------------------------

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;

/** Fake Gemini for the ingest: describes the clip and writes questions that quote it. */
function fakeGenerate(calls: string[]): GenerateStructured {
  return async (req) => {
    calls.push(req.emptyMessage);
    if (req.emptyMessage === 'Could not describe this clip.') {
      return {
        title: 'A neighbourhood library',
        orientationLine: 'You will hear a short report about a local library.',
        summary: 'A neighbourhood library opened a new room.',
        topic: 'society',
        genre: 'radio_report',
        ilrLevel: '1+',
        levelReasons: ['Concrete everyday topic', 'Short sentences'],
      };
    }
    if (req.emptyMessage === DLPT_VERIFY_EMPTY_MESSAGE) {
      return {answers: [1, 2, 3, 4].map((question) => ({question, answer: 'A', alsoDefensible: []}))};
    }
    const block = /<<<BEGIN SOURCE_PASSAGE \w+>>>\n([\s\S]*?)\n<<<END SOURCE_PASSAGE/.exec(req.contents)?.[1] ?? '';
    const sentences = block.split(/(?<=\.)\s+/);
    const q = (n: number) => ({
      questionEnglish: `According to the report, what is true about point ${n}?`,
      questionType: n === 0 ? 'main_idea' : 'detail',
      correctIndex: 0,
      sourceQuote: sentences[n % sentences.length].replace(/\.$/, ''),
      choices: [
        {text: `The stated fact number ${n}`, justification: 'The speaker says so directly.', trapType: 'none'},
        {text: `An unrelated claim ${n}`, justification: 'The report never says this.', trapType: 'not_in_passage'},
        {
          text: `A distorted detail ${n}`,
          justification: 'This changes a detail of the report.',
          trapType: 'wrong_detail',
        },
        {
          text: `An overreaching idea ${n}`,
          justification: 'This goes beyond what is said.',
          trapType: 'over_inference',
        },
      ],
      targetVocabulary: [],
    });
    return {questions: [q(0), q(1), q(2)]};
  };
}

test(
  'end to end: ingest, review sheet, publish, then served with no Gemini call',
  {skip: !hasFfmpeg && 'ffmpeg not installed'},
  async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-ingest-e2e-'));
    const library = path.join(work, 'library');
    fs.mkdirSync(path.join(library, 'audio'), {recursive: true});
    fs.copyFileSync(path.join(FIXTURES_DIR, 'audio-library', 'sources.json'), path.join(library, 'sources.json'));
    fs.writeFileSync(path.join(library, 'manifest.json'), JSON.stringify({version: 1, clips: []}));
    const input = path.join(work, 'episode.wav');
    runFfmpeg([
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:duration=48',
      '-ac',
      '1',
      input,
    ]);

    const calls: string[] = [];
    const logs: string[] = [];
    const deps: IngestDeps = {
      probeDurationSec,
      runFfmpeg,
      segmentAudio: async (_file, _lang, _source, tracker) => {
        tracker.reserve(0.01, 'transcribe');
        tracker.settle(0.01, 0.01);
        return episodeSegments();
      },
      // Like the real metered generator: every call reserves against the cap first.
      generate: (tracker) => async (req) => {
        tracker.reserve(0.002, req.emptyMessage);
        tracker.settle(0.002, 0.002);
        return fakeGenerate(calls)(req);
      },
      now: () => new Date('2026-12-05T12:00:00Z'),
      log: (l) => logs.push(l),
    };
    const options = parseIngestArgs(
      [
        '--source',
        'e2e-fixture-open',
        '--language',
        'es',
        '--input',
        input,
        '--source-url',
        'https://example.invalid/episodes/1',
        '--title',
        'Biblioteca del barrio',
        '--target-level',
        '1+',
        '--max-clips',
        '2',
      ],
      library
    );

    // Dry run: an estimate, no calls, nothing written.
    const dry = await runIngest({...options, dryRun: true}, deps);
    assert.equal(dry.written.length, 0);
    assert.equal(calls.length, 0);
    assert.ok(logs.some((l) => l.startsWith('Worst-case cost')));
    assert.equal(fs.existsSync(path.join(library, 'review')), false);

    // A cap too small for even the first call stops the run before it, cleanly.
    const capped = await runIngest({...options, maxSpendUsd: 0.011}, deps);
    assert.equal(capped.written.length, 0);
    assert.ok(logs.some((l) => l.startsWith('Stopped: Spend cap reached')));
    assert.deepEqual(fs.readdirSync(path.join(library, 'review', 'audio')), [], 'no stray audio');
    calls.length = 0;

    const result = await runIngest(options, deps);
    assert.equal(result.written.length, 2);
    const pending = readManifestClips(path.join(library, 'review', 'pending.json')) as AudioLibraryClip[];
    assert.equal(pending.length, 2);
    const clip = pending[0];
    assert.equal(clip.status, 'pending_review');
    assert.equal(clip.transcriptSource, 'gemini');
    assert.equal(clip.ilrLevel, '1+');
    assert.ok(clip.questions['1+']!.length >= 1);
    assert.ok(clip.durationSec > 5 && clip.durationSec < 40, `duration ${clip.durationSec}`);
    assert.equal(
      clip.attribution,
      'E2E fixture recordings, LinguaForge tests. CC BY 4.0. Test audio, not a real broadcast.'
    );
    // Not live: the server would load nothing yet.
    assert.equal(loadAudioLibrary(library).clips.length, 0);

    // The reviewer corrects one word, keeps question 1, and approves.
    const sheetFile = path.join(library, 'review', 'sheets', `${clip.id}.txt`);
    const corrected = clip.transcript.replace('nueva', 'nuevecita');
    const filled = fs
      .readFileSync(sheetFile, 'utf8')
      .replace(clip.transcript, corrected)
      .replace('transcript matches the audio word for word: ', 'transcript matches the audio word for word: yes')
      .replace(
        'no music, jingles, logos, ads or other-language commentary can be heard: ',
        'no music, jingles, logos, ads or other-language commentary can be heard: yes'
      )
      .replace(
        'every kept question has exactly one defensible answer, supported by the audio: ',
        'every kept question has exactly one defensible answer, supported by the audio: yes'
      )
      .replace('decision: ', 'decision: approve')
      .replace('reviewer: ', 'reviewer: Native Reviewer');
    fs.writeFileSync(sheetFile, filled);
    const applied = applySheet(library, sheetFile, new Date('2026-12-06T09:00:00Z'));
    assert.deepEqual(applied.errors, []);

    // An incomplete sheet cannot approve the second clip.
    const second = path.join(library, 'review', 'sheets', `${pending[1].id}.txt`);
    fs.writeFileSync(
      second,
      fs.readFileSync(second, 'utf8').replace('decision: ', 'decision: approve').replace('reviewer: ', 'reviewer: X')
    );
    assert.ok(applySheet(library, second).errors.some((e) => /transcript check/.test(e)));

    const published = publishApproved(library);
    assert.deepEqual(published, {published: [clip.id], refused: []});
    const live = loadAudioLibrary(library);
    assert.deepEqual(
      live.clips.map((c) => c.id),
      [clip.id]
    );
    assert.equal(live.clips[0].transcript, corrected);
    assert.equal(live.clips[0].transcriptSource, 'human_corrected');

    // WER: one substituted word.
    const wer = clipWer(live.clips[0]);
    assert.equal(wer.errors, 1);
    const report = werReport(live.clips);
    assert.equal(report[0].clips, 1);
    assert.equal(report[0].missing, 19);
    assert.match(renderWerMarkdown(report, [wer]), /19 more reviewed clip\(s\) needed/);

    // Served by the DLPT tab with no Gemini call.
    const briefs = new BriefService({fetchImpl: async () => new Response('', {status: 500})});
    briefs.useAudioLibrary(library);
    const before = calls.length;
    const payload = await new DlptService(briefs).buildPassage(
      briefs.getDlptItem(clip.id)!,
      'listening',
      '1+',
      fakeGenerate(calls)
    );
    assert.equal(calls.length, before);
    assert.equal(payload.passage.text, corrected);
    assert.equal(payload.passage.audioClip?.origin, 'library_audio');
  }
);

test('review sheet: renders every field and parses a filled-in copy', () => {
  const clip = readManifestClips(path.join(FIXTURES_DIR, 'audio-library', 'manifest.json'))[0] as AudioLibraryClip;
  const sheet = renderReviewSheet(clip);
  assert.match(sheet, /=== TRANSCRIPT/);
  assert.match(sheet, /Q1 keep: /);
  assert.match(sheet, /A\* /);
  const parsed = parseReviewSheet(
    sheet
      .replace('Q2 keep:', 'Q2 drop:')
      .replace('decision: ', 'decision: reject')
      .replace('\nlevel: 3', '\nlevel: 2+')
      .replace('transcript matches the audio word for word: ', 'transcript matches the audio word for word: sí')
  );
  assert.equal(parsed.id, clip.id);
  assert.equal(parsed.transcript, clip.transcript);
  assert.equal(parsed.level, '2+');
  assert.equal(parsed.decision, 'reject');
  assert.equal(parsed.transcriptMatches, true);
  assert.equal(parsed.noMusicOrBranding, null);
  assert.deepEqual(parsed.questionMarks['3'], {1: 'keep', 2: 'drop'});
});
