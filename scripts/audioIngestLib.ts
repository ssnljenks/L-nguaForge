/**
 * Pure helpers for the offline audio-library tools (scripts/audio-ingest.ts, audio-review.ts, audio-wer.ts).
 * No network, no Gemini, no ffmpeg here: everything is deterministic and unit-tested in audioIngestLib.test.ts.
 */
import type {BriefIlrLevel, DlptPracticeLevel, TargetLanguage} from '../src/types.ts';
import {countWords, excerptWordTarget, minPassageWords} from '../src/utils/dlptPassage.ts';
import {LIBRARY_MAX_CLIP_SEC} from '../server/audioLibrary.ts';
import {normalizeForSourceMatch} from '../server/textMatch.ts';

// ---------------------------------------------------------------------------
// Timed segments (what the transcriber returns for a whole episode)
// ---------------------------------------------------------------------------

/**
 * speech: someone talking in the target language. music, jingle, branding (station or programme identifiers, logos
 * read out), other_language (e.g. English commentary in a teaching video), silence, noise.
 */
export type SegmentKind = 'speech' | 'music' | 'jingle' | 'branding' | 'other_language' | 'silence' | 'noise';

export interface TimedSegment {
  startSec: number;
  endSec: number;
  kind: SegmentKind;
  /** Verbatim words (speech only). */
  text: string;
  speaker?: string;
  /** True when music plays under the speech. Such speech is never used for a source that requires music removed. */
  musicUnderSpeech?: boolean;
}

const SEGMENT_KINDS: ReadonlySet<string> = new Set([
  'speech',
  'music',
  'jingle',
  'branding',
  'other_language',
  'silence',
  'noise',
]);

/** Cleans and orders whatever the model returned; drops anything malformed. */
export function normalizeSegments(raw: unknown, durationSec: number): TimedSegment[] {
  if (!Array.isArray(raw)) return [];
  const out: TimedSegment[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const s = r as Record<string, unknown>;
    const start = Number(s.startSec);
    const end = Number(s.endSec);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) continue;
    const kind = typeof s.kind === 'string' && SEGMENT_KINDS.has(s.kind) ? (s.kind as SegmentKind) : 'noise';
    const text = typeof s.text === 'string' ? s.text.replace(/\s+/g, ' ').trim() : '';
    out.push({
      startSec: Math.min(start, durationSec),
      endSec: Math.min(end, durationSec || end),
      kind: kind === 'speech' && !text ? 'noise' : kind,
      text: kind === 'speech' ? text : '',
      ...(typeof s.speaker === 'string' && s.speaker.trim() ? {speaker: s.speaker.trim().slice(0, 60)} : {}),
      ...(s.musicUnderSpeech === true ? {musicUnderSpeech: true} : {}),
    });
  }
  return out.filter((s) => s.endSec > s.startSec).sort((a, b) => a.startSec - b.startSec);
}

// ---------------------------------------------------------------------------
// Cutting: DLPT-length clips at sentence boundaries, never across music or branding
// ---------------------------------------------------------------------------

export interface PlannedClip {
  /** Cut points in the original recording, padded slightly but never into a neighbouring non-speech segment. */
  startSec: number;
  endSec: number;
  segments: TimedSegment[];
  text: string;
  words: number;
}

export interface PlanOptions {
  language: TargetLanguage;
  /** Level whose DLPT passage length the clips aim for. */
  targetLevel: BriefIlrLevel;
  /** Source requires music removed: speech with music underneath is unusable. */
  removeMusic: boolean;
  maxClips: number;
  /** Speech segments further apart than this are not joined (a pause this long usually means a cut or a new item). */
  maxGapSec?: number;
  padSec?: number;
}

/** Word range a listening clip may have at a level: the level's minimum up to the level's target plus 40% (capped). */
export function clipWordRange(
  level: BriefIlrLevel,
  language: TargetLanguage
): {min: number; target: number; max: number} {
  const target = excerptWordTarget(level, 'listening', language);
  const cap = excerptWordTarget('3+', 'listening', language);
  return {min: minPassageWords(level, 'listening'), target, max: Math.min(cap, Math.round(target * 1.4))};
}

