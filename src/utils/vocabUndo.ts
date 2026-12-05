/**
 * Undo for a deleted Vocab word (REVIEW-2026-12-05 H-1). Deleting a word stays one tap, and the app keeps the exact
 * item (id, FSRS review state, created date) and its place in the list for a few seconds so "Undo" can put it back.
 */
import type {VocabItem} from '../types';

/** How long the Undo stays on screen. */
export const VOCAB_UNDO_MS = 8_000;

export interface DeletedVocab {
  item: VocabItem;
  /** Position in the stored list when it was deleted, so Undo restores the same order. */
  index: number;
}

/** Removes the word with `id`. Returns the new list and what was removed, or `removed: null` if it was not there. */
export function deleteVocabWithUndo(
  items: VocabItem[],
  id: string
): {items: VocabItem[]; removed: DeletedVocab | null} {
  const index = items.findIndex((v) => v.id === id);
  if (index === -1) return {items, removed: null};
  return {items: [...items.slice(0, index), ...items.slice(index + 1)], removed: {item: items[index], index}};
}

/**
 * Puts a deleted word back where it was, unchanged. If the same word came back another way in the meantime (same id,
 * or the learner saved the same term again in that language), the list is left as it is so nothing is duplicated.
 */
export function restoreDeletedVocab(items: VocabItem[], deleted: DeletedVocab): VocabItem[] {
  const {item} = deleted;
  const term = item.term.toLowerCase();
  if (items.some((v) => v.id === item.id || (v.language === item.language && v.term.toLowerCase() === term))) {
    return items;
  }
  const index = Math.min(Math.max(deleted.index, 0), items.length);
  return [...items.slice(0, index), item, ...items.slice(index)];
}
