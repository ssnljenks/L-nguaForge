import fs from 'node:fs';
import path from 'node:path';
import type {BriefIlrLevel, BriefTopic, DlptPassageGenre, MilitaryDomain, TargetLanguage} from '../src/types.ts';
import {isBriefIlrLevel, isBriefTopic} from '../src/utils/briefLogic.ts';
import {isMilitaryDomain} from '../src/utils/ilrLogic.ts';
import {mimeTypeForAudioExtension} from './audioFetch.ts';
import {isSafeFeedUrl} from './feedFetch.ts';
import {log} from './logger.ts';

/**
 * Repo-managed Shared Unit Content Bank (`server/unit-bank/`).
 *
 * Any audio or reading clip committed to `server/unit-bank/audio/` and listed in `server/unit-bank/manifest.json`
 * is automatically loaded on server startup and shared with every learner in the unit.
 *
 * Security invariants:
 * - Audio filenames MUST resolve strictly inside `<bankDir>/audio/` after `path.resolve` AND `fs.realpathSync`.
 * - Path traversal (`../`), absolute paths, symlinks escaping `audio/`, unsupported extensions, and oversized
 *   files (> 25 MB) are rejected and skipped safely without crashing startup.
 */

export const UNIT_BANK_MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const SAFE_ENTRY_ID = /^[a-zA-Z0-9_-]{2,80}$/;

const VALID_GENRES: ReadonlySet<DlptPassageGenre> = new Set([
  'news_broadcast',
  'radio_report',
  'interview',
  'dialogue',
  'announcement',
  'commentary',
  'article',
]);

export function isDlptPassageGenre(value: unknown): value is DlptPassageGenre {
  return typeof value === 'string' && VALID_GENRES.has(value as DlptPassageGenre);
}

export interface UnitBankManifestEntry {
  id: string;
  title: string;
  language: TargetLanguage;
  dialectId: string;
  ilrLevel: BriefIlrLevel;
  topic: BriefTopic;
  genre?: DlptPassageGenre;
  mediaType: 'audio' | 'text';
  sourceName: string;
  sourceUrl?: string;
  author?: string;
  licenseName?: string;
  licenseUrl?: string;
  publishedAt?: string;
  orientationLine: string;
  summary?: string;
  matchingDomains?: MilitaryDomain[];
  /** Relative filename inside `server/unit-bank/audio/` (required when mediaType === 'audio'). */
  audioFile?: string;
  /** Optional clip window in seconds (0 <= startSec < endSec). */
  startSec?: number;
  endSec?: number;
  /** Optional pre-verified verbatim transcript (for audio) or full reading text (required for text). */
  transcript?: string;
  text?: string;
}

export interface LoadedUnitBankEntry {
  id: string;
  title: string;
  language: TargetLanguage;
  dialectId: string;
  ilrLevel: BriefIlrLevel;
  topic: BriefTopic;
  genre: DlptPassageGenre;
  mediaType: 'audio' | 'text';
  sourceName: string;
  sourceUrl: string;
  author?: string;
  licenseName?: string;
  licenseUrl?: string;
  publishedAt: string;
  orientationLine: string;
  summary: string;
  matchingDomains: MilitaryDomain[];
  /** Resolved canonical path strictly inside `<bankDir>/audio/` for audio entries. */
  audioFilePath?: string;
  audioMimeType?: string;
  startSec?: number;
  endSec?: number;
  transcript?: string;
  text?: string;
}

export function defaultUnitBankDir(): string {
  return path.resolve(process.cwd(), 'server', 'unit-bank');
}

/**
 * Resolves `audioFile` strictly inside `<bankDir>/audio/`, rejecting traversal, absolute paths,
 * symlinks escaping the audio folder, disallowed extensions, missing files, and oversized files.
 */
