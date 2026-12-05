import fs from 'node:fs';
import path from 'node:path';
import type {
  BriefDrillQuestion,
  BriefIlrLevel,
  BriefTopic,
  DlptChoiceDetail,
  DlptPassageGenre,
  DlptPracticeLevel,
  TargetLanguage,
} from '../src/types.ts';
import {isBriefIlrLevel, isBriefTopic} from '../src/utils/briefLogic.ts';
import {countWords} from '../src/utils/dlptPassage.ts';
import {CHOICE_LETTERS, isDlptQuestionType, isDlptTrapType} from '../src/utils/dlptRules.ts';
import {DLPT_PRACTICE_LEVELS, isDlptPracticeLevel} from '../src/utils/dlptSetup.ts';
import {isSafeFeedUrl} from './feedFetch.ts';
import {log} from './logger.ts';
import {normalizeForSourceMatch} from './textMatch.ts';
import {isDlptPassageGenre, resolveUnitBankAudioPath} from './unitBank.ts';

/**
 * Reviewed real-audio library for DLPT Listening (`server/audio-library/`).
 *
 * - `sources.json`: the license registry. Only sources whose terms were opened and read (status `verified` or
 *   `verified_conditional`, see docs/audio-licenses.md) can be ingested or served.
 * - `manifest.json`: approved clips only. The server serves nothing else.
 * - `audio/`: the clip files (already cut, music and branding removed where required).
 * - `review/`: work in progress from `scripts/audio-ingest.ts` (pending clips and their audio). Never served.
 *
 * The transcript is the passage: it is what the speakers said, checked by a human reviewer. The AI writes only the
 * questions, and those were written offline and approved with the clip. Nothing here calls Gemini.
 */

export const AUDIO_LIBRARY_MANIFEST_VERSION = 1;
/** A DLPT listening passage is at most about 2.5 minutes. */
export const LIBRARY_MAX_CLIP_SEC = 180;
export const LIBRARY_MIN_CLIP_SEC = 1;
export const LIBRARY_MIN_TRANSCRIPT_WORDS = 15;
export const LIBRARY_MAX_TRANSCRIPT_WORDS = 450;

const SAFE_ID = /^[a-z0-9][a-z0-9_-]{1,79}$/;
const SAFE_DIALECT = /^[a-z][a-z_]{1,39}$/;
const SAFE_AUDIO_FILE = /^[a-z0-9][a-z0-9_.-]{0,119}$/i;

export type AudioSourceStatus = 'verified' | 'verified_conditional' | 'blocked' | 'excluded';

export interface AudioSourceConditions {
  /** The terms forbid commercial use: the pilot must stay free and non-commercial. */
  nonCommercial: boolean;
  /** Music in the recording belongs to third parties: every approved clip must be speech only. */
  removeMusic: boolean;
  /** Logos, jingles or other brand identifiers may not be reused. */
  removeBranding: boolean;
  /** Jingles may not be cut or altered, so clips must leave them out entirely. */
  keepJinglesUnmodified: boolean;
  /** Third-party productions carried by the source are under other terms and must not be used. */
  excludeThirdParty: boolean;
  /** Words that may not appear in any question or choice (e.g. "NASA": no "according to NASA" in AI output). */
  forbiddenQuestionTerms: string[];
}

export interface AudioSource {
  id: string;
  name: string;
  languages: TargetLanguage[];
  status: AudioSourceStatus;
  licenseName: string;
  licenseUrl: string;
  termsUrl: string;
  checkedOn: string;
  /** Hosts a clip's `sourceUrl` may point to. */
  hosts: string[];
  author: string;
  /** Credit line shown with every clip from this source. */
  attribution: string;
  conditions: AudioSourceConditions;
  notes?: string;
}

export type AudioClipStatus = 'pending_review' | 'approved' | 'rejected';
export type TranscriptSource = 'official' | 'gemini' | 'human_corrected';

