/**
 * The native-speaker review sheet: one plain-text file per clip, written by scripts/audio-ingest.ts and read back by
 * scripts/audio-review.ts. It is designed to be filled in with any text editor (or printed and typed back in):
 *
 *   - correct the transcript so it matches the audio word for word,
 *   - answer the yes/no checks and confirm the level,
 *   - mark each question keep or drop,
 *   - write approve or reject, and your name.
 *
 * Lines starting with "#" are instructions and are ignored. Section markers ("=== ...") must stay as they are.
 */
import type {BriefIlrLevel, DlptPracticeLevel} from '../src/types.ts';
import {isBriefIlrLevel} from '../src/utils/briefLogic.ts';
import {DLPT_PRACTICE_LEVELS} from '../src/utils/dlptSetup.ts';
import {type AudioLibraryClip, type AudioSource, storedQuestionProblem} from '../server/audioLibrary.ts';
import {wordErrorRate} from './audioIngestLib.ts';

const LETTERS = ['A', 'B', 'C', 'D'];

function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec - m * 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function renderReviewSheet(clip: AudioLibraryClip): string {
  const est = clip.levelEstimate;
  const lines: string[] = [
    `# LinguaForge audio review sheet. Clip: ${clip.id}`,
    `# Listen to review/audio/${clip.audioFile} (${clock(clip.durationSec)} long) before you start.`,
    '# Fill in the lines after each ":" and edit the TRANSCRIPT section. Keep the "===" lines exactly as they are.',
    '# Lines starting with # are ignored.',
    '',
    '=== CLIP',
    `id: ${clip.id}`,
    `language: ${clip.language} (${clip.dialectId})`,
    `source: ${clip.sourceName}`,
    `link: ${clip.sourceUrl}`,
    `cut from: ${clock(clip.original.startSec)} to ${clock(clip.original.endSec)} of the original`,
    `title: ${clip.title}`,
    `orientation: ${clip.orientationLine}`,
    `suggested level: ${clip.ilrLevel}${est ? ` (surface features ${est.heuristicLevel}${est.modelLevel ? `, model ${est.modelLevel}` : ''})` : ''}`,
    ...(est?.reasons.length ? est.reasons.map((r) => `# - ${r}`) : []),
    `transcript source: ${clip.transcriptSource === 'official' ? "publisher's official transcript (check it still matches)" : 'machine transcript (please correct)'}`,
    '',
    '=== TRANSCRIPT',
    '# Write exactly what is said, in the order it is said. Do not tidy the grammar or remove repetitions.',
    clip.transcript,
    '',
    '=== CHECKS',
    '# Answer yes or no.',
    'transcript matches the audio word for word: ',
    'no music, jingles, logos, ads or other-language commentary can be heard: ',
    '# The level you hear (1, 1+, 2, 2+ or 3). Change it if the suggestion is wrong.',
    `level: ${clip.ilrLevel}`,
    'every kept question has exactly one defensible answer, supported by the audio: ',
  ];
  for (const level of DLPT_PRACTICE_LEVELS) {
    const qs = clip.questions[level];
    if (!qs?.length) continue;
    lines.push(
      '',
      `=== QUESTIONS level ${level}`,
      '# Replace "keep" with "drop" for any question that should not be used.'
    );
    qs.forEach((q, i) => {
      lines.push(`Q${i + 1} keep: ${q.question}`);
      q.options.forEach((o, k) => lines.push(`  ${LETTERS[k]}${k === q.correctIndex ? '*' : ' '} ${o}`));
      lines.push(`  evidence: "${q.sourceQuote ?? ''}"`);
    });
  }
  lines.push(
    '',
    '=== DECISION',
    '# approve or reject. Approve only if every check above is yes.',
    'decision: ',
    'reviewer: ',
    'notes: ',
    ''
  );
  return lines.join('\n');
}

export interface ParsedReviewSheet {
  id: string;
  transcript: string;
  transcriptMatches: boolean | null;
  noMusicOrBranding: boolean | null;
  level: BriefIlrLevel | null;
  questionsChecked: boolean | null;
  /** keep/drop per level, by question number (1-based). */
  questionMarks: Partial<Record<DlptPracticeLevel, Record<number, 'keep' | 'drop'>>>;
  decision: 'approve' | 'reject' | null;
  reviewer: string;
  notes: string;
}

const yesNo = (v: string): boolean | null => {
  const s = v.trim().toLowerCase();
  if (['yes', 'y', 'sim', 'sí', 'si', 'true'].includes(s)) return true;
  if (['no', 'n', 'não', 'nao', 'false'].includes(s)) return false;
  return null;
};

