#!/usr/bin/env tsx
/**
 * Offline ingestion for the DLPT real-audio library. Runs on your own computer, never on the server.
 *
 *   npx tsx scripts/audio-ingest.ts --source <id> --input <file> --source-url <episode page> [options]
 *
 * What it does, in order:
 *   1. Refuses any source that is not `verified` / `verified_conditional` in server/audio-library/sources.json.
 *   2. Transcribes the whole recording once with timestamps (MODELS.transcribe), marking music, jingles, branding and
 *      other-language commentary.
 *   3. Cuts DLPT-length clips at sentence boundaries, never across music, jingles or branding (ffmpeg).
 *   4. Uses the publisher's official transcript for a clip when it matches (word error rate <= 0.2), else the machine
 *      transcript, which the reviewer then corrects.
 *   5. Estimates the ILR level (surface features + a model rating), drafts title and orientation line, tags the clip.
 *   6. Writes questions with the app's own pipeline (generate, deterministic checks, answer check).
 *   7. Writes everything to server/audio-library/review/ with status "pending_review", plus one review sheet per clip.
 *      Nothing is served until `scripts/audio-review.ts` applies an approved sheet and publishes.
 *
 * Costs: `--dry-run` prints a worst-case estimate without calling Gemini. Every run stops before a call that could
 * take it over `--max-spend-usd` (default 2). The key is read from GEMINI_API_KEY (environment or the git-ignored
 * .env file) and is never printed or written anywhere.
 *
 * Run `npx tsx scripts/audio-ingest.ts --help` for every option. FEAT-DLPT-AUDIO-PILOT.md has worked examples.
 */
import 'dotenv/config';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {type GoogleGenAI, type Part, type Schema, Type} from '@google/genai';
import type {BriefDrillQuestion, BriefIlrLevel, DlptPracticeLevel, TargetLanguage} from '../src/types.ts';
import {isBriefIlrLevel, isBriefTopic} from '../src/utils/briefLogic.ts';
import {
  type AudioLibraryClip,
  type AudioSource,
  defaultAudioLibraryDir,
  isIngestibleStatus,
  loadAudioSources,
  readManifestClips,
  storedQuestionProblem,
  writeManifest,
} from '../server/audioLibrary.ts';
import {MODELS} from '../server/config.ts';
import {generateDlptQuestions} from '../server/dlptService.ts';
import {type GenerateStructured, getAiClient, ThinkingLevel} from '../server/gemini.ts';
import {createUntrustedFence} from '../server/untrustedContent.ts';
import {isDlptPassageGenre} from '../server/unitBank.ts';
import {questionsForPassage} from '../src/utils/dlptSession.ts';
import {
  CALL_TOKENS,
  clipWordRange,
  estimateCost,
  ffmpegCutArgs,
  flashCost,
  getFlag,
  heuristicLevel,
  levelFeatures,
  matchOfficialTranscript,
  normalizeSegments,
  parseLevels,
  planClips,
  type PlannedClip,
  PRICES,
  slugify,
  SpendCapError,
  SpendTracker,
  suggestLevel,
  type TimedSegment,
  toPracticeLevelValue,
  transcribeCost,
} from './audioIngestLib.ts';
import {renderReviewSheet} from './audioReviewSheet.ts';

export const HELP = `Usage:
  npx tsx scripts/audio-ingest.ts --source <id> --input <audio or video file> --source-url <page> [options]
  npx tsx scripts/audio-ingest.ts --requestion <clip-id> --levels <list> [--max-spend-usd N]

Required:
  --source <id>             A source id from server/audio-library/sources.json (verified sources only)
  --input <file>            The episode or video you downloaded (mp3, m4a, m4v, mp4, wav, ogg...)
  --source-url <url>        The page you downloaded it from (credited on every clip)

Options:
  --title <text>            Programme or episode title (used in clip ids and the review sheet)
  --language <es|pt>        Needed only when the source has both languages
  --dialect <id>            e.g. mexican, rioplatense, peninsular, br_standard, pt_european (default by language)
  --official-transcript <file>  The publisher's transcript as plain text (used per clip only where it matches)
  --target-level <level>    Clip length to aim for: 1, 1+, 2, 2+ or 3 (default 2)
  --levels <list>           Practice levels to write questions for, e.g. 2,2+ (default: each clip's estimated level)
  --max-clips <n>           Most clips to cut from this input (default 4)
  --max-spend-usd <n>       Hard cap for this run (default 2)
  --dry-run                 Print the plan and worst-case cost; no Gemini calls, no files written
  --library <dir>           Library folder (default server/audio-library)
  --requestion <clip-id>    Write questions again for a pending clip (e.g. after the reviewer changed its level)

Needs ffmpeg and ffprobe on your PATH, and GEMINI_API_KEY (paid tier) in your environment or .env.`;