export interface ClipLevelEstimate {
  /** Level the tool suggests to the reviewer (the reviewer's choice goes in `ilrLevel`). */
  suggested: BriefIlrLevel;
  heuristicLevel: BriefIlrLevel;
  modelLevel?: BriefIlrLevel;
  features: Record<string, number>;
  reasons: string[];
}

export interface ClipReview {
  reviewer: string;
  reviewedAt: string;
  transcriptChecked: boolean;
  levelChecked: boolean;
  questionsChecked: boolean;
  notes?: string;
}

/** One clip in `manifest.json` (approved) or `review/pending.json` (any status). */
export interface AudioLibraryClip {
  id: string;
  status: AudioClipStatus;
  language: TargetLanguage;
  dialectId: string;
  ilrLevel: BriefIlrLevel;
  topic: BriefTopic;
  genre: DlptPassageGenre;
  title: string;
  /** English orientation line shown before the clip (what the learner is about to hear, no answers). */
  orientationLine: string;
  summary?: string;
  sourceId: string;
  /** Source name from the registry (filled in when the clip is validated; the registry is the authority). */
  sourceName: string;
  /** Episode or video page the clip was cut from. */
  sourceUrl: string;
  /** Named speaker or programme credit, when known. */
  author?: string;
  /** Copied from the registry when the clip was made, so the record stands on its own. */
  licenseName: string;
  licenseUrl: string;
  attribution: string;
  /** File name inside `audio/` (live) or `review/audio/` (pending). */
  audioFile: string;
  durationSec: number;
  /** Where in the original recording the clip was cut. */
  original: {startSec: number; endSec: number; mediaUrl?: string};
  /** Verbatim transcript of exactly this clip, checked by the reviewer. This is the passage. */
  transcript: string;
  /** The first automatic transcript, kept so the word error rate can be measured after correction. */
  machineTranscript?: string;
  transcriptSource: TranscriptSource;
  levelEstimate?: ClipLevelEstimate;
  /** Questions written offline by the existing pipeline, per practice level. */
  questions: Partial<Record<DlptPracticeLevel, BriefDrillQuestion[]>>;
  processing: {musicRemoved: boolean; brandingRemoved: boolean; jinglesExcluded: boolean; notes?: string};
  review?: ClipReview;
  createdAt: string;
}

export interface AudioLibraryManifest {
  version: number;
  clips: AudioLibraryClip[];
}

export function defaultAudioLibraryDir(): string {
  return path.resolve(process.cwd(), 'server', 'audio-library');
}

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const bool = (v: unknown): boolean => v === true;

// ---------------------------------------------------------------------------
// Source registry
// ---------------------------------------------------------------------------

export function isIngestibleStatus(status: AudioSourceStatus): boolean {
  return status === 'verified' || status === 'verified_conditional';
}

function parseSource(raw: unknown): AudioSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id, 80);
  const status = r.status;
  if (!SAFE_ID.test(id)) return null;
  if (status !== 'verified' && status !== 'verified_conditional' && status !== 'blocked' && status !== 'excluded') {
    return null;
  }
  const languages = Array.isArray(r.languages)
    ? r.languages.filter((l): l is TargetLanguage => l === 'es' || l === 'pt')
    : [];
  const c = (r.conditions && typeof r.conditions === 'object' ? r.conditions : {}) as Record<string, unknown>;
  const source: AudioSource = {
    id,
    name: str(r.name, 120),
    languages,
    status,
    licenseName: str(r.licenseName, 80),
    licenseUrl: str(r.licenseUrl, 300),
    termsUrl: str(r.termsUrl, 300),
    checkedOn: str(r.checkedOn, 20),
    hosts: Array.isArray(r.hosts) ? r.hosts.filter((h): h is string => typeof h === 'string').map((h) => h.trim()) : [],
    author: str(r.author, 160),
    attribution: str(r.attribution, 400),
    conditions: {
      nonCommercial: bool(c.nonCommercial),
      removeMusic: bool(c.removeMusic),
      removeBranding: bool(c.removeBranding),
      keepJinglesUnmodified: bool(c.keepJinglesUnmodified),
      excludeThirdParty: bool(c.excludeThirdParty),
      forbiddenQuestionTerms: Array.isArray(c.forbiddenQuestionTerms)
        ? c.forbiddenQuestionTerms.filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : [],
    },
    ...(typeof r.notes === 'string' ? {notes: r.notes} : {}),
  };
  // An ingestible source must carry everything a learner needs to see: name, license, link and credit line.
  if (isIngestibleStatus(status)) {
    if (!source.name || !source.licenseName || !source.attribution || languages.length === 0) return null;
    if (!isSafeFeedUrl(source.licenseUrl) || !isSafeFeedUrl(source.termsUrl)) return null;
  }
  return source;
}