export function parseReviewSheet(text: string): ParsedReviewSheet {
  const sections = new Map<string, string[]>();
  let current = '';
  for (const raw of text.split(/\r?\n/)) {
    const marker = /^===\s*(.+?)\s*$/.exec(raw);
    if (marker) {
      current = marker[1].toUpperCase();
      sections.set(current, []);
      continue;
    }
    if (raw.trimStart().startsWith('#') || !current) continue;
    sections.get(current)!.push(raw);
  }
  const field = (section: string, name: string): string => {
    const line = (sections.get(section) ?? []).find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`));
    return line ? line.slice(name.length + 1).trim() : '';
  };

  const questionMarks: ParsedReviewSheet['questionMarks'] = {};
  for (const [name, body] of sections) {
    const m = /^QUESTIONS LEVEL (\S+)$/.exec(name);
    if (!m || !(DLPT_PRACTICE_LEVELS as readonly string[]).includes(m[1])) continue;
    const marks: Record<number, 'keep' | 'drop'> = {};
    for (const line of body) {
      const q = /^Q(\d+)\s+(keep|drop)\s*:/i.exec(line.trim());
      if (q) marks[Number(q[1])] = q[2].toLowerCase() as 'keep' | 'drop';
    }
    questionMarks[m[1] as DlptPracticeLevel] = marks;
  }

  const level = field('CHECKS', 'level');
  const decision = field('DECISION', 'decision').toLowerCase();
  return {
    id: field('CLIP', 'id'),
    transcript: (sections.get('TRANSCRIPT') ?? []).join('\n').replace(/\s+/g, ' ').trim(),
    transcriptMatches: yesNo(field('CHECKS', 'transcript matches the audio word for word')),
    noMusicOrBranding: yesNo(
      field('CHECKS', 'no music, jingles, logos, ads or other-language commentary can be heard')
    ),
    level: isBriefIlrLevel(level) ? level : null,
    questionsChecked: yesNo(
      field('CHECKS', 'every kept question has exactly one defensible answer, supported by the audio')
    ),
    questionMarks,
    decision: decision === 'approve' ? 'approve' : decision === 'reject' ? 'reject' : null,
    reviewer: field('DECISION', 'reviewer').slice(0, 80),
    notes: field('DECISION', 'notes').slice(0, 1000),
  };
}

export interface ApplyResult {
  clip: AudioLibraryClip;
  errors: string[];
  warnings: string[];
}

/**
 * Applies a filled-in sheet to a pending clip. Approval needs every check answered yes, a reviewer name, and at least
 * one surviving question at a practice level. Errors leave the clip pending; nothing is published here.
 */
export function applyReviewSheet(
  clip: AudioLibraryClip,
  sheet: ParsedReviewSheet,
  source: AudioSource,
  now = new Date()
): ApplyResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const out: AudioLibraryClip = structuredClone(clip);
  if (sheet.id !== clip.id) return {clip, errors: [`Sheet is for "${sheet.id}", not "${clip.id}".`], warnings};
  if (!sheet.decision) errors.push('decision must be "approve" or "reject".');
  if (!sheet.reviewer) errors.push('reviewer name is missing.');

  if (sheet.transcript && sheet.transcript !== clip.transcript.replace(/\s+/g, ' ').trim()) {
    out.transcript = sheet.transcript;
    out.transcriptSource = 'human_corrected';
    warnings.push(
      `Transcript corrected (WER of the earlier text against it: ${wordErrorRate(sheet.transcript, clip.transcript).toFixed(3)}).`
    );
  }
  if (sheet.level) out.ilrLevel = sheet.level;

  for (const level of DLPT_PRACTICE_LEVELS) {
    const qs = out.questions[level];
    if (!qs) continue;
    const marks = sheet.questionMarks[level] ?? {};
    const kept = qs.filter((q, i) => {
      if (marks[i + 1] === 'drop') return false;
      const problem = storedQuestionProblem(q, out.transcript, source.conditions.forbiddenQuestionTerms);
      if (problem) warnings.push(`Level ${level} Q${i + 1} dropped: ${problem} (after the transcript correction).`);
      return !problem;
    });
    if (kept.length) out.questions[level] = kept;
    else delete out.questions[level];
  }

  if (sheet.noMusicOrBranding === false) {
    out.processing = {...out.processing, musicRemoved: false, brandingRemoved: false};
  }

  if (sheet.decision === 'approve') {
    if (sheet.transcriptMatches !== true) errors.push('Cannot approve: the transcript check is not "yes".');
    if (sheet.noMusicOrBranding !== true) errors.push('Cannot approve: the music/jingles/branding check is not "yes".');
    if (sheet.questionsChecked !== true) errors.push('Cannot approve: the questions check is not "yes".');
    if (!sheet.level) errors.push('Cannot approve: level must be 1, 1+, 2, 2+ or 3.');
    if (Object.keys(out.questions).length === 0) {
      errors.push('Cannot approve: no questions left. Run audio-ingest.ts --requestion to write new ones.');
    }
    const practiceLevel = out.ilrLevel === '3+' ? '3' : out.ilrLevel;
    if (!out.questions[practiceLevel as DlptPracticeLevel]) {
      warnings.push(
        `No questions at the reviewed level ${out.ilrLevel}. The clip will be served only at ${Object.keys(out.questions).join(', ')}. ` +
          `To add level ${practiceLevel}: npx tsx scripts/audio-ingest.ts --requestion ${clip.id} --levels ${practiceLevel}`
      );
    }
  }
  if (errors.length) return {clip, errors, warnings};

  out.status = sheet.decision === 'approve' ? 'approved' : 'rejected';
  out.review = {
    reviewer: sheet.reviewer,
    reviewedAt: now.toISOString(),
    transcriptChecked: sheet.transcriptMatches === true,
    levelChecked: Boolean(sheet.level),
    questionsChecked: sheet.questionsChecked === true,
    ...(sheet.notes ? {notes: sheet.notes} : {}),
  };
  return {clip: out, errors, warnings};
}