export interface IngestOptions {
  sourceId: string;
  input: string;
  sourceUrl: string;
  title?: string;
  language?: TargetLanguage;
  dialectId?: string;
  officialTranscriptFile?: string;
  targetLevel: BriefIlrLevel;
  levels: DlptPracticeLevel[] | null;
  maxClips: number;
  maxSpendUsd: number;
  dryRun: boolean;
  libraryDir: string;
}

/** Everything that touches the outside world, so tests can run the whole flow with fakes. */
export interface IngestDeps {
  probeDurationSec(file: string): number;
  runFfmpeg(args: string[]): void;
  segmentAudio(
    file: string,
    language: TargetLanguage,
    source: AudioSource,
    tracker: SpendTracker,
    durationSec: number
  ): Promise<TimedSegment[]>;
  generate(tracker: SpendTracker): GenerateStructured;
  now(): Date;
  log(line: string): void;
}

export interface IngestResult {
  plannedClips: number;
  written: AudioLibraryClip[];
  estimateUsd: number;
  spentUsd: number;
}

function fail(message: string): never {
  throw new Error(message);
}

export function parseIngestArgs(args: string[], libraryDefault = defaultAudioLibraryDir()): IngestOptions {
  const sourceId = getFlag(args, '--source') ?? fail('Missing --source.');
  const input = getFlag(args, '--input') ?? fail('Missing --input.');
  const sourceUrl = getFlag(args, '--source-url') ?? fail('Missing --source-url (the page you downloaded from).');
  const language = getFlag(args, '--language');
  if (language && language !== 'es' && language !== 'pt') fail('--language must be es or pt.');
  const targetLevel = getFlag(args, '--target-level') ?? '2';
  if (!isBriefIlrLevel(targetLevel) || targetLevel === '3+') fail('--target-level must be 1, 1+, 2, 2+ or 3.');
  const levelsFlag = getFlag(args, '--levels');
  const levels = parseLevels(levelsFlag);
  if (levelsFlag && !levels) fail('--levels must be a comma-separated list of 1, 1+, 2, 2+, 3.');
  const maxClips = Number(getFlag(args, '--max-clips') ?? 4);
  const maxSpendUsd = Number(getFlag(args, '--max-spend-usd') ?? 2);
  if (!Number.isInteger(maxClips) || maxClips < 1 || maxClips > 40) fail('--max-clips must be 1 to 40.');
  if (!Number.isFinite(maxSpendUsd) || maxSpendUsd <= 0) fail('--max-spend-usd must be a positive number.');
  return {
    sourceId,
    input: path.resolve(input),
    sourceUrl,
    title: getFlag(args, '--title'),
    ...(language ? {language: language as TargetLanguage} : {}),
    dialectId: getFlag(args, '--dialect'),
    officialTranscriptFile: getFlag(args, '--official-transcript'),
    targetLevel,
    levels,
    maxClips,
    maxSpendUsd,
    dryRun: args.includes('--dry-run'),
    libraryDir: path.resolve(getFlag(args, '--library') ?? libraryDefault),
  };
}

