import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Briefcase, ExternalLink, Globe, Headphones, Newspaper, RefreshCw, Search, Sparkles, X} from 'lucide-react';
import type {
  AppendErrorEventsFn,
  BriefHeadlineSearchResponse,
  BriefIlrLevel,
  BriefItem,
  BriefMediaType,
  BriefTopic,
  DlptDrillResult,
  DrillHistoryEntry,
  MissionConfig,
  RecordErrorLogFn,
  VocabItem,
} from '../../types';
import {BRIEF_ILR_LEVELS, BRIEF_TOPICS, SEED_BRIEF_ITEMS} from '../../utils/briefLogic';
import {getTargetNewsCountry} from '../../utils/briefNewsCountry';
import {fetchBriefFeed, searchBriefHeadlines, triggerBriefRefresh} from '../../services/api';
import type {SaveVocabFn} from '../../hooks/useWordLookup';
import {getDialectInfo, LANGUAGE_LABELS} from '../../utils/ilrLogic';
import {BriefFeedCard} from './BriefFeedCard';
import {SearchSuggestions} from './SearchSuggestions';
import {BriefDrillModal} from './BriefDrillModal';
import {BriefGistModal} from './BriefGistModal';
import {BriefStudySheet} from './BriefStudySheet';

interface BriefModuleProps {
  config: MissionConfig;
  vocabItems: VocabItem[];
  onSaveVocab: SaveVocabFn;
  onLogHistory: (entry: DrillHistoryEntry) => void;
  onSaveDlptResult: (result: DlptDrillResult) => void;
  onRecordErrorLog: RecordErrorLogFn;
  onAppendErrorEvents?: AppendErrorEventsFn;
  onBriefItBack: (item: BriefItem) => void;
}

