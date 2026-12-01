import React, {useMemo, useState} from 'react';
import {Brain, Check, Search, X} from 'lucide-react';
import type {TargetLanguage, VocabCategory, VocabItem} from '../../types';
import {LANGUAGE_LABELS} from '../../utils/ilrLogic';
import {visibleVocabCategoryFilters} from '../../utils/vocabFilters';
import {formatDueSummary} from '../../utils/vocabFsrsCore';
import {buildCustomStudyDeck} from '../../utils/vocabQueue';

export interface CustomStudyLaunchRequest {
  cardIds: string[];
  label: string;
  updateFsrs: boolean;
}

interface CustomStudyModalProps {
  open: boolean;
  language: TargetLanguage;
  items: VocabItem[];
  workFocus: boolean;
  initialSelectedIds?: string[];
  onClose: () => void;
  onLaunch: (request: CustomStudyLaunchRequest) => void;
}

type PickerTab = 'categories' | 'manual';

const LIMIT_OPTIONS: Array<{value: number | null; label: string}> = [
  {value: null, label: 'All'},
  {value: 5, label: '5'},
  {value: 10, label: '10'},
  {value: 20, label: '20'},
];

/**
 * Thumb-friendly modal / mobile bottom sheet for building an on-demand Custom Study deck
 * either by category or by hand-picking specific words from the full repository.
 */