/** The verified source, or an error that says why it cannot be used. */
export function requireIngestibleSource(libraryDir: string, sourceId: string, sourceUrl: string): AudioSource {
  const sources = loadAudioSources(libraryDir);
  const source = sources.get(sourceId);
  if (!source) fail(`Unknown source "${sourceId}". Known: ${[...sources.keys()].join(', ')}`);
  if (!isIngestibleStatus(source.status)) {
    fail(`Source "${sourceId}" is ${source.status}. Only verified sources can be ingested (docs/audio-licenses.md).`);
  }
  let host = '';
  try {
    host = new URL(sourceUrl).hostname.toLowerCase();
  } catch {
    fail('--source-url is not a valid URL.');
  }
  if (source.hosts.length > 0 && !source.hosts.includes(host)) {
    fail(`--source-url host ${host} is not one of ${sourceId}'s hosts (${source.hosts.join(', ')}).`);
  }
  return source;
}

/** Rough clip count for the dry run: speech is assumed to fill 80% of the recording at about 150 words a minute. */
function estimatedClipCount(durationSec: number, options: IngestOptions, language: TargetLanguage): number {
  const {target} = clipWordRange(options.targetLevel, language);
  const clipSec = (target / 150) * 60;
  return Math.max(1, Math.min(options.maxClips, Math.floor((durationSec * 0.8) / clipSec)));
}

const DESCRIBE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: {type: Type.STRING},
    orientationLine: {type: Type.STRING},
    summary: {type: Type.STRING},
    topic: {type: Type.STRING},
    genre: {type: Type.STRING},
    ilrLevel: {type: Type.STRING},
    levelReasons: {type: Type.ARRAY, items: {type: Type.STRING}},
  },
  required: ['title', 'orientationLine', 'summary', 'topic', 'genre', 'ilrLevel', 'levelReasons'],
};

async function describeClip(
  text: string,
  language: TargetLanguage,
  features: Record<string, number>,
  forbidden: readonly string[],
  generate: GenerateStructured
): Promise<{
  title: string;
  orientationLine: string;
  summary: string;
  topic: string;
  genre: string;
  ilrLevel?: BriefIlrLevel;
  reasons: string[];
}> {
  const fence = createUntrustedFence();
  const langName = language === 'es' ? 'Spanish' : 'Portuguese';
  const avoid = forbidden.length
    ? `\nNever use these names anywhere in your answer: ${forbidden.join(', ')}. Write "the speaker" or "the programme" instead.`
    : '';
  const result = await generate({
    model: MODELS.standard,
    thinkingLevel: ThinkingLevel.LOW,
    responseSchema: DESCRIBE_SCHEMA,
    emptyMessage: 'Could not describe this clip.',
    budget: {attemptTimeoutMs: 60_000, totalBudgetMs: 60_000, maxAttempts: 1},
    contents: `You help prepare a real ${langName} audio clip for DLPT-style listening practice (practice only, not real DLPT items).

${fence.notice}

TRANSCRIPT (verbatim, ${langName}):
${fence.wrap('TRANSCRIPT', text)}

Measured features: ${JSON.stringify(features)}

Return:
- title: a short English title (max 8 words) describing the topic, not the answers.
- orientationLine: one English DLPT-style orientation sentence saying what kind of speech the learner will hear and its general subject, without giving away any detail a question could ask about (e.g. "You will hear two people talking about a neighbourhood market.").
- summary: one plain English sentence summarising the clip.
- topic: one of society, politics, economy, culture, scitech, security.
- genre: one of news_broadcast, radio_report, interview, dialogue, announcement, commentary.
- ilrLevel: the ILR listening level of this clip, one of 1, 1+, 2, 2+, 3, 3+, using the ILR skill level descriptions for listening (1: short, concrete, everyday; 2: factual reports and narration on familiar topics at normal speed; 3: extended discussion, argument, hypothesis and implied meaning).
- levelReasons: 2 to 4 short reasons for that level, pointing to features of the speech.${avoid}`,
  });
  const level = typeof result.ilrLevel === 'string' && isBriefIlrLevel(result.ilrLevel) ? result.ilrLevel : undefined;
  const s = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
  return {
    title: s(result.title, 120),
    orientationLine: s(result.orientationLine, 220),
    summary: s(result.summary, 400),
    topic: s(result.topic, 20),
    genre: s(result.genre, 30),
    ...(level ? {ilrLevel: level} : {}),
    reasons: Array.isArray(result.levelReasons)
      ? result.levelReasons
          .filter((r): r is string => typeof r === 'string')
          .map((r) => r.slice(0, 200))
          .slice(0, 4)
      : [],
  };
}

