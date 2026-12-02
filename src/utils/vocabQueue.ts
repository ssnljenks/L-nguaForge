import type {TargetLanguage, VocabCategory, VocabFsrsRating, VocabItem} from '../types.ts';
import {filterVocabItems, isWorkOnlyVocabCategory, type VocabCategoryFilter} from './vocabFilters.ts';
import {ensureVocabFsrs, isVocabCardDueToday, sortVocabDeckByFsrs} from './vocabFsrsCore.ts';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface NextScheduledDue {
  item: VocabItem;
  dueAtMs: number;
  daysAhead: number;
  label: string;
}

export interface CustomStudyOptions {
  source: 'categories' | 'manual';
  categories?: readonly VocabCategory[];
  selectedIds?: readonly string[];
  limit?: number | null;
  workFocus: boolean;
}

/**
 * Returns cards for `language` that are strictly due today (or overdue / new),
 * matching the optional category filter and search text, ordered earliest-due first.
 */
export function getDueQueueItems(
  items: readonly VocabItem[],
  language: TargetLanguage,
  categoryFilter: VocabCategoryFilter = 'all',
  searchQuery = '',
  nowMs = Date.now()
): VocabItem[] {
  const languageItems = items.filter((item) => item.language === language);
  const filtered = filterVocabItems(languageItems, categoryFilter, searchQuery);
  return filtered
    .filter((item) => isVocabCardDueToday(item, nowMs))
    .map((item) => ensureVocabFsrs(item, nowMs))
    .sort((a, b) => Date.parse(a.fsrs!.dueAt) - Date.parse(b.fsrs!.dueAt));
}

/**
 * Orders due items so cards recently rated "Again" in the current session move to the back of the
 * remaining due queue (letting other due cards appear first, while still keeping them in the queue
 * until recalled).
 */
export function orderDueQueueWithDeferred(dueItems: readonly VocabItem[], deferredIds: readonly string[]): VocabItem[] {
  if (deferredIds.length === 0 || dueItems.length <= 1) return [...dueItems];
  const orderMap = new Map<string, number>();
  deferredIds.forEach((id, idx) => orderMap.set(id, idx));
  const normal: VocabItem[] = [];
  const deferred: VocabItem[] = [];
  for (const item of dueItems) {
    if (orderMap.has(item.id)) deferred.push(item);
    else normal.push(item);
  }
  deferred.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
  return [...normal, ...deferred];
}

/**
 * Finds the soonest future review across scheduled (not currently due) cards in the target language.
 * Powers the "All Caught Up" countdown ("Next card due tomorrow" / "in 3 days").
 */
export function getNextScheduledDue(
  items: readonly VocabItem[],
  language: TargetLanguage,
  nowMs = Date.now()
): NextScheduledDue | null {
  let soonest: {item: VocabItem; dueAtMs: number} | null = null;
  for (const raw of items) {
    if (raw.language !== language) continue;
    if (isVocabCardDueToday(raw, nowMs)) continue;
    const item = ensureVocabFsrs(raw, nowMs);
    const dueAtMs = Date.parse(item.fsrs!.dueAt);
    if (!Number.isFinite(dueAtMs)) continue;
    if (!soonest || dueAtMs < soonest.dueAtMs) {
      soonest = {item, dueAtMs};
    }
  }
  if (!soonest) return null;

  // Calendar-day difference in local time so "tomorrow" matches what learners expect.
  const todayStart = new Date(nowMs);
  todayStart.setHours(0, 0, 0, 0);
  const dueDayStart = new Date(soonest.dueAtMs);
  dueDayStart.setHours(0, 0, 0, 0);
  const daysAhead = Math.max(1, Math.round((dueDayStart.getTime() - todayStart.getTime()) / MS_PER_DAY));
  const label = daysAhead === 1 ? 'tomorrow' : `in ${daysAhead} days`;
  return {item: soonest.item, dueAtMs: soonest.dueAtMs, daysAhead, label};
}

