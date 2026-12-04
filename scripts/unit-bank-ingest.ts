#!/usr/bin/env tsx
/**
 * Shared Unit Bank Ingest Helper
 *
 * Prepares an audio file placed in `server/unit-bank/audio/` for `server/unit-bank/manifest.json`:
 * - Validates the audio file stays strictly inside `server/unit-bank/audio/`.
 * - Transcribes the clip once via `gemini-3.5-transcribe` (unless `--transcript-file` or `--dry-run` is passed).
 * - Suggests ILR level, genre, topic, orientation line, and clean `[startSec, endSec]` playback bounds.
 * - Prints the validated JSON entry, or appends it to `server/unit-bank/manifest.json` when `--write` is passed.
 *
 * Example:
 *   npx tsx scripts/unit-bank-ingest.ts prof-student-social-media.mp3 \
 *     --lang es --dialect mexican --source "COERLL" --license "CC BY 3.0" --write
 */

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import {MODELS} from '../server/config.ts';
import {BUDGETS, createGeminiAudioTranscriber} from '../server/gemini.ts';
import {
  defaultUnitBankDir,
  isDlptPassageGenre,
  resolveUnitBankAudioPath,
  type UnitBankManifestEntry,
} from '../server/unitBank.ts';
import {isBriefIlrLevel, isBriefTopic} from '../src/utils/briefLogic.ts';

function getFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx < 0 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function slugify(filename: string): string {
  return path
    .basename(filename, path.extname(filename))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

async function main() {
  const args = process.argv.slice(2);
  const audioFile = args.find((a) => !a.startsWith('--'));
  if (!audioFile || args.includes('--help')) {
    console.log(
      'Usage: npx tsx scripts/unit-bank-ingest.ts <filename-in-unit-bank-audio> --lang <es|pt> [--dialect <id>] [--source <name>] [--title <title>] [--license <name>] [--license-url <url>] [--transcript-file <path>] [--dry-run] [--write]'
    );
    process.exit(audioFile ? 0 : 1);
  }

  const lang = getFlag(args, '--lang');
  if (lang !== 'es' && lang !== 'pt') {
    console.error('Error: --lang must be "es" or "pt".');
    process.exit(1);
  }

  const bankDir = defaultUnitBankDir();
  const resolved = resolveUnitBankAudioPath(bankDir, audioFile);
  if (!resolved) {
    console.error(
      `Error: "${audioFile}" must be an existing .mp3/.wav/.m4a/.ogg/.aac file inside server/unit-bank/audio/.`
    );
    process.exit(1);
  }

  const dialectId = getFlag(args, '--dialect') ?? (lang === 'es' ? 'neutral_latam' : 'br_standard');
  const sourceName = getFlag(args, '--source') ?? 'Unit Audio Bank';
  const title = getFlag(args, '--title') ?? path.basename(audioFile, path.extname(audioFile)).replace(/[-_]+/g, ' ');
  const licenseName = getFlag(args, '--license');
  const licenseUrl = getFlag(args, '--license-url');
  const sourceUrl = getFlag(args, '--source-url');
  const transcriptFile = getFlag(args, '--transcript-file');
  const dryRun = args.includes('--dry-run');
  const write = args.includes('--write');

  let transcript = '';
  let startSec = 0;
  let endSec = 0;
  let ilrLevel: UnitBankManifestEntry['ilrLevel'] = '2';
  let genre: UnitBankManifestEntry['genre'] = 'dialogue';
  let topic: UnitBankManifestEntry['topic'] = 'society';
  let orientationLine = `This passage is from a ${lang === 'es' ? 'Spanish' : 'Portuguese'} audio recording from ${sourceName}.`;

  if (transcriptFile) {
    transcript = fs.readFileSync(path.resolve(transcriptFile), 'utf8').trim();
  } else if (!dryRun) {
    if (!process.env.GEMINI_API_KEY?.trim()) {
      console.error('Error: GEMINI_API_KEY is not set. Pass --transcript-file or --dry-run to build a template.');
      process.exit(1);
    }
    const audio = fs.readFileSync(resolved.filePath);
    const transcribe = createGeminiAudioTranscriber();
    console.error(`Transcribing ${audioFile} (${Math.round(audio.length / 1024)} KB) with ${MODELS.transcribe}...`);
    const result = await transcribe({
      model: MODELS.transcribe,
      audio,
      mimeType: resolved.mimeType,
      language: lang,
      sourceName,
      budget: BUDGETS.standard,
    });
    transcript = result.transcript;
    startSec = result.startSec;
    endSec = result.endSec;
    if (isBriefIlrLevel(result.ilrLevel)) ilrLevel = result.ilrLevel;
    if (isDlptPassageGenre(result.genre)) genre = result.genre;
    if (isBriefTopic(result.topic)) topic = result.topic;
    orientationLine = result.orientationLine;
  }

  const levelFlag = getFlag(args, '--level');
  if (levelFlag && isBriefIlrLevel(levelFlag)) ilrLevel = levelFlag;
  const topicFlag = getFlag(args, '--topic');
  if (topicFlag && isBriefTopic(topicFlag)) topic = topicFlag;
  const genreFlag = getFlag(args, '--genre');
  if (genreFlag && isDlptPassageGenre(genreFlag)) genre = genreFlag;

  const id = getFlag(args, '--id') ?? `${lang}-unit-${slugify(audioFile)}`;

  const entry: UnitBankManifestEntry = {
    id,
    title,
    language: lang,
    dialectId,
    ilrLevel,
    topic,
    genre,
    mediaType: 'audio',
    sourceName,
    ...(sourceUrl ? {sourceUrl} : {}),
    ...(licenseName ? {licenseName} : {}),
    ...(licenseUrl ? {licenseUrl} : {}),
    publishedAt: new Date().toISOString(),
    orientationLine,
    audioFile,
    startSec,
    endSec,
    ...(transcript ? {transcript} : {}),
  };

  if (write) {
    const manifestPath = path.join(bankDir, 'manifest.json');
    const existing = fs.existsSync(manifestPath)
      ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
          version: number;
          description?: string;
          entries: UnitBankManifestEntry[];
        })
      : {version: 1, entries: []};
    const filtered = existing.entries.filter((e) => e.id !== entry.id);
    filtered.push(entry);
    fs.writeFileSync(manifestPath, `${JSON.stringify({...existing, entries: filtered}, null, 2)}\n`, 'utf8');
    console.log(`Saved "${entry.id}" to server/unit-bank/manifest.json (${filtered.length} total entries).`);
  } else {
    console.log(JSON.stringify(entry, null, 2));
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