/** Questions for one level, from the app's own pipeline, kept only if they will pass library validation. */
export async function writeQuestions(
  clipId: string,
  text: string,
  orientationLine: string,
  language: TargetLanguage,
  level: DlptPracticeLevel,
  forbidden: readonly string[],
  generate: GenerateStructured
): Promise<{kept: BriefDrillQuestion[]; dropped: string[]}> {
  const count = questionsForPassage(level, 'listening', language, text);
  const raw = await generateDlptQuestions(
    {itemId: `${clipId}-${level}`, passageText: text, orientationLine, language, skill: 'listening', level, count},
    generate
  );
  const kept: BriefDrillQuestion[] = [];
  const dropped: string[] = [];
  for (const q of raw) {
    const problem = storedQuestionProblem(q, text, forbidden);
    if (problem) dropped.push(`${q.question.slice(0, 60)}…: ${problem}`);
    else kept.push(q);
  }
  return {kept, dropped};
}

function reviewPaths(libraryDir: string) {
  const reviewDir = path.join(libraryDir, 'review');
  return {
    reviewDir,
    pendingFile: path.join(reviewDir, 'pending.json'),
    audioDir: path.join(reviewDir, 'audio'),
    sheetsDir: path.join(reviewDir, 'sheets'),
  };
}

function readPending(libraryDir: string): AudioLibraryClip[] {
  return readManifestClips(reviewPaths(libraryDir).pendingFile) as AudioLibraryClip[];
}