function usable(seg: TimedSegment, removeMusic: boolean): boolean {
  return seg.kind === 'speech' && Boolean(seg.text) && !(removeMusic && seg.musicUnderSpeech);
}

/**
 * Splits the recording into runs of usable speech (anything else, or a long pause, ends a run), then cuts each run
 * greedily into clips near the level's target length. Clips start and end on segment (sentence) boundaries, so the
 * transcript of a clip is exactly the words of its segments. Nothing that is not usable speech is ever inside a clip.
 */
export function planClips(segments: readonly TimedSegment[], options: PlanOptions): PlannedClip[] {
  const maxGap = options.maxGapSec ?? 2.5;
  const pad = options.padSec ?? 0.2;
  const range = clipWordRange(options.targetLevel, options.language);
  const sorted = [...segments].sort((a, b) => a.startSec - b.startSec);

  const runs: number[][] = [];
  let current: number[] = [];
  sorted.forEach((seg, i) => {
    const prev = current.length ? sorted[current[current.length - 1]] : null;
    if (!usable(seg, options.removeMusic)) {
      if (current.length) runs.push(current);
      current = [];
      return;
    }
    if (prev && seg.startSec - prev.endSec > maxGap) {
      runs.push(current);
      current = [];
    }
    current.push(i);
  });
  if (current.length) runs.push(current);

  const clips: PlannedClip[] = [];
  for (const run of runs) {
    let i = 0;
    while (i < run.length && clips.length < options.maxClips) {
      let words = 0;
      let j = i;
      let best = -1;
      while (j < run.length) {
        const seg = sorted[run[j]];
        const nextWords = words + countWords(seg.text);
        const duration = seg.endSec - sorted[run[i]].startSec;
        if (nextWords > range.max || duration > LIBRARY_MAX_CLIP_SEC) break;
        words = nextWords;
        if (words >= range.min) best = j;
        if (words >= range.target) break;
        j += 1;
      }
      if (best < 0) {
        i += 1;
        continue;
      }
      const segs = run.slice(i, best + 1).map((k) => sorted[k]);
      const firstIdx = run[i];
      const lastIdx = run[best];
      const before = firstIdx > 0 ? sorted[firstIdx - 1].endSec : 0;
      const after = lastIdx + 1 < sorted.length ? sorted[lastIdx + 1].startSec : Number.POSITIVE_INFINITY;
      const startSec = Math.max(before, segs[0].startSec - pad, 0);
      const endSec = Math.min(after, segs[segs.length - 1].endSec + pad);
      const text = segs.map((s) => s.text).join(' ');
      clips.push({
        // Rounded inward, so rounding can never move a cut into the neighbouring music or jingle.
        startSec: Math.ceil(startSec * 100) / 100,
        endSec: Math.floor(endSec * 100) / 100,
        segments: segs,
        text,
        words: countWords(text),
      });
      i = best + 1;
    }
  }
  return clips;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** ffmpeg arguments that cut one clip to a small mono MP3 with short fades (no clicks at the cut points). */
export function ffmpegCutArgs(input: string, output: string, startSec: number, endSec: number): string[] {
  const dur = Math.max(0.5, endSec - startSec);
  const fade = Math.min(0.08, dur / 4);
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-ss',
    startSec.toFixed(2),
    '-t',
    dur.toFixed(2),
    '-i',
    input,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '44100',
    '-b:a',
    '64k',
    '-af',
    `afade=t=in:d=${fade.toFixed(2)},afade=t=out:st=${(dur - fade).toFixed(2)}:d=${fade.toFixed(2)}`,
    output,
  ];
}

// ---------------------------------------------------------------------------
// Official transcripts
// ---------------------------------------------------------------------------