export function resolveUnitBankAudioPath(
  bankDir: string,
  audioFile: string
): {filePath: string; mimeType: string; sizeBytes: number} | null {
  if (typeof audioFile !== 'string' || !audioFile.trim()) return null;
  const trimmed = audioFile.trim();
  if (path.isAbsolute(trimmed) || trimmed.includes('\0')) return null;

  const audioRoot = path.resolve(bankDir, 'audio');
  if (!fs.existsSync(audioRoot)) return null;

  const candidate = path.resolve(audioRoot, trimmed);
  const rootPrefix = audioRoot.endsWith(path.sep) ? audioRoot : `${audioRoot}${path.sep}`;
  if (!candidate.startsWith(rootPrefix)) return null;

  const mimeType = mimeTypeForAudioExtension(candidate);
  if (!mimeType) return null;

  if (!fs.existsSync(candidate)) return null;

  try {
    const realRoot = fs.realpathSync(audioRoot);
    const realCandidate = fs.realpathSync(candidate);
    const realPrefix = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    if (!realCandidate.startsWith(realPrefix)) return null;

    const stat = fs.statSync(realCandidate);
    if (!stat.isFile() || stat.size < 64 || stat.size > UNIT_BANK_MAX_AUDIO_BYTES) return null;
    return {filePath: realCandidate, mimeType, sizeBytes: stat.size};
  } catch {
    return null;
  }
}

export interface UnitBankLoadResult {
  entries: LoadedUnitBankEntry[];
  skipped: Array<{id: string; reason: string}>;
}

