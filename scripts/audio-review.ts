#!/usr/bin/env tsx
/**
 * Review and publish clips for the DLPT real-audio library. No Gemini calls.
 *
 *   npx tsx scripts/audio-review.ts list                 # pending clips and their status
 *   npx tsx scripts/audio-review.ts apply <sheet.txt>    # read a filled-in review sheet into review/pending.json
 *   npx tsx scripts/audio-review.ts publish [--dry-run]  # move approved clips into the live library
 *
 * Publishing re-runs every check the server runs (license status, review, verbatim evidence, file safety). Only
 * clips that pass are copied to server/audio-library/audio/ and added to manifest.json. Commit those two changes and
 * deploy; the server loads the library at start-up.
 */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {
  type AudioLibraryClip,
  defaultAudioLibraryDir,
  loadAudioSources,
  readManifestClips,
  validateClip,
  writeManifest,
} from '../server/audioLibrary.ts';
import {getFlag} from './audioIngestLib.ts';
import {applyReviewSheet, parseReviewSheet} from './audioReviewSheet.ts';

const HELP = `Usage:
  npx tsx scripts/audio-review.ts list [--library <dir>]
  npx tsx scripts/audio-review.ts apply <sheet.txt> [--library <dir>]
  npx tsx scripts/audio-review.ts publish [--dry-run] [--library <dir>]`;

function paths(libraryDir: string) {
  const reviewDir = path.join(libraryDir, 'review');
  return {
    reviewDir,
    pendingFile: path.join(reviewDir, 'pending.json'),
    manifestFile: path.join(libraryDir, 'manifest.json'),
  };
}

export function listPending(libraryDir: string): string[] {
  const clips = readManifestClips(paths(libraryDir).pendingFile) as AudioLibraryClip[];
  if (clips.length === 0) return ['No clips in review/pending.json.'];
  return clips.map((c) => {
    const levels = Object.keys(c.questions).join(',') || 'none';
    return `${c.status.padEnd(15)} ${c.id}  ${c.language} level ${c.ilrLevel}  questions at ${levels}  ${c.durationSec}s${c.review ? `  reviewed by ${c.review.reviewer}` : ''}`;
  });
}

export function applySheet(
  libraryDir: string,
  sheetFile: string,
  now = new Date()
): {errors: string[]; warnings: string[]} {
  const p = paths(libraryDir);
  const sheet = parseReviewSheet(fs.readFileSync(sheetFile, 'utf8'));
  const pending = readManifestClips(p.pendingFile) as AudioLibraryClip[];
  const index = pending.findIndex((c) => c.id === sheet.id);
  if (index < 0) return {errors: [`No pending clip "${sheet.id}".`], warnings: []};
  const source = loadAudioSources(libraryDir).get(pending[index].sourceId);
  if (!source) return {errors: [`Source "${pending[index].sourceId}" is no longer in sources.json.`], warnings: []};
  const result = applyReviewSheet(pending[index], sheet, source, now);
  if (result.errors.length === 0) {
    pending[index] = result.clip;
    writeManifest(p.pendingFile, pending);
  }
  return {errors: result.errors, warnings: result.warnings};
}

export function publishApproved(
  libraryDir: string,
  dryRun = false
): {published: string[]; refused: Array<{id: string; reasons: string[]}>} {
  const p = paths(libraryDir);
  const sources = loadAudioSources(libraryDir);
  const pending = readManifestClips(p.pendingFile) as AudioLibraryClip[];
  const live = readManifestClips(p.manifestFile) as AudioLibraryClip[];
  const published: string[] = [];
  const refused: Array<{id: string; reasons: string[]}> = [];
  const remaining: AudioLibraryClip[] = [];

  for (const clip of pending) {
    if (clip.status !== 'approved') {
      remaining.push(clip);
      continue;
    }
    // Same checks the server runs, against the review copy of the audio.
    const check = validateClip(clip, {sources, audioBaseDir: p.reviewDir, requireApproved: true});
    if (!check.ok) {
      refused.push({id: check.id, reasons: check.reasons});
      remaining.push(clip);
      continue;
    }
    if (!dryRun) {
      fs.mkdirSync(path.join(libraryDir, 'audio'), {recursive: true});
      fs.copyFileSync(path.join(p.reviewDir, 'audio', clip.audioFile), path.join(libraryDir, 'audio', clip.audioFile));
      const index = live.findIndex((c) => c.id === clip.id);
      if (index >= 0) live[index] = clip;
      else live.push(clip);
    }
    published.push(clip.id);
  }
  if (!dryRun && published.length > 0) {
    writeManifest(p.manifestFile, live);
    writeManifest(p.pendingFile, remaining);
    for (const id of published) {
      const clip = pending.find((c) => c.id === id)!;
      fs.rmSync(path.join(p.reviewDir, 'audio', clip.audioFile), {force: true});
    }
  }
  return {published, refused};
}

function main(): void {
  const args = process.argv.slice(2);
  const command = args[0];
  const libraryDir = path.resolve(getFlag(args, '--library') ?? defaultAudioLibraryDir());
  if (command === 'list') {
    listPending(libraryDir).forEach((l) => console.log(l));
  } else if (command === 'apply' && args[1]) {
    const {errors, warnings} = applySheet(libraryDir, path.resolve(args[1]));
    warnings.forEach((w) => console.log(`Note: ${w}`));
    if (errors.length) {
      errors.forEach((e) => console.error(`Error: ${e}`));
      console.error('Nothing changed. Fix the sheet and run apply again.');
      process.exit(1);
    }
    console.log('Sheet applied to review/pending.json. Run "publish" when you are ready.');
  } else if (command === 'publish') {
    const dryRun = args.includes('--dry-run');
    const {published, refused} = publishApproved(libraryDir, dryRun);
    for (const r of refused) console.error(`Refused ${r.id}:\n  - ${r.reasons.join('\n  - ')}`);
    console.log(
      published.length
        ? `${dryRun ? 'Would publish' : 'Published'}: ${published.join(', ')}.${dryRun ? '' : ' Commit server/audio-library/manifest.json and audio/, then deploy.'}`
        : 'Nothing to publish.'
    );
    if (refused.length) process.exit(1);
  } else {
    console.log(HELP);
    process.exit(command ? 1 : 0);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