/**
 * Removes what is not speech from a publisher transcript: bracketed cues ("[Música ...]", "(risas)") and speaker
 * labels at the start of a line ("HOST NOELIA GONZÁLEZ:", "Entrevistador:").
 */
export function cleanOfficialTranscript(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:m[uú]sica|risas?|aplausos|inaudible|music|laughter)[^)]*\)/gi, ' ')
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[\p{Lu}][\p{Lu}\p{L}.'’\- ]{1,60}:\s*/u, '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Word-level edit distance divided by reference length (accents, case and punctuation ignored). */
export function wordErrorRate(reference: string, hypothesis: string): number {
  const ref = normalizeForSourceMatch(reference).split(' ').filter(Boolean);
  const hyp = normalizeForSourceMatch(hypothesis).split(' ').filter(Boolean);
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1;
  return editDistance(ref, hyp) / ref.length;
}

export function editDistance(a: readonly string[], b: readonly string[]): number {
  let prev = Array.from({length: b.length + 1}, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

export const OFFICIAL_MATCH_MAX_WER = 0.2;

/**
 * Finds the stretch of the official transcript that matches one clip's machine transcript. Returns the publisher's
 * own words (original spelling and punctuation) when the match is close enough, else null (keep the machine text
 * and let the reviewer correct it). The official text is never used for a clip it does not match.
 */
export function matchOfficialTranscript(
  machineText: string,
  officialText: string,
  maxWer = OFFICIAL_MATCH_MAX_WER
): {text: string; wer: number} | null {
  const cleaned = cleanOfficialTranscript(officialText);
  const original = cleaned.split(' ').filter(Boolean);
  const norm = original.map((w) => normalizeForSourceMatch(w));
  const machine = normalizeForSourceMatch(machineText).split(' ').filter(Boolean);
  if (machine.length < 4 || norm.length < 4) return null;

  const anchors = new Set<number>();
  for (let k = 0; k <= Math.min(3, machine.length - 4); k += 1) {
    const gram = machine.slice(k, k + 4).join(' ');
    for (let s = 0; s + 4 <= norm.length; s += 1) {
      if (norm.slice(s, s + 4).join(' ') === gram) anchors.add(Math.max(0, s - k));
    }
  }
  let best: {start: number; end: number; wer: number} | null = null;
  const minLen = Math.max(4, Math.floor(machine.length * 0.8));
  const maxLen = Math.ceil(machine.length * 1.2);
  for (const start of anchors) {
    for (let len = minLen; len <= maxLen && start + len <= norm.length; len += 1) {
      const window = norm.slice(start, start + len).filter(Boolean);
      const wer = editDistance(window, machine) / Math.max(1, window.length);
      if (!best || wer < best.wer) best = {start, end: start + len, wer};
    }
  }
  if (!best || best.wer > maxWer) return null;
  return {text: original.slice(best.start, best.end).join(' '), wer: round2(best.wer)};
}

// ---------------------------------------------------------------------------
// ILR level estimate (advisory; the reviewer decides)
// ---------------------------------------------------------------------------

const SUBORDINATORS: Record<TargetLanguage, string[]> = {
  es: [
    'que',
    'porque',
    'aunque',
    'cuando',
    'si',
    'mientras',
    'donde',
    'cuyo',
    'cuya',
    'pues',
    'sino',
    'según',
    'sin embargo',
    'por lo tanto',
    'a pesar de',
  ],
  pt: [
    'que',
    'porque',
    'embora',
    'quando',
    'se',
    'enquanto',
    'onde',
    'cujo',
    'cuja',
    'pois',
    'senão',
    'segundo',
    'no entanto',
    'portanto',
    'apesar de',
  ],
};

export interface LevelFeatures {
  wordsPerMinute: number;
  meanSentenceWords: number;
  subordinatorsPer100: number;
  longWordShare: number;
  typeTokenRatio: number;
}

export function levelFeatures(text: string, durationSec: number, language: TargetLanguage): LevelFeatures {
  const words = normalizeForSourceMatch(text).split(' ').filter(Boolean);
  const sentences = text.split(/[.!?…]+/).filter((s) => s.trim().length > 0);
  const joined = ` ${words.join(' ')} `;
  const subs = SUBORDINATORS[language].reduce(
    (n, w) => n + (joined.match(new RegExp(` ${normalizeForSourceMatch(w)} `, 'g'))?.length ?? 0),
    0
  );
  const sample = words.slice(0, 100);
  return {
    wordsPerMinute: durationSec > 0 ? round2((words.length / durationSec) * 60) : 0,
    meanSentenceWords: round2(words.length / Math.max(1, sentences.length)),
    subordinatorsPer100: round2((subs / Math.max(1, words.length)) * 100),
    longWordShare: round2(words.filter((w) => w.length >= 9).length / Math.max(1, words.length)),
    typeTokenRatio: round2(new Set(sample).size / Math.max(1, sample.length)),
  };
}

const band = (v: number, cuts: [number, number, number]) => (v < cuts[0] ? 0 : v < cuts[1] ? 1 : v < cuts[2] ? 2 : 3);

/** Rough level from surface features: speech rate, sentence length, subordination, long words, vocabulary range. */
export function heuristicLevel(f: LevelFeatures): {level: BriefIlrLevel; reasons: string[]} {
  const parts: Array<[string, number]> = [
    [`speech rate ${f.wordsPerMinute} words/min`, band(f.wordsPerMinute, [110, 140, 170])],
    [`mean sentence ${f.meanSentenceWords} words`, band(f.meanSentenceWords, [10, 16, 24])],
    [`${f.subordinatorsPer100} subordinators per 100 words`, band(f.subordinatorsPer100, [2, 4, 6])],
    [`${Math.round(f.longWordShare * 100)}% long words`, band(f.longWordShare, [0.06, 0.1, 0.14])],
    [`type-token ratio ${f.typeTokenRatio}`, band(f.typeTokenRatio, [0.45, 0.55, 0.65])],
  ];
  const score = parts.reduce((n, [, b]) => n + b, 0);
  const level: BriefIlrLevel = score <= 2 ? '1' : score <= 4 ? '1+' : score <= 7 ? '2' : score <= 9 ? '2+' : '3';
  return {level, reasons: parts.map(([label, b]) => `${label} (${['low', 'moderate', 'high', 'very high'][b]})`)};
}

const RANKS: BriefIlrLevel[] = ['1', '1+', '2', '2+', '3', '3+'];

/** The level suggested to the reviewer: the model's rating when it has one, with a warning when the two disagree. */
export function suggestLevel(
  heuristic: BriefIlrLevel,
  model: BriefIlrLevel | undefined
): {suggested: BriefIlrLevel; note?: string} {
  if (!model) return {suggested: heuristic};
  const gap = Math.abs(RANKS.indexOf(model) - RANKS.indexOf(heuristic));
  return gap > 1
    ? {suggested: model, note: `Model says ${model}, surface features say ${heuristic}: decide by listening.`}
    : {suggested: model};
}

/** Practice levels the DLPT tab offers (1 to 3); a 3+ estimate is served as 3. */
export function toPracticeLevelValue(level: BriefIlrLevel): DlptPracticeLevel {
  return level === '3+' ? '3' : level;
}

// ---------------------------------------------------------------------------
// Cost estimate and spend cap
// ---------------------------------------------------------------------------

/**
 * Prices from the Gemini pricing page (checked 5 Dec 2026). gemini-3.8-flash doubles on 1 Jan 2027.
 * Update these if Google changes them; the dry run prints which prices it used.
 */
export const PRICES = {
  transcribePerAudioMinute: 0.003,
  transcribePerOutputMinute: 0.002,
  flashInputPerMTok: (date: Date) => (date < new Date('2027-01-01T00:00:00Z') ? 0.75 : 1.5),
  flashOutputPerMTok: (date: Date) => (date < new Date('2027-01-01T00:00:00Z') ? 3.75 : 7.5),
};

/** Upper-bound token use per call, used both for the estimate and to reserve budget before each call. */
export const CALL_TOKENS = {
  describe: {input: 2_500, output: 1_200},
  questions: {input: 3_500, output: 4_000},
  verify: {input: 3_000, output: 1_500},
};

export function flashCost(inputTokens: number, outputTokens: number, date = new Date()): number {
  return (inputTokens / 1e6) * PRICES.flashInputPerMTok(date) + (outputTokens / 1e6) * PRICES.flashOutputPerMTok(date);
}

export function transcribeCost(audioSec: number): number {
  const min = audioSec / 60;
  return min * (PRICES.transcribePerAudioMinute + PRICES.transcribePerOutputMinute);
}

export interface CostEstimate {
  transcribeUsd: number;
  describeUsd: number;
  questionsUsd: number;
  totalUsd: number;
  clips: number;
  levelsPerClip: number;
}

/**
 * Worst-case cost of one ingest: transcribing the whole input, then for each clip one describe-and-rate call and,
 * per level, the question pipeline's maximum of 3 calls (generate, verify, one regeneration).
 */
export function estimateCost(audioSec: number, clips: number, levelsPerClip: number, date = new Date()): CostEstimate {
  const transcribeUsd = transcribeCost(audioSec);
  const describeUsd = clips * flashCost(CALL_TOKENS.describe.input, CALL_TOKENS.describe.output, date);
  const perLevel =
    2 * flashCost(CALL_TOKENS.questions.input, CALL_TOKENS.questions.output, date) +
    flashCost(CALL_TOKENS.verify.input, CALL_TOKENS.verify.output, date);
  const questionsUsd = clips * levelsPerClip * perLevel;
  const r = (n: number) => Math.round(n * 10_000) / 10_000;
  return {
    transcribeUsd: r(transcribeUsd),
    describeUsd: r(describeUsd),
    questionsUsd: r(questionsUsd),
    totalUsd: r(transcribeUsd + describeUsd + questionsUsd),
    clips,
    levelsPerClip,
  };
}

export class SpendCapError extends Error {}

/**
 * Keeps a run under `capUsd`. Before each call the caller reserves that call's worst case; afterwards it settles the
 * actual cost (from the token counts Gemini reports, or the reservation when none are reported). A call that could
 * push the total over the cap is never made.
 */
export class SpendTracker {
  public readonly capUsd: number;
  private spent = 0;
  private reserved = 0;

  constructor(capUsd: number) {
    this.capUsd = capUsd;
  }

  public reserve(worstCaseUsd: number, label: string): void {
    if (this.spent + this.reserved + worstCaseUsd > this.capUsd + 1e-9) {
      throw new SpendCapError(
        `Spend cap reached before "${label}": spent $${this.spent.toFixed(4)}, this call could cost up to $${worstCaseUsd.toFixed(4)}, cap $${this.capUsd.toFixed(2)}. Raise --max-spend-usd to continue.`
      );
    }
    this.reserved += worstCaseUsd;
  }

  public settle(reservedUsd: number, actualUsd: number): void {
    this.reserved = Math.max(0, this.reserved - reservedUsd);
    this.spent += actualUsd;
  }

  public get spentUsd(): number {
    return Math.round(this.spent * 10_000) / 10_000;
  }
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export function getFlag(args: readonly string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx < 0 || idx + 1 >= args.length || args[idx + 1].startsWith('--')) return undefined;
  return args[idx + 1];
}

export function slugify(text: string, max = 48): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
}

export function parseLevels(value: string | undefined): DlptPracticeLevel[] | null {
  if (!value) return null;
  const levels = value.split(',').map((l) => l.trim());
  const valid = levels.filter((l): l is DlptPracticeLevel => ['1', '1+', '2', '2+', '3'].includes(l));
  return valid.length === levels.length && valid.length > 0 ? [...new Set(valid)] : null;
}