export async function runIngest(options: IngestOptions, deps: IngestDeps): Promise<IngestResult> {
  const source = requireIngestibleSource(options.libraryDir, options.sourceId, options.sourceUrl);
  const language: TargetLanguage =
    options.language ??
    (source.languages.length === 1
      ? source.languages[0]
      : fail(`${source.id} has several languages: pass --language.`));
  if (!source.languages.includes(language)) fail(`${source.id} is not registered for ${language}.`);
  if (!fs.existsSync(options.input)) fail(`Input file not found: ${options.input}`);
  const official = options.officialTranscriptFile
    ? fs.readFileSync(path.resolve(options.officialTranscriptFile), 'utf8')
    : null;

  const durationSec = deps.probeDurationSec(options.input);
  const levelsPerClip = options.levels?.length ?? 1;
  const estimate = estimateCost(
    durationSec,
    estimatedClipCount(durationSec, options, language),
    levelsPerClip,
    deps.now()
  );
  deps.log(`Source: ${source.name} (${source.status}); license: ${source.licenseName}`);
  if (source.conditions.nonCommercial) deps.log('Condition: non-commercial use only.');
  if (source.conditions.removeMusic) deps.log('Condition: clips must contain no music; speech over music is skipped.');
  if (source.conditions.forbiddenQuestionTerms.length) {
    deps.log(`Condition: AI-written text may not mention ${source.conditions.forbiddenQuestionTerms.join(', ')}.`);
  }
  deps.log(`Input: ${path.basename(options.input)}, ${(durationSec / 60).toFixed(1)} min, language ${language}`);
  deps.log(
    `Worst-case cost: $${estimate.totalUsd.toFixed(4)} (transcribe $${estimate.transcribeUsd.toFixed(4)}, ` +
      `describe $${estimate.describeUsd.toFixed(4)}, questions $${estimate.questionsUsd.toFixed(4)}) for about ` +
      `${estimate.clips} clip(s) x ${levelsPerClip} level(s). Cap: $${options.maxSpendUsd.toFixed(2)}.`
  );
  deps.log(
    `Prices used: transcribe $${PRICES.transcribePerAudioMinute}+$${PRICES.transcribePerOutputMinute}/audio min; ` +
      `${MODELS.standard} $${PRICES.flashInputPerMTok(deps.now())}/$${PRICES.flashOutputPerMTok(deps.now())} per M tokens.`
  );
  if (options.dryRun) {
    deps.log('Dry run: no Gemini calls made, nothing written.');
    return {plannedClips: estimate.clips, written: [], estimateUsd: estimate.totalUsd, spentUsd: 0};
  }
  if (transcribeCost(durationSec) > options.maxSpendUsd) {
    fail(`Transcribing this input alone could cost $${transcribeCost(durationSec).toFixed(4)}, over the cap.`);
  }

  const tracker = new SpendTracker(options.maxSpendUsd);
  const generate = deps.generate(tracker);
  const segments = await deps.segmentAudio(options.input, language, source, tracker, durationSec);
  const planned = planClips(segments, {
    language,
    targetLevel: options.targetLevel,
    removeMusic: source.conditions.removeMusic,
    maxClips: options.maxClips,
  });
  deps.log(`Transcribed ${segments.length} segments; ${planned.length} clip(s) fit level ${options.targetLevel}.`);

  const paths = reviewPaths(options.libraryDir);
  fs.mkdirSync(paths.audioDir, {recursive: true});
  fs.mkdirSync(paths.sheetsDir, {recursive: true});
  const pending = readPending(options.libraryDir);
  const taken = new Set([
    ...pending.map((c) => c.id),
    ...(readManifestClips(path.join(options.libraryDir, 'manifest.json')) as AudioLibraryClip[]).map((c) => c.id),
  ]);
  const stem = `${source.id}-${slugify(options.title ?? path.basename(options.input, path.extname(options.input)), 28)}`;
  const forbidden = source.conditions.forbiddenQuestionTerms;
  const written: AudioLibraryClip[] = [];

  try {
    for (let n = 0; n < planned.length; n += 1) {
      const clip = planned[n];
      let k = n + 1;
      let id = `${stem}-${String(k).padStart(2, '0')}`;
      while (taken.has(id)) id = `${stem}-${String(++k).padStart(2, '0')}`;
      taken.add(id);
      written.push(
        await prepareClip(id, clip, {options, source, language, official, generate, deps, paths, forbidden})
      );
      const all = [...readPending(options.libraryDir).filter((c) => c.id !== id), written[written.length - 1]];
      writeManifest(paths.pendingFile, all);
    }
  } catch (err) {
    if (err instanceof SpendCapError) deps.log(`Stopped: ${err.message}`);
    else throw err;
  }

  deps.log(`Spent about $${tracker.spentUsd.toFixed(4)}. ${written.length} clip(s) written for review:`);
  for (const c of written) deps.log(`  ${path.join(paths.sheetsDir, `${c.id}.txt`)}`);
  deps.log('Next: send each sheet and its audio to a native-speaker reviewer, then run scripts/audio-review.ts apply.');
  return {plannedClips: planned.length, written, estimateUsd: estimate.totalUsd, spentUsd: tracker.spentUsd};
}