export const BriefModule: React.FC<BriefModuleProps> = ({
  config,
  vocabItems,
  onSaveVocab,
  onLogHistory,
  onSaveDlptResult,
  onRecordErrorLog,
  onAppendErrorEvents,
  onBriefItBack,
}) => {
  const [mediaType, setMediaType] = useState<BriefMediaType>('audio');
  const [selectedLevel, setSelectedLevel] = useState<'all' | BriefIlrLevel>('all');
  const [selectedTopic, setSelectedTopic] = useState<'all' | BriefTopic>('all');
  const [workFilterActive, setWorkFilterActive] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [items, setItems] = useState<BriefItem[]>([]);
  const [loading, setLoading] = useState(true);
  // Set when the feed request fails, so a server problem isn't shown as "no stories match your filters".
  const [feedError, setFeedError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [searchingHeadlines, setSearchingHeadlines] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [headlineSearchResult, setHeadlineSearchResult] = useState<BriefHeadlineSearchResponse | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const loadSeqRef = useRef(0);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(null);

  // Modals
  const [drillItem, setDrillItem] = useState<BriefItem | null>(null);
  const [gistItem, setGistItem] = useState<BriefItem | null>(null);
  const [studyItem, setStudyItem] = useState<BriefItem | null>(null);

  const dialect = getDialectInfo(config.language, config.dialect);
  const targetCountry = getTargetNewsCountry(config.language, config.dialect);
  const activeHeadlineSearch =
    headlineSearchResult &&
    headlineSearchResult.language === config.language &&
    headlineSearchResult.dialectId === targetCountry.dialectId &&
    mediaType === 'text'
      ? headlineSearchResult
      : null;

  // Typing in the search box must not send a request per keystroke: they share the per-minute API limit.
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchQuery.trim()), 350);
    return () => window.clearTimeout(t);
  }, [searchQuery]);

  const loadFeed = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setFeedError(null);
    try {
      const data = await fetchBriefFeed({
        language: config.language,
        mediaType,
        level: selectedLevel !== 'all' ? selectedLevel : undefined,
        topic: selectedTopic !== 'all' ? selectedTopic : undefined,
        workFilter: workFilterActive,
        userDomain: workFilterActive ? config.domain : undefined,
        searchQuery: debouncedQuery || undefined,
      });
      // A slower, older request must not overwrite the answer to the filters now on screen.
      if (seq !== loadSeqRef.current) return;
      setItems(data.items);
      setLastRefreshedAt(data.lastRefreshedAt);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      // Keep what was already on screen (it may be cached stories) and say what went wrong.
      setFeedError(err instanceof Error ? err.message : 'The news feed is unavailable right now.');
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [config.language, config.domain, mediaType, selectedLevel, selectedTopic, workFilterActive, debouncedQuery]);

  useEffect(() => {
    loadFeed();
  }, [loadFeed]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    setRefreshError(null);
    try {
      await triggerBriefRefresh();
      await loadFeed();
    } catch (err) {
      setRefreshError(
        err instanceof Error
          ? `${err.message}`
          : "Couldn't check for new stories. The stories below are still available."
      );
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleSearchHeadlines = async () => {
    setSearchingHeadlines(true);
    setSearchError(null);
    if (mediaType !== 'text') {
      setMediaType('text');
    }
    try {
      const result = await searchBriefHeadlines({
        language: config.language,
        dialect: config.dialect,
        topic: selectedTopic !== 'all' ? selectedTopic : undefined,
        workFocus: config.workFocusEnabled && workFilterActive,
        userDomain: config.workFocusEnabled && workFilterActive ? config.domain : undefined,
        query: searchQuery.trim() || undefined,
      });
      // Grounded results are shown on their own, with Google's Search Suggestions, and only to this learner
      // (Google's terms): they are not mixed into the feed list below.
      setHeadlineSearchResult(result);
    } catch (err) {
      setSearchError(
        err instanceof Error
          ? err.message
          : `Could not fetch recent headlines from ${targetCountry.displayLabel}. Please try again.`
      );
    } finally {
      setSearchingHeadlines(false);
    }
  };

  const handleResetFilters = () => {
    setSelectedLevel('all');
    setSelectedTopic('all');
    setWorkFilterActive(false);
    setSearchQuery('');
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="space-y-1.5 pb-4 border-b border-[#23303E]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs font-medium text-[#94A3B8]">
            Open-source news + practice stories · {LANGUAGE_LABELS[config.language]} ({dialect.short})
          </p>
          {lastRefreshedAt && (
            <p className="text-[11px] text-[#7D8FA3]">
              Updated {new Date(lastRefreshedAt).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#F8FAFC]">Daily Brief</h1>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="brief-search-headlines-btn"
              onClick={() => void handleSearchHeadlines()}
              disabled={searchingHeadlines}
              aria-label={
                searchingHeadlines
                  ? `Searching ${targetCountry.countryName}… (Google Search)`
                  : `Live ${targetCountry.countryName} headlines: recent news via Google Search for reading practice`
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg border border-[#7DD3FC]/50 bg-[#7DD3FC]/10 text-xs font-semibold text-[#7DD3FC] hover:bg-[#7DD3FC]/20 disabled:opacity-60 transition-colors"
            >
              <Globe className={`w-3.5 h-3.5 ${searchingHeadlines ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>
                {searchingHeadlines
                  ? `Searching ${targetCountry.countryName}…`
                  : `Live ${targetCountry.countryName} headlines`}
              </span>
            </button>
            <button
              type="button"
              onClick={handleRefresh}
              disabled={isRefreshing}
              aria-label="Refresh open-source feed"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-xs font-semibold text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-[#D99B26]' : ''}`} />
              <span>{isRefreshing ? 'Checking feeds…' : 'Refresh'}</span>
            </button>
          </div>
        </div>
        <p className="text-xs sm:text-sm text-[#94A3B8] max-w-2xl leading-relaxed">
          Open-source radio broadcasts, live {targetCountry.displayLabel} headlines via Google Search, and passages
          rated across ILR Levels 2 to 3+. Practice with DLPT-style drills or brief a story back in an OPI.
        </p>
      </div>

      {/* Controls: Segmented Media Type + Search + Filter Chips */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* Segmented Listening | Reading Toggle */}
          <div
            role="tablist"
            aria-label="Media format"
            className="inline-flex p-1 rounded-xl bg-[#0B1117] border border-[#23303E] shrink-0"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mediaType === 'audio'}
              onClick={() => setMediaType('audio')}
              className={`inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
                mediaType === 'audio' ? 'bg-[#D99B26] text-[#0B1117]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              <Headphones className="w-4 h-4" />
              <span>Listening</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mediaType === 'text'}
              onClick={() => setMediaType('text')}
              className={`inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
                mediaType === 'text' ? 'bg-[#D99B26] text-[#0B1117]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              <Newspaper className="w-4 h-4" />
              <span>Reading</span>
            </button>
          </div>

          {/* Search Bar */}
          <div className="relative flex-1 max-w-xs">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#94A3B8]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search headline or topic…"
              aria-label="Search brief articles"
              className="w-full min-h-[44px] pl-9 pr-3 py-2 rounded-xl bg-[#0B1117] border border-[#23303E] text-xs sm:text-sm text-[#F8FAFC] placeholder-[#7D8FA3] focus:border-[#D99B26] focus:outline-none transition-colors"
            />
          </div>
        </div>

        {/* Filter Chips Bar */}
        <div className="space-y-2 pt-1">
          {/* Level Chips */}
          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="ILR Level filter">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#7D8FA3] mr-1">Level:</span>
            <button
              type="button"
              role="radio"
              aria-checked={selectedLevel === 'all'}
              onClick={() => setSelectedLevel('all')}
              className={`px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-semibold transition-colors ${
                selectedLevel === 'all'
                  ? 'bg-[#7DD3FC] text-[#0B1117]'
                  : 'bg-[#111922] border border-[#23303E] text-[#94A3B8] hover:text-white'
              }`}
            >
              All levels
            </button>
            {BRIEF_ILR_LEVELS.map((lvl) => (
              <button
                key={lvl}
                type="button"
                role="radio"
                aria-checked={selectedLevel === lvl}
                onClick={() => setSelectedLevel(lvl)}
                className={`px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-semibold transition-colors ${
                  selectedLevel === lvl
                    ? 'bg-[#7DD3FC] text-[#0B1117]'
                    : 'bg-[#111922] border border-[#23303E] text-[#94A3B8] hover:text-white'
                }`}
              >
                Level {lvl}
              </button>
            ))}
          </div>

          {/* Topic Chips + Optional Work Chip */}
          <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Topic filter">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#7D8FA3] mr-1">Topic:</span>
            <button
              type="button"
              role="radio"
              aria-checked={selectedTopic === 'all'}
              onClick={() => setSelectedTopic('all')}
              className={`px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-semibold transition-colors ${
                selectedTopic === 'all'
                  ? 'bg-[#D99B26] text-[#0B1117]'
                  : 'bg-[#111922] border border-[#23303E] text-[#94A3B8] hover:text-white'
              }`}
            >
              All topics
            </button>
            {BRIEF_TOPICS.map((top) => (
              <button
                key={top.id}
                type="button"
                role="radio"
                aria-checked={selectedTopic === top.id}
                onClick={() => setSelectedTopic(top.id)}
                className={`px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-semibold transition-colors ${
                  selectedTopic === top.id
                    ? 'bg-[#D99B26] text-[#0B1117]'
                    : 'bg-[#111922] border border-[#23303E] text-[#94A3B8] hover:text-white'
                }`}
              >
                {top.label}
              </button>
            ))}

            {/* Work Chip (Shown only when Work focus is ON in Settings, never selected by default) */}
            {config.workFocusEnabled && (
              <button
                type="button"
                onClick={() => setWorkFilterActive(!workFilterActive)}
                aria-pressed={workFilterActive}
                className={`inline-flex items-center gap-1 px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-semibold border transition-colors ${
                  workFilterActive
                    ? 'bg-[#D99B26] text-[#0B1117] border-[#D99B26]'
                    : 'bg-[#111922] border-[#D99B26]/40 text-[#F3C669] hover:bg-[#D99B26]/10'
                }`}
              >
                <Briefcase className="w-3 h-3" />
                <span>Work focus</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Feed List */}
      <section aria-label="Brief passages list" className="space-y-4">
        {searchError && (
          <div
            role="alert"
            data-testid="brief-search-error"
            className="rounded-xl border border-[#F87171]/40 bg-red-950/30 px-4 py-3 text-xs sm:text-sm text-red-200 flex flex-wrap items-center justify-between gap-3"
          >
            <p className="min-w-0 flex-1">{searchError}</p>
            <button
              type="button"
              onClick={() => void handleSearchHeadlines()}
              disabled={searchingHeadlines}
              className="inline-flex items-center gap-1.5 min-h-[52px] px-4 rounded-lg bg-[#D99B26] text-[#0B1117] text-xs font-semibold hover:bg-[#E5AE42] shrink-0"
            >
              <Globe className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Retry search</span>
            </button>
          </div>
        )}

        {activeHeadlineSearch && (
          <div
            data-testid="brief-search-grounding-banner"
            className="rounded-xl border border-[#7DD3FC]/35 bg-[#111922] px-4 py-3.5 space-y-2"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#7DD3FC]">
                    <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Live {activeHeadlineSearch.regionLabel} headlines</span>
                  </span>
                  <span aria-hidden="true" className="text-[#35495E]">
                    ·
                  </span>
                  <span className="text-[#CBD5E1]">
                    {activeHeadlineSearch.items.length} reading{' '}
                    {activeHeadlineSearch.items.length === 1 ? 'brief' : 'briefs'} via Google Search
                  </span>
                  <span aria-hidden="true" className="text-[#35495E]">
                    ·
                  </span>
                  <span className="text-[#7D8FA3]">
                    {new Date(activeHeadlineSearch.searchedAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                {activeHeadlineSearch.groundingSources.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-[#94A3B8]">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#7D8FA3]">
                      Grounded sources:
                    </span>
                    {activeHeadlineSearch.groundingSources.slice(0, 6).map((src) => (
                      <a
                        key={src.uri}
                        href={src.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[#7DD3FC] hover:text-white underline underline-offset-2 max-w-[240px]"
                      >
                        <span className="truncate">{src.title}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                      </a>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setHeadlineSearchResult(null)}
                aria-label="Close live headlines"
                className="inline-flex items-center justify-center w-11 h-11 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#1A2634] shrink-0 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <SearchSuggestions html={activeHeadlineSearch.searchEntryPointHtml ?? ''} />
            <div className="grid grid-cols-1 gap-4 pt-1" data-testid="brief-search-results">
              {activeHeadlineSearch.items.map((item) => (
                <BriefFeedCard
                  key={item.id}
                  item={item}
                  onOpenDrill={(it) => setDrillItem(it)}
                  onBriefItBack={onBriefItBack}
                  onOpenStudy={(it) => setStudyItem(it)}
                />
              ))}
            </div>
          </div>
        )}

        {(feedError || refreshError) && (
          <div
            role="alert"
            data-testid="brief-feed-error"
            className="rounded-xl border border-[#F87171]/40 bg-red-950/30 px-4 py-3 text-xs sm:text-sm text-red-200 flex flex-wrap items-center justify-between gap-3"
          >
            <p className="min-w-0 flex-1">
              {feedError ?? refreshError}
              {items.length > 0 ? ' The stories below were loaded earlier and still work.' : ''}
            </p>
            <button
              type="button"
              onClick={() => void loadFeed()}
              className="inline-flex items-center gap-1.5 min-h-[52px] px-4 rounded-lg bg-[#D99B26] text-[#0B1117] text-xs font-semibold hover:bg-[#E5AE42] shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Try again</span>
            </button>
          </div>
        )}
        {loading && !searchingHeadlines ? (
          <div className="py-20 flex flex-col items-center justify-center gap-3 text-[#94A3B8]">
            <span className="h-5 w-5 rounded-full border-2 border-[#D99B26] border-t-transparent animate-spin" />
            <p className="text-sm">Loading authentic passages…</p>
          </div>
        ) : items.length === 0 && feedError ? null : items.length === 0 ? (
          <div className="p-8 sm:p-12 rounded-xl border border-[#23303E] bg-[#111922] text-center space-y-3">
            <Sparkles className="w-8 h-8 text-[#94A3B8] mx-auto" />
            <p className="text-sm sm:text-base font-semibold text-[#F8FAFC]">No passages found for this combination</p>
            <p className="text-xs text-[#94A3B8] max-w-sm mx-auto leading-relaxed">
              Try switching media format, widening your level filter, or clearing the search keyword.
            </p>
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center px-4 py-2 min-h-[52px] rounded-lg bg-[#D99B26] text-[#0B1117] text-xs font-semibold hover:bg-[#E5AE42] transition-colors"
            >
              Reset all filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {items.map((item) => (
              <BriefFeedCard
                key={item.id}
                item={item}
                onOpenDrill={(it) => setDrillItem(it)}
                onOpenGist={item.mediaType === 'audio' ? (it) => setGistItem(it) : undefined}
                onBriefItBack={onBriefItBack}
                onOpenStudy={(it) => setStudyItem(it)}
              />
            ))}
          </div>
        )}
      </section>

      {/* Legal & Copyright Safeguard Footer */}
      <footer className="pt-6 border-t border-[#23303E] text-center text-xs text-[#7D8FA3] space-y-1">
        <p className="italic font-medium">Sources are linked or embedded, never copied.</p>
        <p className="text-[11px] text-[#94A3B8]">
          Articles and broadcasts remain the intellectual property of their original publishers. Transcripts and
          excerpts are utilized solely for language proficiency assessment.
        </p>
      </footer>

      {/* DLPT Drill Modal */}
      {drillItem && (
        <BriefDrillModal
          item={drillItem}
          allPassages={[...(activeHeadlineSearch?.items ?? []), ...items, ...SEED_BRIEF_ITEMS]}
          config={config}
          vocabItems={vocabItems}
          onClose={() => setDrillItem(null)}
          onLogHistory={onLogHistory}
          onSaveDlptResult={onSaveDlptResult}
          onAppendErrorEvents={onAppendErrorEvents}
          onSaveVocab={onSaveVocab}
          onBriefItBack={(it) => {
            setDrillItem(null);
            onBriefItBack(it);
          }}
        />
      )}

      {/* Phase 7 Gist Drill Modal */}
      {gistItem && (
        <BriefGistModal
          item={gistItem}
          audioPool={[...items, ...SEED_BRIEF_ITEMS]}
          config={config}
          vocabItems={vocabItems}
          onClose={() => setGistItem(null)}
          onLogHistory={onLogHistory}
          onRecordErrorLog={onRecordErrorLog}
          onAppendErrorEvents={onAppendErrorEvents}
          onSaveVocab={onSaveVocab}
        />
      )}

      {/* Study Excerpt Sheet */}
      {studyItem && (
        <BriefStudySheet
          item={studyItem}
          config={config}
          vocabItems={vocabItems}
          onClose={() => setStudyItem(null)}
          onSaveVocab={onSaveVocab}
        />
      )}
    </div>
  );
};