/** Reads `sources.json`. A malformed entry is dropped (and so can never be ingested or served). */
export function loadAudioSources(libraryDir: string = defaultAudioLibraryDir()): Map<string, AudioSource> {
  const file = path.join(libraryDir, 'sources.json');
  const sources = new Map<string, AudioSource>();
  if (!fs.existsSync(file)) return sources;
  let parsed: unknown;
  try {
    parsed = readJson(file);
  } catch {
    log.warn('audio_library_sources_invalid', {reason: 'invalid_json'});
    return sources;
  }
  const list = (parsed as {sources?: unknown})?.sources;
  if (!Array.isArray(list)) return sources;
  for (const raw of list) {
    const source = parseSource(raw);
    if (source && !sources.has(source.id)) sources.set(source.id, source);
  }
  return sources;
}

// ---------------------------------------------------------------------------
// Question checks
// ---------------------------------------------------------------------------

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every piece of English the AI wrote for one question. */
function questionTexts(q: BriefDrillQuestion): string[] {
  return [
    q.question,
    q.questionEnglish ?? '',
    q.explanation,
    q.rationaleEnglish ?? '',
    ...q.options,
    ...(q.choices ?? []).flatMap((c) => [c.text, c.justification]),
  ];
}

/**
 * True when none of the AI-written text of a question mentions a forbidden term. Used for NASA, whose media rules
 * prohibit attributing AI output to NASA ("according to NASA"). The audio itself is still credited to NASA.
 */
export function questionAvoidsTerms(q: BriefDrillQuestion, terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  const pattern = new RegExp(`\\b(${terms.map(escapeRegExp).join('|')})\\b`, 'i');
  return !questionTexts(q).some((t) => pattern.test(t));
}

/** The NASA rule as a named check (see docs/audio-licenses.md, section 2). */
export function nasaSafeQuestion(q: BriefDrillQuestion): boolean {
  return questionAvoidsTerms(q, ['NASA']);
}

/**
 * Re-checks one stored question: shape, a single correct answer, and a sourceQuote that occurs word for word in the
 * clip's transcript. Stored questions were checked when written; this stops a hand-edited manifest from serving a
 * question whose evidence is not in what the learner hears.
 */