async function prepareClip(
  id: string,
  clip: PlannedClip,
  ctx: {
    options: IngestOptions;
    source: AudioSource;
    language: TargetLanguage;
    official: string | null;
    generate: GenerateStructured;
    deps: IngestDeps;
    paths: ReturnType<typeof reviewPaths>;
    forbidden: readonly string[];
  }
): Promise<AudioLibraryClip> {
  const {options, source, language, generate, deps, paths, forbidden} = ctx;
  const match = ctx.official ? matchOfficialTranscript(clip.text, ctx.official) : null;
  const transcript = match?.text ?? clip.text;
  const features = levelFeatures(transcript, clip.endSec - clip.startSec, language);
  const heuristic = heuristicLevel(features);
  const described = await describeClip(transcript, language, {...features}, forbidden, generate);
  const {suggested, note} = suggestLevel(heuristic.level, described.ilrLevel);
  const levels = options.levels ?? [toPracticeLevelValue(suggested)];

  const questions: AudioLibraryClip['questions'] = {};
  const dropped: string[] = [];
  for (const level of levels) {
    const result = await writeQuestions(
      id,
      transcript,
      described.orientationLine,
      language,
      level,
      forbidden,
      generate
    );
    if (result.kept.length) questions[level] = result.kept;
    dropped.push(...result.dropped.map((d) => `[${level}] ${d}`));
  }

  // Cut last, so a run stopped by the spend cap leaves no stray audio behind.
  const audioFile = `${id}.mp3`;
  const outFile = path.join(paths.audioDir, audioFile);
  deps.runFfmpeg(ffmpegCutArgs(options.input, outFile, clip.startSec, clip.endSec));
  const durationSec = Math.round(deps.probeDurationSec(outFile) * 100) / 100;

  const musicUnder = clip.segments.some((s) => s.musicUnderSpeech);
  const record: AudioLibraryClip = {
    id,
    status: 'pending_review',
    language,
    dialectId: options.dialectId ?? (language === 'es' ? 'neutral_latam' : 'br_standard'),
    ilrLevel: suggested,
    topic: isBriefTopic(described.topic) ? described.topic : 'society',
    genre: isDlptPassageGenre(described.genre) ? described.genre : 'interview',
    title: described.title || options.title || id,
    orientationLine:
      described.orientationLine || `You will hear a ${language === 'es' ? 'Spanish' : 'Portuguese'} recording.`,
    summary: described.summary,
    sourceId: source.id,
    sourceName: source.name,
    sourceUrl: options.sourceUrl,
    ...(source.author ? {author: source.author} : {}),
    licenseName: source.licenseName,
    licenseUrl: source.licenseUrl,
    attribution: source.attribution,
    audioFile,
    durationSec,
    original: {startSec: clip.startSec, endSec: clip.endSec, mediaUrl: path.basename(options.input)},
    transcript,
    machineTranscript: clip.text,
    transcriptSource: match ? 'official' : 'gemini',
    levelEstimate: {
      suggested,
      heuristicLevel: heuristic.level,
      ...(described.ilrLevel ? {modelLevel: described.ilrLevel} : {}),
      features: {...features},
      reasons: [...described.reasons, ...heuristic.reasons, ...(note ? [note] : [])],
    },
    questions,
    processing: {
      musicRemoved: !musicUnder,
      brandingRemoved: true,
      jinglesExcluded: true,
      notes: [
        `Cut ${clip.startSec}s-${clip.endSec}s from ${path.basename(options.input)} at sentence boundaries; music, jingles and branding segments left out.`,
        match ? `Official transcript matched (WER ${match.wer}).` : 'Machine transcript: needs correction.',
        ...(dropped.length ? [`Questions dropped by checks: ${dropped.join(' | ')}`] : []),
      ].join(' '),
    },
    createdAt: deps.now().toISOString(),
  };
  fs.writeFileSync(path.join(paths.sheetsDir, `${id}.txt`), renderReviewSheet(record));
  deps.log(
    `  ${id}: ${durationSec}s, ${clip.words} words, level ${suggested}, ${Object.values(questions).flat().length} question(s)`
  );
  return record;
}

/** Writes questions again for a pending clip (after the reviewer changed its level or transcript). */
export async function runRequestion(
  libraryDir: string,
  clipId: string,
  levels: DlptPracticeLevel[],
  maxSpendUsd: number,
  deps: Pick<IngestDeps, 'generate' | 'log'>
): Promise<AudioLibraryClip> {
  const paths = reviewPaths(libraryDir);
  const pending = readPending(libraryDir);
  const clip = pending.find((c) => c.id === clipId) ?? fail(`No pending clip "${clipId}" in ${paths.pendingFile}.`);
  const source = requireIngestibleSource(libraryDir, clip.sourceId, clip.sourceUrl);
  const tracker = new SpendTracker(maxSpendUsd);
  const generate = deps.generate(tracker);
  for (const level of levels) {
    const {kept, dropped} = await writeQuestions(
      clip.id,
      clip.transcript,
      clip.orientationLine,
      clip.language,
      level,
      source.conditions.forbiddenQuestionTerms,
      generate
    );
    if (kept.length) clip.questions[level] = kept;
    else delete clip.questions[level];
    deps.log(
      `  level ${level}: ${kept.length} question(s)${dropped.length ? `, ${dropped.length} dropped by checks` : ''}`
    );
  }
  delete clip.review;
  writeManifest(paths.pendingFile, pending);
  fs.mkdirSync(paths.sheetsDir, {recursive: true});
  fs.writeFileSync(path.join(paths.sheetsDir, `${clip.id}.txt`), renderReviewSheet(clip));
  deps.log(`Spent about $${tracker.spentUsd.toFixed(4)}. New sheet: ${path.join(paths.sheetsDir, `${clip.id}.txt`)}`);
  return clip;
}

