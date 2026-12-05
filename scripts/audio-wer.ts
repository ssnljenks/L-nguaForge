#!/usr/bin/env tsx
/**
 * Transcription accuracy for the audio pilot: word error rate (WER) of the machine transcript against the
 * native-speaker-corrected transcript, per clip and per language. No Gemini calls.
 *
 *   npx tsx scripts/audio-wer.ts [--min 20] [--out docs/audio-wer-report.md] [--library <dir>]
 *
 * A clip counts once a reviewer has checked its transcript (apply a review sheet first). The pilot target is 20
 * reviewed clips per language; the report says how many are still missing. Accents, case and punctuation are ignored,
 * so the number reflects wrong, missing and extra words only.
 */
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import type {TargetLanguage} from '../src/types.ts';
import {type AudioLibraryClip, defaultAudioLibraryDir, readManifestClips} from '../server/audioLibrary.ts';
import {normalizeForSourceMatch} from '../server/textMatch.ts';
import {editDistance, getFlag} from './audioIngestLib.ts';

export interface ClipWer {
  id: string;
  language: TargetLanguage;
  sourceId: string;
  referenceWords: number;
  errors: number;
  wer: number;
}

export interface LanguageWer {
  language: TargetLanguage;
  clips: number;
  missing: number;
  /** Total errors over total reference words (longer clips weigh more). */
  pooledWer: number;
  meanWer: number;
  medianWer: number;
  worst: ClipWer[];
}

const words = (t: string) => normalizeForSourceMatch(t).split(' ').filter(Boolean);
const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** Clips whose transcript a reviewer checked and that still carry the first machine transcript. */
export function reviewedClips(clips: readonly AudioLibraryClip[]): AudioLibraryClip[] {
  return clips.filter((c) => c.review?.transcriptChecked && typeof c.machineTranscript === 'string' && c.transcript);
}

export function clipWer(clip: AudioLibraryClip): ClipWer {
  const ref = words(clip.transcript);
  const errors = editDistance(ref, words(clip.machineTranscript ?? ''));
  return {
    id: clip.id,
    language: clip.language,
    sourceId: clip.sourceId,
    referenceWords: ref.length,
    errors,
    wer: r4(errors / Math.max(1, ref.length)),
  };
}

export function werReport(clips: readonly AudioLibraryClip[], minPerLanguage = 20): LanguageWer[] {
  const per = reviewedClips(clips).map(clipWer);
  return (['es', 'pt'] as const).map((language) => {
    const list = per.filter((c) => c.language === language);
    const sorted = [...list].sort((a, b) => a.wer - b.wer);
    const totalRef = list.reduce((n, c) => n + c.referenceWords, 0);
    const totalErr = list.reduce((n, c) => n + c.errors, 0);
    const mid = Math.floor(sorted.length / 2);
    return {
      language,
      clips: list.length,
      missing: Math.max(0, minPerLanguage - list.length),
      pooledWer: list.length ? r4(totalErr / Math.max(1, totalRef)) : 0,
      meanWer: list.length ? r4(list.reduce((n, c) => n + c.wer, 0) / list.length) : 0,
      medianWer: !sorted.length
        ? 0
        : sorted.length % 2
          ? sorted[mid].wer
          : r4((sorted[mid - 1].wer + sorted[mid].wer) / 2),
      worst: [...list].sort((a, b) => b.wer - a.wer).slice(0, 3),
    };
  });
}

export function renderWerMarkdown(report: LanguageWer[], perClip: ClipWer[], date = new Date()): string {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const lines = [
    `# Audio pilot: transcription accuracy (${date.toISOString().slice(0, 10)})`,
    '',
    'Word error rate of the machine transcript against the reviewer-corrected transcript. Accents, case and punctuation are ignored.',
    '',
    '| Language | Reviewed clips | Still needed for 20 | Pooled WER | Mean WER | Median WER |',
    '|---|---|---|---|---|---|',
    ...report.map(
      (r) =>
        `| ${r.language} | ${r.clips} | ${r.missing} | ${r.clips ? pct(r.pooledWer) : 'n/a'} | ${r.clips ? pct(r.meanWer) : 'n/a'} | ${r.clips ? pct(r.medianWer) : 'n/a'} |`
    ),
    '',
  ];
  for (const r of report) {
    if (r.missing > 0)
      lines.push(`- **${r.language}: ${r.missing} more reviewed clip(s) needed** before this number means much.`);
  }
  lines.push('', '## Per clip', '', '| Clip | Language | Source | Words | Errors | WER |', '|---|---|---|---|---|---|');
  for (const c of [...perClip].sort((a, b) => a.language.localeCompare(b.language) || b.wer - a.wer)) {
    lines.push(`| ${c.id} | ${c.language} | ${c.sourceId} | ${c.referenceWords} | ${c.errors} | ${pct(c.wer)} |`);
  }
  return `${lines.join('\n')}\n`;
}

function main(): void {
  const args = process.argv.slice(2);
  const libraryDir = path.resolve(getFlag(args, '--library') ?? defaultAudioLibraryDir());
  const min = Number(getFlag(args, '--min') ?? 20);
  const clips = [
    ...(readManifestClips(path.join(libraryDir, 'manifest.json')) as AudioLibraryClip[]),
    ...(readManifestClips(path.join(libraryDir, 'review', 'pending.json')) as AudioLibraryClip[]),
  ];
  const unique = [...new Map(clips.map((c) => [c.id, c])).values()];
  const report = werReport(unique, min);
  const markdown = renderWerMarkdown(report, reviewedClips(unique).map(clipWer));
  const out = getFlag(args, '--out');
  if (out) {
    fs.writeFileSync(path.resolve(out), markdown);
    console.log(`Wrote ${out}`);
  } else {
    console.log(markdown);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