/**
 * Builds a finite, non-looping deck for on-demand Custom Study either by chosen categories
 * or by hand-picked word IDs. Cards are ordered most-urgent / weakest first via FSRS.
 */
export function buildCustomStudyDeck(
  items: readonly VocabItem[],
  language: TargetLanguage,
  options: CustomStudyOptions,
  nowMs = Date.now()
): VocabItem[] {
  const languageItems = items.filter((item) => item.language === language);
  let selected: VocabItem[];

  if (options.source === 'manual') {
    const picked = new Set(options.selectedIds ?? []);
    selected = languageItems.filter((item) => picked.has(item.id));
  } else {
    const allowedCategories = (options.categories ?? []).filter(
      (cat) => options.workFocus || !isWorkOnlyVocabCategory(cat)
    );
    selected =
      allowedCategories.length === 0
        ? languageItems
        : languageItems.filter((item) => allowedCategories.includes(item.category));
  }

  const ordered = sortVocabDeckByFsrs(selected, nowMs);
  if (options.limit && options.limit > 0) {
    return ordered.slice(0, options.limit);
  }
  return ordered;
}

/**
 * Advances a finite Custom Study queue after grading the head card.
 * - Hard / Good / Easy removes the card from the remaining queue.
 * - Again moves it to the back of the remaining queue so it is re-tested before completion.
 */
export function advanceCustomStudyQueue(queueIds: readonly string[], rating: VocabFsrsRating): string[] {
  if (queueIds.length === 0) return [];
  const [current, ...rest] = queueIds;
  if (rating === 'again') {
    return [...rest, current];
  }
  return rest;
}

/**
 * Computes 0–100 session progress percentage for the focus study dialog progress bar.
 */
export function computeStudyProgressPct(completedCount: number, remainingCount: number): number {
  const safeDone = Math.max(0, completedCount);
  const safeLeft = Math.max(0, remainingCount);
  if (safeLeft === 0) return 100;
  const total = safeDone + safeLeft;
  if (total === 0) return 0;
  return Math.max(0, Math.min(100, Math.round((safeDone / total) * 100)));
}

/**
 * Builds a single concise, unboxed metadata line for a flashcard (e.g. "Regional Idioms · Casual Local · Rioplatense"),
 * avoiding redundant prefixes and pill clutter.
 */
export function formatCardContextMeta(card: Pick<VocabItem, 'category' | 'registerTag' | 'regionTag'>): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const raw of [card.category, card.registerTag, card.regionTag]) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(trimmed);
  }
  return parts.join(' · ');
}

/**
 * Recall match percentages should only appear on the revealed card when the learner
 * explicitly typed or spoke a recall attempt—never on a classic mental flip.
 */
export function shouldShowRecallMatch(submittedGuess: string, score: number | null): boolean {
  return submittedGuess.trim().length > 0 && score !== null;
}

export interface CardFlipState {
  isFlipped: boolean;
  hasRevealedOnce: boolean;
}

/**
 * Pure state transition for flipping a 2-sided flashcard.
 * - 'reveal' flips directly to the answer side and marks the card as revealed.
 * - 'toggle' rotates between front and back while preserving hasRevealedOnce so FSRS rating controls stay available.
 */
export function nextCardFlipState(state: CardFlipState, action: 'toggle' | 'reveal'): CardFlipState {
  if (action === 'reveal') {
    return {isFlipped: true, hasRevealedOnce: true};
  }
  const nextFlipped = !state.isFlipped;
  return {
    isFlipped: nextFlipped,
    hasRevealedOnce: state.hasRevealedOnce || nextFlipped,
  };
}

/**
 * Determines whether a click/tap on the flashcard surface should trigger a flip.
 * Taps on inner interactive controls (buttons, inputs, forms) or text selections never flip the card.
 */
export function shouldFlipOnCardClick(opts: {blockedByInteractive: boolean; hasTextSelection: boolean}): boolean {
  return !opts.blockedByInteractive && !opts.hasTextSelection;
}