export function loadUnitBank(bankDir: string = defaultUnitBankDir()): UnitBankLoadResult {
  const manifestPath = path.join(bankDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return {entries: [], skipped: []};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    log.warn('unit_bank_manifest_invalid', {reason: 'invalid_json'});
    return {entries: [], skipped: [{id: 'manifest.json', reason: 'Invalid JSON'}]};
  }

  const rawEntries =
    parsed && typeof parsed === 'object' && Array.isArray((parsed as {entries?: unknown}).entries)
      ? ((parsed as {entries: unknown[]}).entries as unknown[])
      : [];

  const entries: LoadedUnitBankEntry[] = [];
  const skipped: Array<{id: string; reason: string}> = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < rawEntries.length; i += 1) {
    const raw = rawEntries[i] as Partial<UnitBankManifestEntry> | null;
    const rawId = typeof raw?.id === 'string' ? raw.id.trim() : `entry-${i}`;
    if (!raw || typeof raw !== 'object') {
      skipped.push({id: rawId, reason: 'Entry is not an object'});
      continue;
    }
    if (!SAFE_ENTRY_ID.test(rawId) || seenIds.has(rawId)) {
      skipped.push({id: rawId, reason: 'Invalid or duplicate entry id'});
      continue;
    }
    if (raw.language !== 'es' && raw.language !== 'pt') {
      skipped.push({id: rawId, reason: 'Language must be es or pt'});
      continue;
    }
    if (!isBriefIlrLevel(raw.ilrLevel)) {
      skipped.push({id: rawId, reason: 'Invalid ILR level'});
      continue;
    }
    if (!isBriefTopic(raw.topic)) {
      skipped.push({id: rawId, reason: 'Invalid topic'});
      continue;
    }
    const mediaType = raw.mediaType === 'text' ? 'text' : raw.mediaType === 'audio' ? 'audio' : null;
    if (!mediaType) {
      skipped.push({id: rawId, reason: 'mediaType must be audio or text'});
      continue;
    }
    const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 200) : '';
    const sourceName = typeof raw.sourceName === 'string' ? raw.sourceName.trim().slice(0, 120) : '';
    const orientationLine = typeof raw.orientationLine === 'string' ? raw.orientationLine.trim().slice(0, 220) : '';
    if (!title || !sourceName || !orientationLine) {
      skipped.push({id: rawId, reason: 'Missing title, sourceName, or orientationLine'});
      continue;
    }

    const sourceUrl =
      typeof raw.sourceUrl === 'string' && raw.sourceUrl.trim() && isSafeFeedUrl(raw.sourceUrl.trim())
        ? raw.sourceUrl.trim()
        : '';
    const licenseUrl =
      typeof raw.licenseUrl === 'string' && raw.licenseUrl.trim() && isSafeFeedUrl(raw.licenseUrl.trim())
        ? raw.licenseUrl.trim()
        : undefined;
    const dialectId =
      typeof raw.dialectId === 'string' && raw.dialectId.trim()
        ? raw.dialectId.trim()
        : raw.language === 'es'
          ? 'neutral_latam'
          : 'br_standard';

    const matchingDomains = Array.isArray(raw.matchingDomains)
      ? ([...new Set(raw.matchingDomains.filter(isMilitaryDomain))] as MilitaryDomain[])
      : [];

    const genre: DlptPassageGenre = isDlptPassageGenre(raw.genre)
      ? raw.genre
      : mediaType === 'audio'
        ? 'radio_report'
        : 'article';

    const publishedAt =
      typeof raw.publishedAt === 'string' && !Number.isNaN(Date.parse(raw.publishedAt))
        ? new Date(raw.publishedAt).toISOString()
        : new Date().toISOString();

    if (mediaType === 'audio') {
      const resolved = resolveUnitBankAudioPath(bankDir, raw.audioFile ?? '');
      if (!resolved) {
        skipped.push({id: rawId, reason: 'Missing, unsafe, or unsupported audioFile in server/unit-bank/audio/'});
        continue;
      }
      const startSec =
        typeof raw.startSec === 'number' && Number.isFinite(raw.startSec) && raw.startSec >= 0 ? raw.startSec : 0;
      const endSec =
        typeof raw.endSec === 'number' && Number.isFinite(raw.endSec) && raw.endSec > startSec ? raw.endSec : 0;
      const transcript =
        typeof raw.transcript === 'string' && raw.transcript.trim() ? raw.transcript.trim() : undefined;

      seenIds.add(rawId);
      entries.push({
        id: rawId,
        title,
        language: raw.language,
        dialectId,
        ilrLevel: raw.ilrLevel,
        topic: raw.topic,
        genre,
        mediaType: 'audio',
        sourceName,
        sourceUrl,
        ...(typeof raw.author === 'string' && raw.author.trim() ? {author: raw.author.trim().slice(0, 120)} : {}),
        ...(typeof raw.licenseName === 'string' && raw.licenseName.trim()
          ? {licenseName: raw.licenseName.trim().slice(0, 48)}
          : {}),
        ...(licenseUrl ? {licenseUrl} : {}),
        publishedAt,
        orientationLine,
        summary:
          typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary.trim().slice(0, 400) : orientationLine,
        matchingDomains,
        audioFilePath: resolved.filePath,
        audioMimeType: resolved.mimeType,
        startSec,
        endSec,
        transcript,
      });
    } else {
      const text = typeof raw.text === 'string' ? raw.text.trim() : '';
      if (text.length < 40) {
        skipped.push({id: rawId, reason: 'Text entry requires at least 40 characters in text'});
        continue;
      }
      seenIds.add(rawId);
      entries.push({
        id: rawId,
        title,
        language: raw.language,
        dialectId,
        ilrLevel: raw.ilrLevel,
        topic: raw.topic,
        genre,
        mediaType: 'text',
        sourceName,
        sourceUrl,
        ...(typeof raw.author === 'string' && raw.author.trim() ? {author: raw.author.trim().slice(0, 120)} : {}),
        ...(typeof raw.licenseName === 'string' && raw.licenseName.trim()
          ? {licenseName: raw.licenseName.trim().slice(0, 48)}
          : {}),
        ...(licenseUrl ? {licenseUrl} : {}),
        publishedAt,
        orientationLine,
        summary:
          typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary.trim().slice(0, 400) : orientationLine,
        matchingDomains,
        text,
      });
    }
  }

  return {entries, skipped};
}