export const CustomStudyModal: React.FC<CustomStudyModalProps> = ({
  open,
  language,
  items,
  workFocus,
  initialSelectedIds,
  onClose,
  onLaunch,
}) => {
  const hasInitialManual = Boolean(initialSelectedIds && initialSelectedIds.length > 0);
  const [tab, setTab] = useState<PickerTab>(() => (hasInitialManual ? 'manual' : 'categories'));
  const [selectedCategories, setSelectedCategories] = useState<VocabCategory[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>(() => initialSelectedIds ?? []);
  const [limit, setLimit] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const [updateFsrs, setUpdateFsrs] = useState(false);

  const visibleCategories = useMemo(
    () => visibleVocabCategoryFilters(workFocus).filter((c): c is VocabCategory => c !== 'all'),
    [workFocus]
  );

  const categoryCounts = useMemo(() => {
    const map = new Map<VocabCategory, number>();
    for (const item of items) {
      map.set(item.category, (map.get(item.category) ?? 0) + 1);
    }
    return map;
  }, [items]);

  const filteredManualItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.term.toLowerCase().includes(q) ||
        item.englishConcept.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
    );
  }, [items, search]);

  const matchedDeck = useMemo(
    () =>
      buildCustomStudyDeck(items, language, {
        source: tab,
        categories: selectedCategories,
        selectedIds,
        limit: tab === 'categories' ? limit : null,
        workFocus,
      }),
    [items, language, tab, selectedCategories, selectedIds, limit, workFocus]
  );

  if (!open) return null;

  const toggleCategory = (cat: VocabCategory) => {
    setSelectedCategories((prev) => (prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]));
  };

  const toggleWord = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleStart = () => {
    if (matchedDeck.length === 0) return;
    const label =
      tab === 'manual'
        ? `Picked words (${matchedDeck.length})`
        : selectedCategories.length === 0
          ? 'All categories'
          : selectedCategories.length === 1
            ? selectedCategories[0]
            : `${selectedCategories.length} categories`;
    onLaunch({
      cardIds: matchedDeck.map((item) => item.id),
      label,
      updateFsrs,
    });
  };

  const selectedSet = new Set(selectedIds);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="custom-study-title"
      data-testid="custom-study-modal"
      className="fixed inset-0 h-dvh z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/75 backdrop-blur-sm"
    >
      <div className="w-full sm:max-w-lg max-h-[88dvh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-[#23303E] bg-[#0B1117] text-[#F8FAFC] shadow-2xl overflow-hidden">
        {/* Grab handle on mobile */}
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center shrink-0">
          <span className="w-10 h-1 rounded-full bg-[#2E4054]" aria-hidden="true" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[#23303E] shrink-0">
          <div>
            <h2 id="custom-study-title" className="font-display text-lg font-semibold text-[#F8FAFC]">
              Custom Study
            </h2>
            <p className="text-xs text-[#94A3B8]">
              Study any saved {LANGUAGE_LABELS[language]} words on demand, even if they are not due yet.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Custom Study"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#23303E] text-[#94A3B8] hover:text-white hover:border-[#35495E] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Picker Mode Switch */}
        <div className="px-5 pt-4 shrink-0">
          <div
            role="tablist"
            aria-label="Custom study source"
            className="grid grid-cols-2 p-1 rounded-lg bg-[#111922] border border-[#23303E]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'categories'}
              onClick={() => setTab('categories')}
              className={`min-h-[44px] px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                tab === 'categories' ? 'bg-[#1D2B3A] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              By Category
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'manual'}
              onClick={() => setTab('manual')}
              className={`min-h-[44px] px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                tab === 'manual' ? 'bg-[#1D2B3A] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              Pick Words ({selectedIds.length})
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {tab === 'categories' ? (
            <>
              <div className="space-y-2">
                <p className="text-xs font-medium text-[#CBD5E1]">
                  Choose categories{' '}
                  <span className="text-[#94A3B8] font-normal">(leave all unchecked to include every word)</span>
                </p>
                <div className="space-y-1.5">
                  {visibleCategories.map((cat) => {
                    const count = categoryCounts.get(cat) ?? 0;
                    const checked = selectedCategories.includes(cat);
                    return (
                      <button
                        key={cat}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() => toggleCategory(cat)}
                        className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-3 transition-colors ${
                          checked
                            ? 'border-[#D99B26] bg-[#D99B26]/10 text-[#F8FAFC]'
                            : 'border-[#23303E] bg-[#111922] text-[#CBD5E1] hover:border-[#35495E]'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <span
                            className={`w-5 h-5 rounded flex items-center justify-center border shrink-0 ${
                              checked
                                ? 'bg-[#D99B26] border-[#D99B26] text-[#0B1117]'
                                : 'border-[#35495E] bg-[#0B1117]'
                            }`}
                          >
                            {checked && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                          </span>
                          <span className="text-sm font-medium truncate">{cat}</span>
                        </span>
                        <span className="font-mono text-xs text-[#94A3B8] tabular-nums shrink-0">{count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-medium text-[#CBD5E1]">Deck size</p>
                <div className="grid grid-cols-4 gap-2" role="group" aria-label="Custom study card limit">
                  {LIMIT_OPTIONS.map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      aria-pressed={limit === opt.value}
                      onClick={() => setLimit(opt.value)}
                      className={`min-h-[44px] rounded-lg border text-xs font-semibold tabular-nums transition-colors ${
                        limit === opt.value
                          ? 'border-[#D99B26] bg-[#D99B26]/15 text-[#F3C669]'
                          : 'border-[#23303E] bg-[#111922] text-[#CBD5E1] hover:border-[#35495E]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <label htmlFor="custom-study-search" className="sr-only">
                    Search saved words to include
                  </label>
                  <input
                    id="custom-study-search"
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter words by term or meaning…"
                    className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] pl-8 pr-3 text-xs text-[#E6EDF3] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#D99B26]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds((prev) => {
                      const next = new Set(prev);
                      for (const item of filteredManualItems) next.add(item.id);
                      return Array.from(next);
                    })
                  }
                  className="min-h-[44px] px-3 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white whitespace-nowrap"
                >
                  Select all
                </button>
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="min-h-[44px] px-3 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#94A3B8] hover:text-white whitespace-nowrap"
                  >
                    Clear
                  </button>
                )}
              </div>

              {filteredManualItems.length === 0 ? (
                <p className="text-xs text-[#94A3B8] text-center py-6">No saved words match that search.</p>
              ) : (
                <div className="rounded-xl border border-[#23303E] bg-[#111922] divide-y divide-[#1D2835]">
                  {filteredManualItems.map((item) => {
                    const checked = selectedSet.has(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="checkbox"
                        aria-checked={checked}
                        onClick={() => toggleWord(item.id)}
                        className="w-full min-h-[56px] px-3.5 py-2.5 text-left flex items-center gap-3 hover:bg-[#141E29] transition-colors"
                      >
                        <span
                          className={`w-5 h-5 rounded flex items-center justify-center border shrink-0 ${
                            checked
                              ? 'bg-[#D99B26] border-[#D99B26] text-[#0B1117]'
                              : 'border-[#35495E] bg-[#0B1117]'
                          }`}
                        >
                          {checked && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-[#F8FAFC] truncate">{item.term}</span>
                          <span className="block text-xs text-[#94A3B8] truncate">
                            {item.englishConcept} · {formatDueSummary(item)}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Schedule-safe toggle */}
          <label className="flex items-start gap-3 p-3.5 rounded-xl border border-[#23303E] bg-[#111922] hover:border-[#35495E] cursor-pointer transition-colors">
            <input
              type="checkbox"
              checked={updateFsrs}
              onChange={(e) => setUpdateFsrs(e.target.checked)}
              data-testid="custom-study-update-fsrs"
              className="sr-only peer"
            />
            <span
              aria-hidden="true"
              className={`mt-0.5 w-5 h-5 rounded flex items-center justify-center border shrink-0 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[#D99B26] ${
                updateFsrs ? 'bg-[#D99B26] border-[#D99B26] text-[#0B1117]' : 'border-[#35495E] bg-[#0B1117]'
              }`}
            >
              {updateFsrs && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
            </span>
            <span className="space-y-0.5">
              <span className="block text-xs font-semibold text-[#E6EDF3]">Also update FSRS review schedule</span>
              <span className="block text-xs text-[#94A3B8] leading-snug">
                Off by default — practice freely without changing your scheduled due dates.
              </span>
            </span>
          </label>
        </div>

        {/* Pinned Footer CTA */}
        <div className="px-5 pt-3 pb-[max(1rem,var(--safe-bottom))] border-t border-[#23303E] bg-[#0B1117] shrink-0">
          <button
            type="button"
            data-testid="custom-study-start-btn"
            disabled={matchedDeck.length === 0}
            onClick={handleStart}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[52px] px-4 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] disabled:opacity-40 transition-colors"
          >
            <Brain className="w-4 h-4" aria-hidden="true" />
            <span>
              Start Custom Study ({matchedDeck.length} {matchedDeck.length === 1 ? 'card' : 'cards'})
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