// ---------------------------------------------------------------------------
// Real dependencies (ffmpeg, Gemini)
// ---------------------------------------------------------------------------

function requireTool(name: string): void {
  const r = spawnSync(name, ['-version'], {encoding: 'utf8'});
  if (r.error || r.status !== 0) fail(`${name} was not found. Install ffmpeg (it includes ffprobe) and try again.`);
}

export function probeDurationSec(file: string): number {
  const r = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file],
    {encoding: 'utf8'}
  );
  const sec = Number(r.stdout.trim());
  if (r.status !== 0 || !Number.isFinite(sec) || sec <= 0) fail(`ffprobe could not read the duration of ${file}.`);
  return sec;
}

export function runFfmpeg(args: string[]): void {
  const r = spawnSync('ffmpeg', args, {encoding: 'utf8'});
  if (r.status !== 0) fail(`ffmpeg failed: ${r.stderr.trim().slice(0, 400)}`);
}

function usageCost(response: unknown, fallbackUsd: number): number {
  const u = (response as {usageMetadata?: Record<string, unknown>}).usageMetadata;
  const n = (v: unknown) => (typeof v === 'number' ? v : 0);
  if (!u) return fallbackUsd;
  return flashCost(n(u.promptTokenCount), n(u.candidatesTokenCount) + n(u.thoughtsTokenCount));
}

function parseJson(text: string | undefined): Record<string, unknown> {
  const parsed = JSON.parse((text ?? '').trim() || '{}') as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    fail('The model returned an unexpected response.');
  return parsed as Record<string, unknown>;
}

/** A generator that reserves each call's worst case against the cap and records what Gemini reports it used. */
export function meteredGenerator(ai: GoogleGenAI, tracker: SpendTracker): GenerateStructured {
  return async (req) => {
    const inputTokens = Math.ceil(req.contents.length / 3) + 300;
    const worst = flashCost(inputTokens, Math.max(CALL_TOKENS.questions.output, 6_000));
    tracker.reserve(worst, req.emptyMessage);
    let response;
    try {
      response = await ai.models.generateContent({
        model: req.model,
        contents: req.contents,
        config: {
          ...(req.systemInstruction ? {systemInstruction: req.systemInstruction} : {}),
          thinkingConfig: {thinkingLevel: req.thinkingLevel},
          responseMimeType: 'application/json',
          responseSchema: req.responseSchema,
        },
      });
    } catch (err) {
      tracker.settle(worst, worst);
      throw err;
    }
    tracker.settle(worst, usageCost(response, worst));
    return parseJson(response.text);
  };
}

const SEGMENTS_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    segments: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          startSec: {type: Type.NUMBER},
          endSec: {type: Type.NUMBER},
          kind: {type: Type.STRING},
          speaker: {type: Type.STRING},
          text: {type: Type.STRING},
          musicUnderSpeech: {type: Type.BOOLEAN},
        },
        required: ['startSec', 'endSec', 'kind', 'text', 'musicUnderSpeech'],
      },
    },
  },
  required: ['segments'],
};

/** Inline audio above this size goes through the Files API instead (Gemini's inline request limit is 20 MB). */
const INLINE_LIMIT_BYTES = 18 * 1024 * 1024;