export function storedQuestionProblem(
  raw: unknown,
  transcript: string,
  forbiddenTerms: readonly string[]
): string | null {
  if (!raw || typeof raw !== 'object') return 'not an object';
  const q = raw as BriefDrillQuestion;
  if (typeof q.question !== 'string' || q.question.trim().length < 8) return 'question too short';
  if (q.questionType !== undefined && !isDlptQuestionType(q.questionType)) return 'invalid questionType';
  if (
    !Array.isArray(q.options) ||
    q.options.length !== 4 ||
    q.options.some((o) => typeof o !== 'string' || !o.trim())
  ) {
    return 'needs exactly 4 options';
  }
  if (!Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex > 3) return 'invalid correctIndex';
  if (typeof q.explanation !== 'string') return 'missing explanation';
  if (q.choices !== undefined) {
    if (!Array.isArray(q.choices) || q.choices.length !== 4) return 'choices must have 4 entries';
    const correct = q.choices.filter((c: DlptChoiceDetail) => c?.isCorrect === true);
    if (correct.length !== 1 || !q.choices[q.correctIndex]?.isCorrect) return 'choices disagree with correctIndex';
    for (let i = 0; i < 4; i += 1) {
      const c = q.choices[i];
      if (c.label !== CHOICE_LETTERS[i] || c.text !== q.options[i]) return 'choices disagree with options';
      if (!c.isCorrect && !isDlptTrapType(c.trapType)) return 'wrong choice without a trap type';
    }
  }
  const quote = normalizeForSourceMatch(q.sourceQuote ?? '');
  if (quote.length < 6 || !normalizeForSourceMatch(transcript).includes(quote)) {
    return 'sourceQuote is not word for word in the transcript';
  }
  if (!questionAvoidsTerms(q, forbiddenTerms)) return 'mentions a term the source forbids in AI-written text';
  return null;
}

// ---------------------------------------------------------------------------
// Clip validation
// ---------------------------------------------------------------------------

export interface ClipValidationOptions {
  sources: ReadonlyMap<string, AudioSource>;
  /** Folder that holds `audioFile` under an `audio/` subfolder. Omit to skip the file check. */
  audioBaseDir?: string;
  /** Live manifest: the clip must be approved, with a complete review. */
  requireApproved: boolean;
}

export type ClipValidationResult = {ok: true; clip: AudioLibraryClip} | {ok: false; id: string; reasons: string[]};

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Validates one clip record. Returns every problem found (not just the first) so a reviewer can fix a sheet in one
 * pass. A clip that fails is never served.
 */
