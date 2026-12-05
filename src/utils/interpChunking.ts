export interface BriefingChunk {
  index: number;
  text: string;
  sentenceCount: number;
  wordCount: number;
}

export type ScratchpadMode = 'draw' | 'type' | 'paper';
export type InterpPlaybackRate = 0.85 | 1;

export interface InterpDevicePrefs {
  scratchpadMode: ScratchpadMode;
  playbackRate: InterpPlaybackRate;
}

export const INTERP_PREFS_STORAGE_KEY = 'linguaforge_interp_prefs_v1';

export const DEFAULT_INTERP_DEVICE_PREFS: InterpDevicePrefs = {
  scratchpadMode: 'draw',
  playbackRate: 1,
};

export const SHORTHAND_SYMBOLS = [
  {symbol: '→', shortLabel: 'Cause', description: 'Cause / Result'},
  {symbol: '≠', shortLabel: 'But', description: 'Contrast / However'},
  {symbol: '↑', shortLabel: 'More', description: 'Increase / Rise'},
  {symbol: '↓', shortLabel: 'Less', description: 'Decrease / Drop'},
  {symbol: '⚖', shortLabel: 'Compare', description: 'Compare / Policy'},
  {symbol: '⏱', shortLabel: 'Due', description: 'Deadline / Time'},
  {symbol: '✓', shortLabel: 'Commit', description: 'Commitment / Agreed'},
] as const;

export function sanitizeInterpDevicePrefs(raw: unknown): InterpDevicePrefs | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const scratchpadMode: ScratchpadMode =
    obj.scratchpadMode === 'draw' || obj.scratchpadMode === 'type' || obj.scratchpadMode === 'paper'
      ? obj.scratchpadMode
      : DEFAULT_INTERP_DEVICE_PREFS.scratchpadMode;
  const playbackRate: InterpPlaybackRate = obj.playbackRate === 0.85 ? 0.85 : 1;
  return {scratchpadMode, playbackRate};
}

const COMMON_ABBREVIATIONS = new Set([
  'dr.',
  'dra.',
  'sr.',
  'sra.',
  'srta.',
  'mr.',
  'mrs.',
  'ms.',
  'prof.',
  'lic.',
  'ing.',
  'gov.',
  'sen.',
  'rep.',
  'gen.',
  'col.',
  'lt.',
  'st.',
  'u.s.',
  'u.n.',
  'e.u.',
  'ee.',
  'uu.',
  'núm.',
  'no.',
  'art.',
  'p.m.',
  'a.m.',
  'etc.',
  'vs.',
]);

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/**
 * Splits a briefing paragraph into individual sentences while avoiding breaks after common abbreviations
 * (e.g., "Dr.", "U.S.", "Sr.", "EE. UU.").
 */
export function splitIntoSentences(rawText: string): string[] {
  const normalized = rawText.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  const tokens = normalized.split(' ');
  const sentences: string[] = [];
  let current: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    current.push(token);

    const endsSentencePunct = /[.!?…]["»”')]*$/.test(token);
    if (!endsSentencePunct) continue;

    const bare = token.replace(/^["«“(]+|["»”')]+$/g, '').toLowerCase();
    const isInitial = /^[a-z]\.$/.test(bare);
    const isAbbrev = COMMON_ABBREVIATIONS.has(bare) || isInitial;

    if (isAbbrev && i < tokens.length - 1) {
      continue;
    }

    sentences.push(current.join(' '));
    current = [];
  }

  if (current.length > 0) {
    sentences.push(current.join(' '));
  }

  return sentences;
}

/**
 * Groups sentences into natural 1–2 sentence interpretation warm-up chunks (~18–38 words each).
 * Deterministic and client-side so seeded, cached, and generated briefings all work immediately.
 */
export function splitBriefingIntoChunks(briefingText: string): BriefingChunk[] {
  const sentences = splitIntoSentences(briefingText);
  if (sentences.length === 0) return [];
  if (sentences.length === 1) {
    return [
      {
        index: 0,
        text: sentences[0],
        sentenceCount: 1,
        wordCount: countWords(sentences[0]),
      },
    ];
  }

  const rawGroups: string[][] = [];
  let i = 0;
  while (i < sentences.length) {
    const first = sentences[i];
    const firstWords = countWords(first);
    const next = sentences[i + 1];

    if (next) {
      const nextWords = countWords(next);
      // Pair two sentences only when neither is already long and the combined chunk stays bite-sized,
      // while avoiding collapsing a 2-sentence briefing into a single chunk.
      const wouldCollapseWholeBriefing = sentences.length === 2;
      if (!wouldCollapseWholeBriefing && firstWords < 22 && firstWords + nextWords <= 36) {
        rawGroups.push([first, next]);
        i += 2;
        continue;
      }
    }

    rawGroups.push([first]);
    i += 1;
  }

  // If the last chunk is a tiny trailing sentence (< 10 words), attach it to the previous 1-sentence chunk
  // so the learner doesn't get a 4-word stub chunk, as long as we keep at least 2 chunks.
  if (rawGroups.length >= 3) {
    const last = rawGroups[rawGroups.length - 1];
    const prev = rawGroups[rawGroups.length - 2];
    const lastWords = countWords(last.join(' '));
    const prevWords = countWords(prev.join(' '));
    if (last.length === 1 && prev.length === 1 && lastWords < 10 && prevWords + lastWords <= 38) {
      prev.push(last[0]);
      rawGroups.pop();
    }
  }

  return rawGroups.map((group, index) => {
    const text = group.join(' ');
    return {
      index,
      text,
      sentenceCount: group.length,
      wordCount: countWords(text),
    };
  });
}

export function combineChunkRenditions(chunkRenditions: Record<number, string>, totalChunks: number): string {
  const parts: string[] = [];
  for (let i = 0; i < totalChunks; i++) {
    const text = (chunkRenditions[i] ?? '').trim();
    if (text) parts.push(text);
  }
  return parts.join(' ');
}

export function countCompletedChunks(chunkRenditions: Record<number, string>, totalChunks: number): number {
  let count = 0;
  for (let i = 0; i < totalChunks; i++) {
    if ((chunkRenditions[i] ?? '').trim().length > 0) count += 1;
  }
  return count;
}
