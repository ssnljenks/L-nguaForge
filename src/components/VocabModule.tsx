import React, {useMemo, useState} from 'react';
import {BookOpen, Brain, CheckSquare, Download, Plus, Radio, Search, SlidersHorizontal} from 'lucide-react';
import type {DrillHistoryEntry, MissionConfig, VocabFsrsRating, VocabItem} from '../types';
import {filterItemsByLanguage, formatVocabToAnkiCsv, getDialectInfo, LANGUAGE_LABELS} from '../utils/ilrLogic';
import {getOfflineMilitaryEntries, normalizeLookupKey} from '../utils/localDictionary';
import {MILITARY_SPECIALTIES, type MilitarySpecialty} from '../data/militaryRepo';
import {getOfflineMilitaryScripts, normalizeRepoText, searchMilitaryRepository} from '../utils/militaryRepoSearch';
import {
  filterVocabItems,
  isGlossaryAvailable,
  resolveVocabView,
  visibleVocabCategoryFilters,
  type VocabCategoryFilter,
  type VocabMode,
} from '../utils/vocabFilters';
import {
  advanceCustomStudyQueue,
  getDueQueueItems,
  getNextScheduledDue,
  orderDueQueueWithDeferred,
} from '../utils/vocabQueue';
import {useSpeechSynthesis} from '../hooks/useSpeech';
import type {SaveVocabFn} from '../hooks/useWordLookup';
import {createId} from '../utils/ids';
import {AddVocabForm} from './vault/AddVocabForm';
import {CustomStudyModal, type CustomStudyLaunchRequest} from './vault/CustomStudyModal';
import {type GlossarySubView, MilitaryGlossaryList} from './vault/MilitaryGlossaryList';
import {RecallCard} from './vault/RecallCard';
import {VaultItemList} from './vault/VaultItemList';
import {VocabCaughtUpCard} from './vault/VocabCaughtUpCard';

interface VocabModuleProps {
  config: MissionConfig;
  items: VocabItem[];
  initialMode?: VocabMode;
  onAddVocab: SaveVocabFn;
  onDeleteVocab: (id: string) => void;
  onUpdateMastery: (id: string, mastery: VocabItem['mastery']) => void;
  onReviewVocabFsrs?: (id: string, rating: VocabFsrsRating) => void;
  onLogHistory: (entry: DrillHistoryEntry) => void;
}

interface CustomStudySession {
  queueIds: string[];
  initialIds: string[];
  label: string;
  updateFsrs: boolean;
  completedCount: number;
}