export function validateClip(raw: unknown, options: ClipValidationOptions): ClipValidationResult {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const id = str(r.id, 80);
  const reasons: string[] = [];
  const fail = (reason: string) => reasons.push(reason);

  if (!SAFE_ID.test(id)) fail('id must be 2-80 lowercase letters, digits, - or _');
  const status = r.status;
  if (status !== 'pending_review' && status !== 'approved' && status !== 'rejected') fail('invalid status');
  if (options.requireApproved && status !== 'approved') fail('not approved by a reviewer');

  const language = r.language;
  if (language !== 'es' && language !== 'pt') fail('language must be es or pt');
  const dialectId = str(r.dialectId, 40);
  if (!SAFE_DIALECT.test(dialectId)) fail('invalid dialectId');
  if (!isBriefIlrLevel(r.ilrLevel)) fail('invalid ilrLevel');
  if (!isBriefTopic(r.topic)) fail('invalid topic');
  if (!isDlptPassageGenre(r.genre)) fail('invalid genre');

  const title = str(r.title, 200);
  const orientationLine = str(r.orientationLine, 220);
  if (!title) fail('missing title');
  if (orientationLine.length < 10) fail('missing orientationLine');

  // License: the source must be in the registry with a verified status, and serve this language.
  const sourceId = str(r.sourceId, 80);
  const source = options.sources.get(sourceId);
  if (!source) {
    fail(`unknown source "${sourceId}"`);
  } else {
    if (!isIngestibleStatus(source.status)) fail(`source "${sourceId}" is ${source.status}, not verified`);
    if ((language === 'es' || language === 'pt') && !source.languages.includes(language)) {
      fail(`source "${sourceId}" is not registered for ${String(language)}`);
    }
  }

  const sourceUrl = str(r.sourceUrl, 500);
  if (!isSafeFeedUrl(sourceUrl)) {
    fail('sourceUrl must be a public http(s) link to the original');
  } else if (source && source.hosts.length > 0 && !source.hosts.includes(hostOf(sourceUrl))) {
    fail(`sourceUrl host ${hostOf(sourceUrl)} is not one of ${source.id}'s hosts`);
  }
  const licenseName = str(r.licenseName, 80);
  const licenseUrl = str(r.licenseUrl, 300);
  const attribution = str(r.attribution, 400);
  if (!licenseName || !isSafeFeedUrl(licenseUrl)) fail('missing licenseName or licenseUrl');
  if (attribution.length < 10) fail('missing attribution');
  if (source && licenseName && licenseName !== source.licenseName) fail('licenseName does not match the registry');

  // Audio file and timing.
  const audioFile = str(r.audioFile, 120);
  if (!SAFE_AUDIO_FILE.test(audioFile) || audioFile.includes('..')) fail('audioFile must be a plain file name');
  const durationSec = typeof r.durationSec === 'number' && Number.isFinite(r.durationSec) ? r.durationSec : 0;
  if (durationSec < LIBRARY_MIN_CLIP_SEC || durationSec > LIBRARY_MAX_CLIP_SEC) {
    fail(`durationSec must be ${LIBRARY_MIN_CLIP_SEC}-${LIBRARY_MAX_CLIP_SEC}`);
  }
  const original = (r.original && typeof r.original === 'object' ? r.original : {}) as Record<string, unknown>;
  const startSec = typeof original.startSec === 'number' ? original.startSec : -1;
  const endSec = typeof original.endSec === 'number' ? original.endSec : -1;
  if (!(startSec >= 0 && endSec > startSec)) fail('original.startSec/endSec missing or out of order');

  let resolvedAudio: {filePath: string; mimeType: string} | null = null;
  if (options.audioBaseDir && SAFE_AUDIO_FILE.test(audioFile)) {
    resolvedAudio = resolveUnitBankAudioPath(options.audioBaseDir, audioFile);
    if (!resolvedAudio) fail('audio file missing, unsafe, unsupported or too large');
  }

  // The passage: a verbatim transcript, never rewritten.
  const transcript = typeof r.transcript === 'string' ? r.transcript.trim() : '';
  const words = countWords(transcript);
  if (words < LIBRARY_MIN_TRANSCRIPT_WORDS || words > LIBRARY_MAX_TRANSCRIPT_WORDS) {
    fail(`transcript must be ${LIBRARY_MIN_TRANSCRIPT_WORDS}-${LIBRARY_MAX_TRANSCRIPT_WORDS} words (has ${words})`);
  }
  const transcriptSource = r.transcriptSource;
  if (transcriptSource !== 'official' && transcriptSource !== 'gemini' && transcriptSource !== 'human_corrected') {
    fail('invalid transcriptSource');
  }

  // License conditions that the processing must meet.
  const processing = (r.processing && typeof r.processing === 'object' ? r.processing : {}) as Record<string, unknown>;
  if (source?.conditions.removeMusic && !bool(processing.musicRemoved)) fail(`${source.id} requires music removed`);
  if (source?.conditions.removeBranding && !bool(processing.brandingRemoved)) {
    fail(`${source.id} requires branding removed`);
  }
  if (source?.conditions.keepJinglesUnmodified && !bool(processing.jinglesExcluded)) {
    fail(`${source.id} requires jingles left out entirely`);
  }

  // Questions, per practice level.
  const forbidden = source?.conditions.forbiddenQuestionTerms ?? [];
  // Title, orientation line and summary are AI-drafted too: the same wording rule applies to them.
  if (forbidden.length > 0) {
    const pattern = new RegExp(`\\b(${forbidden.map(escapeRegExp).join('|')})\\b`, 'i');
    if ([title, orientationLine, str(r.summary, 400)].some((t) => pattern.test(t))) {
      fail('title, orientationLine or summary mentions a term the source forbids in AI-written text');
    }
  }
  const rawQuestions = (r.questions && typeof r.questions === 'object' ? r.questions : {}) as Record<string, unknown>;
  const questions: Partial<Record<DlptPracticeLevel, BriefDrillQuestion[]>> = {};
  for (const [levelKey, list] of Object.entries(rawQuestions)) {
    if (!isDlptPracticeLevel(levelKey)) {
      fail(`questions: "${levelKey}" is not a practice level`);
      continue;
    }
    if (!Array.isArray(list) || list.length === 0) {
      fail(`questions[${levelKey}] is empty`);
      continue;
    }
    const kept: BriefDrillQuestion[] = [];
    list.forEach((q, i) => {
      const problem = storedQuestionProblem(q, transcript, forbidden);
      if (problem) fail(`questions[${levelKey}][${i}]: ${problem}`);
      else kept.push({...(q as BriefDrillQuestion), id: `q-${id}-${levelKey}-${i + 1}`});
    });
    if (kept.length > 0) questions[levelKey] = kept;
  }
  if (Object.keys(questions).length === 0) fail('no questions for any level');

  // Review: a live clip needs a named reviewer who checked transcript, level and questions.
  const rv = (r.review && typeof r.review === 'object' ? r.review : null) as Record<string, unknown> | null;
  let review: ClipReview | undefined;
  if (rv) {
    review = {
      reviewer: str(rv.reviewer, 80),
      reviewedAt: str(rv.reviewedAt, 40),
      transcriptChecked: bool(rv.transcriptChecked),
      levelChecked: bool(rv.levelChecked),
      questionsChecked: bool(rv.questionsChecked),
      ...(typeof rv.notes === 'string' && rv.notes.trim() ? {notes: rv.notes.trim().slice(0, 1000)} : {}),
    };
  }
  if (status === 'approved') {
    if (!review?.reviewer || Number.isNaN(Date.parse(review.reviewedAt))) fail('approved without reviewer and date');
    else if (!review.transcriptChecked || !review.levelChecked || !review.questionsChecked) {
      fail('approved without transcript, level and question checks');
    }
  }

  if (reasons.length > 0) return {ok: false, id: id || '(no id)', reasons};

  const clip: AudioLibraryClip = {
    id,
    status: status as AudioClipStatus,
    language: language as TargetLanguage,
    dialectId,
    ilrLevel: r.ilrLevel as BriefIlrLevel,
    topic: r.topic as BriefTopic,
    genre: r.genre as DlptPassageGenre,
    title,
    orientationLine,
    ...(str(r.summary, 400) ? {summary: str(r.summary, 400)} : {}),
    sourceId,
    sourceName: source?.name ?? sourceId,
    sourceUrl,
    ...(str(r.author, 160) ? {author: str(r.author, 160)} : {}),
    licenseName,
    licenseUrl,
    attribution,
    audioFile,
    durationSec,
    original: {
      startSec,
      endSec,
      ...(typeof original.mediaUrl === 'string' ? {mediaUrl: original.mediaUrl} : {}),
    },
    transcript,
    ...(typeof r.machineTranscript === 'string' ? {machineTranscript: r.machineTranscript} : {}),
    transcriptSource: transcriptSource as TranscriptSource,
    ...(r.levelEstimate && typeof r.levelEstimate === 'object'
      ? {levelEstimate: r.levelEstimate as ClipLevelEstimate}
      : {}),
    questions,
    processing: {
      musicRemoved: bool(processing.musicRemoved),
      brandingRemoved: bool(processing.brandingRemoved),
      jinglesExcluded: bool(processing.jinglesExcluded),
      ...(typeof processing.notes === 'string' ? {notes: processing.notes} : {}),
    },
    ...(review ? {review} : {}),
    createdAt: str(r.createdAt, 40) || new Date(0).toISOString(),
  };
  return {ok: true, clip};
}