export function geminiSegmenter(ai: GoogleGenAI) {
  return async (
    file: string,
    language: TargetLanguage,
    source: AudioSource,
    tracker: SpendTracker,
    durationSec: number
  ): Promise<TimedSegment[]> => {
    // A small mono copy keeps the upload small; the clips themselves are cut from the original file.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-ingest-'));
    const speechCopy = path.join(tmp, 'speech.mp3');
    runFfmpeg([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      file,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-b:a',
      '32k',
      speechCopy,
    ]);
    const bytes = fs.statSync(speechCopy).size;
    const langName = language === 'es' ? 'Spanish' : 'Portuguese';
    const prompt = `Transcribe this ${langName} recording from "${source.name}" for language-learning use.

Return "segments" covering the whole recording in time order. Each segment is one sentence or short utterance, or one stretch of non-speech, with:
- startSec, endSec: accurate timestamps in seconds.
- kind: "speech" (${langName} speech), "music", "jingle" (station or programme jingle), "branding" (station ID, sponsor or programme name read as a promo), "other_language" (speech not in ${langName}, e.g. English commentary), "silence" or "noise".
- text: for speech, the exact words spoken, verbatim, in ${langName}, with normal punctuation. Keep hesitations that carry meaning; never translate, summarise or correct the speaker. Empty for anything else.
- speaker: a short label if known (e.g. "Host", "Guest 1").
- musicUnderSpeech: true if music plays under this speech.`;

    const worst = transcribeCost(durationSec);
    tracker.reserve(worst, 'transcribe recording');
    let uploadedName: string | undefined;
    try {
      let media: Part;
      if (bytes > INLINE_LIMIT_BYTES) {
        const uploaded = await ai.files.upload({file: speechCopy, config: {mimeType: 'audio/mpeg'}});
        uploadedName = uploaded.name;
        let state = uploaded;
        for (let i = 0; i < 60 && String(state.state) === 'PROCESSING' && state.name; i += 1) {
          await new Promise((r) => setTimeout(r, 2_000));
          state = await ai.files.get({name: state.name});
        }
        media = {fileData: {fileUri: state.uri ?? '', mimeType: 'audio/mpeg'}};
      } else {
        media = {inlineData: {mimeType: 'audio/mpeg', data: fs.readFileSync(speechCopy).toString('base64')}};
      }
      const response = await ai.models.generateContent({
        model: MODELS.transcribe,
        contents: {parts: [media, {text: prompt}]},
        config: {responseMimeType: 'application/json', responseSchema: SEGMENTS_SCHEMA},
      });
      tracker.settle(worst, worst);
      return normalizeSegments(parseJson(response.text).segments, durationSec);
    } catch (err) {
      tracker.settle(worst, worst);
      throw err;
    } finally {
      if (uploadedName) await ai.files.delete({name: uploadedName}).catch(() => undefined);
      fs.rmSync(tmp, {recursive: true, force: true});
    }
  };
}

function realDeps(): IngestDeps {
  let client: GoogleGenAI | null = null;
  const ai = () => {
    if (!process.env.GEMINI_API_KEY?.trim()) {
      fail('GEMINI_API_KEY is not set. Put it in your environment or in .env (git-ignored). Use a paid-tier key.');
    }
    client ??= getAiClient();
    return client;
  };
  return {
    probeDurationSec,
    runFfmpeg,
    segmentAudio: (...args) => geminiSegmenter(ai())(...args),
    generate: (tracker) => meteredGenerator(ai(), tracker),
    now: () => new Date(),
    log: (line) => console.log(line),
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help')) {
    console.log(HELP);
    return;
  }
  requireTool('ffprobe');
  const requestion = getFlag(args, '--requestion');
  if (requestion) {
    const levels = parseLevels(getFlag(args, '--levels')) ?? fail('--requestion needs --levels, e.g. --levels 2+');
    requireTool('ffmpeg');
    await runRequestion(
      path.resolve(getFlag(args, '--library') ?? defaultAudioLibraryDir()),
      requestion,
      levels,
      Number(getFlag(args, '--max-spend-usd') ?? 0.5),
      realDeps()
    );
    return;
  }
  const options = parseIngestArgs(args);
  if (!options.dryRun) requireTool('ffmpeg');
  await runIngest(options, realDeps());
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