export const VocabModule: React.FC<VocabModuleProps> = ({
  config,
  items,
  initialMode = 'due',
  onAddVocab,
  onDeleteVocab,
  onUpdateMastery,
  onReviewVocabFsrs,
  onLogHistory,
}) => {
  const [requestedMode, setMode] = useState<VocabMode>(() => initialMode);
  const [requestedCategoryFilter, setCategoryFilter] = useState<VocabCategoryFilter>('all');
  // Military Dict and the Operational/Military Terms filter exist only with Work focus on. If it is switched off
  // while one of them is selected, the normal list is shown instead.
  const workFocus = config.workFocusEnabled;
  const {mode, categoryFilter} = resolveVocabView(
    {mode: requestedMode, categoryFilter: requestedCategoryFilter},
    workFocus
  );
  const [glossarySpecialtyFilter, setGlossarySpecialtyFilter] = useState<'all' | MilitarySpecialty>('all');
  const [glossarySubView, setGlossarySubView] = useState<GlossarySubView>('lexicon');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);

  // Due-queue recall progress. `cardSeq` increments on every grade and keys RecallCard so each
  // new card (even a repeat in a one-card queue) starts with clean input/reveal state.
  const [deferredDueIds, setDeferredDueIds] = useState<string[]>([]);
  const [dueCompletedInSession, setDueCompletedInSession] = useState(0);
  const [cardSeq, setCardSeq] = useState(0);

  // On-demand Custom Study state (finite, non-looping deck; FSRS-safe by default).
  const [customSession, setCustomSession] = useState<CustomStudySession | null>(null);
  const [customPickerOpen, setCustomPickerOpen] = useState(false);
  const [customPickerSeedIds, setCustomPickerSeedIds] = useState<string[]>([]);

  // Optional multi-select in All Vocabulary for hand-picking words into Custom Study.
  const [repoSelecting, setRepoSelecting] = useState(false);
  const [repoSelectedIds, setRepoSelectedIds] = useState<string[]>([]);

  const tts = useSpeechSynthesis();
  const dialectInfo = getDialectInfo(config.language, config.dialect);
  const speak = (text: string, lang: string = dialectInfo.bcp47) =>
    tts.speak(text, {lang, rate: config.speechRate, voiceURI: config.voiceURI});

  const languageItems = useMemo(() => filterItemsByLanguage(items, config.language), [items, config.language]);

  const itemById = useMemo(() => new Map(languageItems.map((item) => [item.id, item])), [languageItems]);

  const filteredItems = useMemo(
    () => filterVocabItems(languageItems, categoryFilter, searchQuery),
    [languageItems, categoryFilter, searchQuery]
  );

  const dueAllLanguageItems = useMemo(
    () => getDueQueueItems(items, config.language),
    [items, config.language]
  );
  const dueTodayCount = dueAllLanguageItems.length;

  const dueFilteredItems = useMemo(
    () => getDueQueueItems(items, config.language, categoryFilter),
    [items, config.language, categoryFilter]
  );
  const otherCategoriesDueCount = Math.max(0, dueTodayCount - dueFilteredItems.length);

  const nextScheduledDue = useMemo(
    () => getNextScheduledDue(items, config.language),
    [items, config.language]
  );

  // Strictly due-only Active Recall queue: future-scheduled cards disappear immediately;
  // same-day learning-step cards rotate to the back so other due cards appear next.
  const dueRecallQueue = useMemo(
    () => orderDueQueueWithDeferred(dueFilteredItems, deferredDueIds),
    [dueFilteredItems, deferredDueIds]
  );
  const currentDueCard = dueRecallQueue[0] ?? null;

  // Finite Custom Study deck (skips any cards deleted mid-session).
  const remainingCustomCards = useMemo(() => {
    if (!customSession) return [];
    return customSession.queueIds
      .map((id) => itemById.get(id))
      .filter((item): item is VocabItem => Boolean(item));
  }, [customSession, itemById]);
  const currentCustomCard = remainingCustomCards[0] ?? null;

  const selectedRepoSet = useMemo(() => new Set(repoSelectedIds), [repoSelectedIds]);

  const offlineMilitaryEntries = useMemo(() => getOfflineMilitaryEntries(config.language), [config.language]);
  const filteredGlossaryEntries = useMemo(
    () => searchMilitaryRepository(config.language, searchQuery, {specialty: glossarySpecialtyFilter}),
    [config.language, glossarySpecialtyFilter, searchQuery]
  );

  const allOfflineScripts = useMemo(() => getOfflineMilitaryScripts(config.language), [config.language]);
  const filteredOfflineScripts = useMemo(() => {
    const base = getOfflineMilitaryScripts(config.language, glossarySpecialtyFilter);
    const q = normalizeRepoText(searchQuery);
    if (!q) return base;
    return base.filter((script) => {
      const hay = normalizeRepoText(
        [
          script.title,
          script.context,
          ...script.keyTerms,
          ...script.turns.flatMap((t) => [t.speaker, t.text, t.english]),
        ].join(' ')
      );
      return hay.includes(q);
    });
  }, [config.language, glossarySpecialtyFilter, searchQuery]);

  const savedNormalizedTerms = useMemo(
    () => new Set(languageItems.map((item) => normalizeLookupKey(item.term))),
    [languageItems]
  );

  const openCustomPicker = (seedIds: string[] = []) => {
    setCustomPickerSeedIds(seedIds);
    setCustomPickerOpen(true);
  };

  const handleLaunchCustomStudy = (request: CustomStudyLaunchRequest) => {
    setCustomSession({
      queueIds: request.cardIds,
      initialIds: request.cardIds,
      label: request.label,
      updateFsrs: request.updateFsrs,
      completedCount: 0,
    });
    setCustomPickerOpen(false);
    setRepoSelecting(false);
    setRepoSelectedIds([]);
    setCardSeq((n) => n + 1);
    setMode('recall');
  };

  const handleExitCustomStudy = () => {
    setCustomSession(null);
    setCardSeq((n) => n + 1);
    setMode('due');
  };

  const handleRepeatCustomStudy = () => {
    if (!customSession) return;
    const validIds = customSession.initialIds.filter((id) => itemById.has(id));
    if (validIds.length === 0) {
      openCustomPicker();
      return;
    }
    setCustomSession({
      ...customSession,
      queueIds: validIds,
      completedCount: 0,
    });
    setCardSeq((n) => n + 1);
  };

  const handleToggleRepoSelect = (id: string) => {
    setRepoSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleExportCsv = () => {
    const targetList = filteredItems.length > 0 ? filteredItems : languageItems;
    if (targetList.length === 0) return;
    const csv = formatVocabToAnkiCsv(targetList);
    const blob = new Blob(['\uFEFF' + csv], {type: 'text/csv;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `linguaforge-ilr-${config.language}-anki-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDueLegacyGrade = (mastery: VocabItem['mastery']) => {
    if (!currentDueCard) return;
    onUpdateMastery(currentDueCard.id, mastery);
    const nextDone = dueCompletedInSession + 1;
    setDueCompletedInSession(nextDone);
    if (nextDone % 3 === 0) {
      onLogHistory({
        id: createId('hist-vocab'),
        module: 'vocab_recall',
        language: currentDueCard.language,
        dialect: currentDueCard.dialect,
        domain: currentDueCard.domain ?? config.domain,
        completedAt: new Date().toISOString(),
        summary: `Reverse Active-Recall Drill (${nextDone} cards reviewed)`,
        scoreLabel: mastery === 'mastered' ? 'Mastered' : 'Active Recall',
      });
    }
    setDeferredDueIds((prev) => [...prev.filter((id) => id !== currentDueCard.id), currentDueCard.id]);
    setCardSeq((n) => n + 1);
  };

  const handleDueFsrsGrade = (rating: VocabFsrsRating) => {
    if (!currentDueCard) return;
    if (onReviewVocabFsrs) {
      onReviewVocabFsrs(currentDueCard.id, rating);
    } else {
      onUpdateMastery(currentDueCard.id, rating === 'again' ? 'new' : rating === 'easy' ? 'mastered' : 'practicing');
    }
    const nextDone = dueCompletedInSession + 1;
    setDueCompletedInSession(nextDone);
    if (nextDone % 3 === 0) {
      onLogHistory({
        id: createId('hist-vocab'),
        module: 'vocab_recall',
        language: currentDueCard.language,
        dialect: currentDueCard.dialect,
        domain: currentDueCard.domain ?? config.domain,
        completedAt: new Date().toISOString(),
        summary: `FSRS Active-Recall Drill (${nextDone} cards reviewed)`,
        scoreLabel: rating === 'easy' ? 'Easy' : rating === 'good' ? 'Good' : rating === 'hard' ? 'Hard' : 'Again',
      });
    }
    setDeferredDueIds((prev) => [...prev.filter((id) => id !== currentDueCard.id), currentDueCard.id]);
    setCardSeq((n) => n + 1);
  };

  const handleCustomFsrsGrade = (rating: VocabFsrsRating) => {
    if (!customSession || !currentCustomCard) return;
    if (customSession.updateFsrs) {
      if (onReviewVocabFsrs) {
        onReviewVocabFsrs(currentCustomCard.id, rating);
      } else {
        onUpdateMastery(
          currentCustomCard.id,
          rating === 'again' ? 'new' : rating === 'easy' ? 'mastered' : 'practicing'
        );
      }
    }
    const validQueueIds = remainingCustomCards.map((c) => c.id);
    const nextQueueIds = advanceCustomStudyQueue(validQueueIds, rating);
    const nextCompleted = rating === 'again' ? customSession.completedCount : customSession.completedCount + 1;
    setCustomSession({
      ...customSession,
      queueIds: nextQueueIds,
      completedCount: nextCompleted,
    });
    if (rating !== 'again' && nextCompleted % 3 === 0) {
      onLogHistory({
        id: createId('hist-vocab'),
        module: 'vocab_recall',
        language: currentCustomCard.language,
        dialect: currentCustomCard.dialect,
        domain: currentCustomCard.domain ?? config.domain,
        completedAt: new Date().toISOString(),
        summary: `Custom Study Active Recall (${nextCompleted} cards)`,
        scoreLabel: customSession.updateFsrs ? 'FSRS Updated' : 'Practice Only',
      });
    }
    setCardSeq((n) => n + 1);
  };

  const handleCustomLegacyGrade = (mastery: VocabItem['mastery']) => {
    const mapped: VocabFsrsRating = mastery === 'new' ? 'again' : mastery === 'mastered' ? 'easy' : 'good';
    handleCustomFsrsGrade(mapped);
  };

  const isCustomRecallActive = mode === 'recall' && customSession !== null;

  return (
    <div className="space-y-6 pb-24 md:pb-0">
      {/* Header & Mode Switch */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-[#23303E]">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-[#94A3B8]">
            {LANGUAGE_LABELS[config.language]} Lexicon ·{' '}
            <span className="font-mono tabular-nums">{languageItems.length}</span> saved ·{' '}
            <span className="font-mono tabular-nums text-[#F3C669]">{dueTodayCount} due today</span> · FSRS
          </p>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#F8FAFC]">
            Vocab &amp; Active Recall
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className={`grid ${workFocus ? 'grid-cols-4' : 'grid-cols-3'} sm:inline-flex items-center p-1 rounded-lg bg-[#111922] border border-[#23303E] w-full sm:w-auto`}
            role="tablist"
            aria-label="Vocab mode"
          >
            <button
              type="button"
              role="tab"
              data-testid="vocab-tab-due"
              aria-selected={mode === 'due'}
              onClick={() => {
                setCustomSession(null);
                setMode('due');
              }}
              className={`flex items-center justify-center min-h-[44px] px-1.5 sm:px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'due' ? 'bg-[#1D2B3A] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              <span className="sm:hidden tabular-nums">Due ({dueTodayCount})</span>
              <span className="hidden sm:inline tabular-nums">Due Now ({dueTodayCount})</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="vocab-tab-all"
              aria-selected={mode === 'browse'}
              onClick={() => setMode('browse')}
              className={`flex items-center justify-center min-h-[44px] px-1.5 sm:px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'browse' ? 'bg-[#1D2B3A] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              <span className="sm:hidden tabular-nums">All ({languageItems.length})</span>
              <span className="hidden sm:inline tabular-nums">All Vocabulary ({languageItems.length})</span>
            </button>
            {isGlossaryAvailable(workFocus) && (
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'glossary'}
                onClick={() => setMode('glossary')}
                className={`flex items-center justify-center gap-1 min-h-[44px] px-1.5 sm:px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === 'glossary' ? 'bg-[#1D2B3A] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-white'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5 text-[#D99B26] shrink-0 hidden sm:inline" />
                <span className="sm:hidden">
                  Military<span className="sr-only"> Dict</span>
                </span>
                <span className="hidden sm:inline">Offline Military Dict</span>
              </button>
            )}
            <button
              type="button"
              role="tab"
              data-testid="vocab-tab-recall"
              aria-selected={mode === 'recall'}
              onClick={() => setMode('recall')}
              className={`flex items-center justify-center gap-1.5 min-h-[44px] px-1.5 sm:px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'recall' ? 'bg-[#D99B26] text-[#0B1117] font-semibold' : 'text-[#94A3B8] hover:text-white'
              }`}
            >
              <Brain className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />
              <span className="sm:hidden">Recall</span>
              <span className="hidden sm:inline">Active Recall</span>
            </button>
          </div>

          {languageItems.length > 0 && mode !== 'glossary' && (
            <button
              type="button"
              data-testid="vocab-custom-study-btn"
              onClick={() => openCustomPicker()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#E6EDF3] hover:text-white hover:border-[#35495E] transition-colors whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-[#D99B26]" />
              <span>Custom Study</span>
            </button>
          )}

          {mode === 'browse' && (
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={languageItems.length === 0}
              className="flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-40 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Anki CSV</span>
            </button>
          )}

          {(mode === 'due' || mode === 'browse') && (
            <button
              type="button"
              onClick={() => setShowAddForm((s) => !s)}
              className="hidden md:inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[52px] rounded-lg bg-[#D99B26] text-[#0B1117] text-xs font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Add Entry</span>
            </button>
          )}
        </div>
      </div>

      {/* Offline Military Repository Sub-View Switch & Search */}
      {mode === 'glossary' && (
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div
            className="inline-flex items-center p-1 rounded-lg bg-[#111922] border border-[#23303E] self-start"
            role="tablist"
            aria-label="Offline military repository view"
          >
            <button
              type="button"
              role="tab"
              aria-selected={glossarySubView === 'lexicon'}
              onClick={() => setGlossarySubView('lexicon')}
              className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                glossarySubView === 'lexicon'
                  ? 'bg-[#1D2B3A] text-[#F8FAFC] border-[#35495E]'
                  : 'text-[#94A3B8] border-transparent hover:text-white'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5 text-[#D99B26]" />
              <span>Lexicon &amp; Radio Calls ({offlineMilitaryEntries.length})</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={glossarySubView === 'scripts'}
              onClick={() => setGlossarySubView('scripts')}
              className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                glossarySubView === 'scripts'
                  ? 'bg-[#1D2B3A] text-[#F8FAFC] border-[#35495E]'
                  : 'text-[#94A3B8] border-transparent hover:text-white'
              }`}
            >
              <Radio className="w-3.5 h-3.5 text-[#D99B26]" />
              <span>Radio &amp; Ops Scripts ({allOfflineScripts.length})</span>
            </button>
          </div>

          <div className="relative w-full md:w-80">
            <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <label htmlFor="vocab-search-input" className="sr-only">
              Search offline {LANGUAGE_LABELS[config.language]} military dictionary
            </label>
            <input
              id="vocab-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search EN, ES/PT, or acronym (JTAC, FOD)…"
              className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] pl-8 pr-3 py-1.5 text-xs text-[#E6EDF3] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#D99B26]"
            />
          </div>
        </div>
      )}

      {/* Filter Bar (hidden during an active Custom Study deck so controls stay focused) */}
      {!isCustomRecallActive && (
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          {mode === 'glossary' ? (
            <div
              className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible pb-0.5 sm:pb-0"
              role="group"
              aria-label="Filter by military specialty"
            >
              <button
                type="button"
                onClick={() => setGlossarySpecialtyFilter('all')}
                aria-pressed={glossarySpecialtyFilter === 'all'}
                className={`px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  glossarySpecialtyFilter === 'all'
                    ? 'bg-[#1D2B3A] text-[#F8FAFC] border border-[#35495E]'
                    : 'text-[#94A3B8] hover:text-white border border-transparent hover:bg-[#111922]'
                }`}
              >
                All Specialties (
                {glossarySubView === 'scripts' ? allOfflineScripts.length : offlineMilitaryEntries.length})
              </button>
              {MILITARY_SPECIALTIES.map((spec) => (
                <button
                  key={spec.id}
                  type="button"
                  onClick={() => setGlossarySpecialtyFilter(spec.id)}
                  aria-pressed={glossarySpecialtyFilter === spec.id}
                  className={`px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    glossarySpecialtyFilter === spec.id
                      ? 'bg-[#1D2B3A] text-[#F8FAFC] border border-[#35495E]'
                      : 'text-[#94A3B8] hover:text-white border border-transparent hover:bg-[#111922]'
                  }`}
                >
                  {spec.shortLabel}
                </button>
              ))}
            </div>
          ) : (
            <div
              className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible pb-0.5 sm:pb-0"
              role="group"
              aria-label="Filter by category"
            >
              {visibleVocabCategoryFilters(workFocus).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  aria-pressed={categoryFilter === cat}
                  className={`px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    categoryFilter === cat
                      ? 'bg-[#1D2B3A] text-[#F8FAFC] border border-[#35495E]'
                      : 'text-[#94A3B8] hover:text-white border border-transparent hover:bg-[#111922]'
                  }`}
                >
                  {cat === 'all' ? 'All Categories' : cat}
                </button>
              ))}
            </div>
          )}

          {mode === 'browse' && (
            <div className="flex items-center gap-2">
              <div className="relative flex-1 md:w-72">
                <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <label htmlFor="vocab-search-input" className="sr-only">
                  Search saved {LANGUAGE_LABELS[config.language]} vocabulary
                </label>
                <input
                  id="vocab-search-input"
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={`Search ${LANGUAGE_LABELS[config.language]} terms…`}
                  className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] pl-8 pr-3 py-1.5 text-xs text-[#E6EDF3] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#D99B26]"
                />
              </div>
              {languageItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setRepoSelecting((prev) => {
                      if (prev) setRepoSelectedIds([]);
                      return !prev;
                    });
                  }}
                  aria-pressed={repoSelecting}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    repoSelecting
                      ? 'border-[#D99B26] bg-[#D99B26]/15 text-[#F3C669]'
                      : 'border-[#23303E] bg-[#111922] text-[#CBD5E1] hover:text-white hover:border-[#35495E]'
                  }`}
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>{repoSelecting ? 'Done picking' : 'Pick words'}</span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Manual Entry Form */}
      {(mode === 'due' || mode === 'browse') && showAddForm && (
        <AddVocabForm config={config} onAdd={onAddVocab} onClose={() => setShowAddForm(false)} />
      )}

      {/* Multi-select action bar in All Vocabulary */}
      {mode === 'browse' && repoSelecting && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#D99B26]/40 bg-[#111922] px-4 py-3">
          <p className="text-xs text-[#CBD5E1]">
            <span className="font-mono font-semibold text-[#F3C669] tabular-nums">{repoSelectedIds.length}</span>{' '}
            {repoSelectedIds.length === 1 ? 'word' : 'words'} selected for Custom Study
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setRepoSelectedIds(filteredItems.map((item) => item.id))}
              className="min-h-[44px] px-3 rounded-lg border border-[#23303E] text-xs font-medium text-[#CBD5E1] hover:text-white whitespace-nowrap"
            >
              Select visible ({filteredItems.length})
            </button>
            <button
              type="button"
              disabled={repoSelectedIds.length === 0}
              onClick={() => openCustomPicker(repoSelectedIds)}
              className="min-h-[52px] px-4 rounded-lg bg-[#D99B26] text-[#0B1117] text-xs font-semibold hover:bg-[#E5AE42] disabled:opacity-40 whitespace-nowrap"
            >
              Study selected ({repoSelectedIds.length})
            </button>
          </div>
        </div>
      )}

      {/* MAIN CONTENT: MILITARY DICT / DUE NOW / ALL VOCABULARY / ACTIVE RECALL */}
      {mode === 'glossary' ? (
        <MilitaryGlossaryList
          config={config}
          subView={glossarySubView}
          entries={filteredGlossaryEntries}
          scripts={filteredOfflineScripts}
          savedTerms={savedNormalizedTerms}
          onAddVocab={onAddVocab}
          onSpeak={(text) => speak(text)}
        />
      ) : mode === 'due' ? (
        languageItems.length === 0 ? (
          <VaultItemList
            language={config.language}
            items={[]}
            totalLanguageCount={0}
            onDeleteVocab={onDeleteVocab}
            onSpeak={speak}
          />
        ) : dueFilteredItems.length === 0 ? (
          <VocabCaughtUpCard
            variant="due"
            language={config.language}
            totalSavedCount={languageItems.length}
            completedInSession={dueCompletedInSession}
            nextDue={nextScheduledDue}
            categoryFilter={categoryFilter}
            otherCategoriesDueCount={otherCategoriesDueCount}
            onStartCustomStudy={() => openCustomPicker()}
            onOpenRepository={() => setMode('browse')}
            onShowAllCategories={() => setCategoryFilter('all')}
          />
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
              <p>
                <span className="font-mono font-semibold text-[#F3C669] tabular-nums">{dueFilteredItems.length}</span>{' '}
                {dueFilteredItems.length === 1 ? 'word' : 'words'} due for review · Graded cards disappear here until
                their next FSRS due date.
              </p>
              <button
                type="button"
                onClick={() => {
                  setCustomSession(null);
                  setMode('recall');
                }}
                className="hidden md:inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[52px] rounded-lg bg-[#D99B26] text-[#0B1117] text-xs font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap"
              >
                <Brain className="w-3.5 h-3.5" />
                <span>Start Active Recall ({dueFilteredItems.length})</span>
              </button>
            </div>
            <VaultItemList
              language={config.language}
              items={dueFilteredItems}
              totalLanguageCount={languageItems.length}
              onDeleteVocab={onDeleteVocab}
              onSpeak={speak}
            />
          </div>
        )
      ) : mode === 'browse' ? (
        <VaultItemList
          language={config.language}
          items={filteredItems}
          totalLanguageCount={languageItems.length}
          onDeleteVocab={onDeleteVocab}
          onSpeak={speak}
          selectable={repoSelecting}
          selectedIds={selectedRepoSet}
          onToggleSelect={handleToggleRepoSelect}
        />
      ) : customSession !== null ? (
        currentCustomCard ? (
          <RecallCard
            key={`custom-${cardSeq}`}
            card={currentCustomCard}
            position={1}
            deckSize={remainingCustomCards.length}
            sessionKind="custom"
            customLabel={customSession.label}
            updateFsrs={customSession.updateFsrs}
            onExitCustom={handleExitCustomStudy}
            onGradeFsrs={handleCustomFsrsGrade}
            onGrade={handleCustomLegacyGrade}
            onSpeak={speak}
          />
        ) : (
          <VocabCaughtUpCard
            variant="custom"
            language={config.language}
            totalSavedCount={languageItems.length}
            completedInSession={customSession.completedCount}
            nextDue={nextScheduledDue}
            customScheduleUpdated={customSession.updateFsrs}
            onStartCustomStudy={() => openCustomPicker()}
            onOpenRepository={() => {
              setCustomSession(null);
              setMode('browse');
            }}
            onRepeatCustom={handleRepeatCustomStudy}
            onReturnToDue={handleExitCustomStudy}
          />
        )
      ) : languageItems.length === 0 ? (
        <div className="rounded-xl border border-[#23303E] bg-[#111922] p-10 text-center text-sm text-[#94A3B8]">
          Save at least one {LANGUAGE_LABELS[config.language]} vocabulary item to launch Reverse Active-Recall drills.
        </div>
      ) : currentDueCard ? (
        <RecallCard
          key={`due-${cardSeq}`}
          card={currentDueCard}
          position={1}
          deckSize={dueRecallQueue.length}
          sessionKind="due"
          onGradeFsrs={handleDueFsrsGrade}
          onGrade={handleDueLegacyGrade}
          onSpeak={speak}
        />
      ) : (
        <VocabCaughtUpCard
          variant="due"
          language={config.language}
          totalSavedCount={languageItems.length}
          completedInSession={dueCompletedInSession}
          nextDue={nextScheduledDue}
          categoryFilter={categoryFilter}
          otherCategoriesDueCount={otherCategoriesDueCount}
          onStartCustomStudy={() => openCustomPicker()}
          onOpenRepository={() => setMode('browse')}
          onShowAllCategories={() => setCategoryFilter('all')}
        />
      )}

      {/* Mobile Thumb-Zone Sticky Primary CTA */}
      {mode !== 'recall' && (
        <div className="md:hidden fixed bottom-above-nav left-0 right-0 z-30 px-safe-4 py-2.5 bg-[#0B1117]/95 backdrop-blur-md border-t border-[#23303E] flex items-center gap-2">
          {languageItems.length === 0 ? (
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="flex-1 inline-flex items-center justify-center gap-2 min-h-[52px] px-4 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>Add Vocab Entry</span>
            </button>
          ) : dueTodayCount > 0 ? (
            <button
              type="button"
              onClick={() => {
                setCustomSession(null);
                setMode('recall');
              }}
              className="flex-1 inline-flex items-center justify-center gap-2 min-h-[52px] px-4 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors"
            >
              <Brain className="w-4 h-4" />
              <span className="tabular-nums">Start Active Recall ({dueTodayCount} due)</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => openCustomPicker()}
              className="flex-1 inline-flex items-center justify-center gap-2 min-h-[52px] px-4 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors"
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span>Custom Study</span>
            </button>
          )}
          {(mode === 'due' || mode === 'browse') && languageItems.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAddForm((s) => !s)}
              aria-label="Add vocab entry"
              className="min-h-[52px] min-w-[52px] flex items-center justify-center rounded-xl border border-[#23303E] bg-[#111922] text-[#F8FAFC]"
            >
              <Plus className="w-5 h-5" />
            </button>
          )}
        </div>
      )}

      {/* On-demand Custom Study Picker Modal */}
      <CustomStudyModal
        key={customPickerOpen ? `open-${customPickerSeedIds.join(',')}` : 'closed'}
        open={customPickerOpen}
        language={config.language}
        items={languageItems}
        workFocus={workFocus}
        initialSelectedIds={customPickerSeedIds}
        onClose={() => setCustomPickerOpen(false)}
        onLaunch={handleLaunchCustomStudy}
      />
    </div>
  );
};