/** Reads a manifest file's `clips` array (live or review). Throws on unreadable JSON. */
export function readManifestClips(file: string): unknown[] {
  if (!fs.existsSync(file)) return [];
  const parsed = readJson(file) as {version?: unknown; clips?: unknown};
  if (parsed.version !== AUDIO_LIBRARY_MANIFEST_VERSION) {
    throw new Error(`${path.basename(file)}: version must be ${AUDIO_LIBRARY_MANIFEST_VERSION}`);
  }
  return Array.isArray(parsed.clips) ? parsed.clips : [];
}

export function writeManifest(file: string, clips: readonly AudioLibraryClip[]): void {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const body: AudioLibraryManifest = {version: AUDIO_LIBRARY_MANIFEST_VERSION, clips: [...clips]};
  fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/**
 * Where approved clip audio lives. The pilot keeps it in the repo folder (`LocalAudioStore`). A Cloud Storage store
 * can implement the same two methods later without touching the DLPT code.
 */
export interface AudioStore {
  /** Server-side check that the clip's file exists and is safe to serve. */
  has(audioFile: string): boolean;
  read(audioFile: string): Promise<{buffer: Buffer; mimeType: string}>;
}

export class LocalAudioStore implements AudioStore {
  private readonly baseDir: string;

  /** `baseDir` holds an `audio/` folder; files never resolve outside it (symlinks included). */
  constructor(baseDir: string) {
    this.baseDir = baseDir;
  }

  public has(audioFile: string): boolean {
    return resolveUnitBankAudioPath(this.baseDir, audioFile) !== null;
  }

  public async read(audioFile: string): Promise<{buffer: Buffer; mimeType: string}> {
    const resolved = resolveUnitBankAudioPath(this.baseDir, audioFile);
    if (!resolved) throw new Error('Audio clip is not available.');
    return {buffer: await fs.promises.readFile(resolved.filePath), mimeType: resolved.mimeType};
  }
}

// ---------------------------------------------------------------------------
// Loading the live library
// ---------------------------------------------------------------------------

export interface AudioLibraryLoadResult {
  clips: AudioLibraryClip[];
  skipped: Array<{id: string; reasons: string[]}>;
  sources: Map<string, AudioSource>;
}

/**
 * Loads the approved clips from `<libraryDir>/manifest.json`. Anything that fails validation is skipped and logged
 * (ids and reasons only), never served, and never stops the server from starting.
 */
export function loadAudioLibrary(libraryDir: string = defaultAudioLibraryDir()): AudioLibraryLoadResult {
  const sources = loadAudioSources(libraryDir);
  let raw: unknown[];
  try {
    raw = readManifestClips(path.join(libraryDir, 'manifest.json'));
  } catch (err) {
    log.warn('audio_library_manifest_invalid', {reason: err instanceof Error ? err.message : 'unreadable'});
    return {clips: [], skipped: [{id: 'manifest.json', reasons: ['unreadable']}], sources};
  }
  const clips: AudioLibraryClip[] = [];
  const skipped: Array<{id: string; reasons: string[]}> = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const result = validateClip(entry, {sources, audioBaseDir: libraryDir, requireApproved: true});
    if (!result.ok) {
      skipped.push({id: result.id, reasons: result.reasons});
      continue;
    }
    if (seen.has(result.clip.id)) {
      skipped.push({id: result.clip.id, reasons: ['duplicate id']});
      continue;
    }
    seen.add(result.clip.id);
    clips.push(result.clip);
  }
  if (skipped.length > 0) {
    log.warn('audio_library_clips_skipped', {
      count: skipped.length,
      ids: skipped
        .map((s) => s.id)
        .slice(0, 20)
        .join(','),
    });
  }
  log.info('audio_library_loaded', {clips: clips.length, skipped: skipped.length});
  return {clips, skipped, sources};
}

/** Practice levels a clip has approved questions for, in level order. */
export function preparedLevels(clip: Pick<AudioLibraryClip, 'questions'>): DlptPracticeLevel[] {
  return DLPT_PRACTICE_LEVELS.filter((level) => (clip.questions[level]?.length ?? 0) > 0);
}
