import React, {useEffect, useState} from 'react';
import {BookmarkPlus, Check, Loader2, Mic, MicOff, Send, Sparkles, Volume2, WifiOff, X} from 'lucide-react';
import type {TutorPersona} from '../../data/tutors';
import type {MilitaryDomain, TalkHowDoLocalsSayOption, VocabItem} from '../../types';
import {requestHowDoLocalsSay} from '../../services/api';
import {useSpeechRecognition, useSpeechSynthesis} from '../../hooks/useSpeech';
import type {SaveVocabFn} from '../../hooks/useWordLookup';
import {buildTalkVocabSaveInput, getSlangLevelSpec, isTermInVocab} from '../../utils/talkLogic';
import {getDialectInfo} from '../../utils/ilrLogic';
import {getCachedHowLocalsSay, incrementApiSavedCount, saveHowLocalsSayCache} from '../../utils/lookupCacheStore';
import {Dialog} from '../shared/Dialog';

interface HowDoLocalsSaySheetProps {
  tutor: TutorPersona;
  slangLevel: number;
  workTalk: boolean;
  domain: MilitaryDomain;
  speechRate: number;
  voiceURI: string;
  vocabItems: VocabItem[];
  onSaveVocab: SaveVocabFn;
  onSavedTerm?: (term: string) => void;
  onClose: () => void;
}

type LookupSourceBadge = 'offline_repo' | 'cache' | 'ai' | null;

function buildCacheKey(
  language: string,
  dialectId: string,
  workTalk: boolean,
  slangLevel: number,
  normalizedQuery: string
): string {
  return `${language}:${dialectId}:${workTalk ? 'work' : 'casual'}:${slangLevel}:${normalizedQuery}`;
}

export const HowDoLocalsSaySheet: React.FC<HowDoLocalsSaySheetProps> = ({
  tutor,
  slangLevel,
  workTalk,
  domain,
  speechRate,
  voiceURI,
  vocabItems,
  onSaveVocab,
  onSavedTerm,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [lastSubmittedQuery, setLastSubmittedQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [versions, setVersions] = useState<TalkHowDoLocalsSayOption[]>([]);
  const [resolvedMeta, setResolvedMeta] = useState<{city: string; regionTag: string} | null>(null);
  const [sourceBadge, setSourceBadge] = useState<LookupSourceBadge>(null);

  const stt = useSpeechRecognition();
  const tts = useSpeechSynthesis();
  const slangSpec = getSlangLevelSpec(slangLevel);
  const dialectInfo = getDialectInfo(tutor.language, tutor.dialectId);

  useEffect(() => {
    const spoken = `${stt.finalTranscript} ${stt.interimTranscript}`.trim();
    if (spoken) {
      setQuery(spoken);
    }
  }, [stt.finalTranscript, stt.interimTranscript]);

  useEffect(() => {
    return () => {
      stt.stopListening();
      tts.stop();
    };
  }, [stt, tts]);

  const handleToggleVoice = () => {
    if (stt.isListening) {
      stt.stopListening();
      return;
    }
    stt.resetTranscript();
    stt.startListening({lang: 'en-US', continuous: false});
  };

  const fetchFromAi = async (clean: string, cacheKey: string) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setError(
        workTalk
          ? 'You appear to be offline. Built-in military, aviation, radio, and previously asked phrases work offline—reconnect to ask AI for custom local slang.'
          : 'You appear to be offline. Previously asked phrases work offline—reconnect to ask AI for custom local slang.'
      );
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await requestHowDoLocalsSay({
        language: tutor.language,
        dialect: tutor.dialectId,
        tutorId: tutor.id,
        workTalk,
        ...(workTalk ? {domain} : {}),
        slangLevel,
        englishQuery: clean,
      });
      setVersions(res.versions);
      setResolvedMeta({city: res.city, regionTag: res.regionTag});
      setSourceBadge('ai');
      saveHowLocalsSayCache(cacheKey, res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to ask right now. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = query.trim();
    if (!clean || loading) return;

    stt.stopListening();
    setError(null);
    setLastSubmittedQuery(clean);

    // 1. Work talk only (Work focus ON): check the built-in offline military repository first
    //    (0 API calls, lazy-loaded chunk). With Work focus off, military phrasing must never surface here.
    const {lookupOfflineMilitaryPhrase, normalizeRepoText} = await import('../../utils/militaryRepoSearch');
    const normQuery = normalizeRepoText(clean);
    const cacheKey = buildCacheKey(tutor.language, tutor.dialectId, workTalk, slangLevel, normQuery);

    const offlineMatch = workTalk ? lookupOfflineMilitaryPhrase(tutor.language, clean) : null;
    if (offlineMatch) {
      incrementApiSavedCount(1);
      setVersions(offlineMatch.options);
      setResolvedMeta({city: 'Offline Military Repo', regionTag: tutor.regionTag});
      setSourceBadge('offline_repo');
      return;
    }

    // 2. Check persistent localStorage cache for previously asked phrases (0 API calls)
    const cached = getCachedHowLocalsSay(cacheKey);
    if (cached) {
      incrementApiSavedCount(1);
      setVersions(cached.versions);
      setResolvedMeta({city: cached.city, regionTag: cached.regionTag});
      setSourceBadge('cache');
      return;
    }

    // 3. Fall back to live AI tutor for custom colloquial / everyday phrasing
    await fetchFromAi(clean, cacheKey);
  };

  const handleAskAiAnyway = async () => {
    const clean = (lastSubmittedQuery || query).trim();
    if (!clean || loading) return;
    const {normalizeRepoText} = await import('../../utils/militaryRepoSearch');
    const cacheKey = buildCacheKey(tutor.language, tutor.dialectId, workTalk, slangLevel, normalizeRepoText(clean));
    await fetchFromAi(clean, cacheKey);
  };

  const handleSaveOption = (opt: TalkHowDoLocalsSayOption) => {
    const regionTag = resolvedMeta?.regionTag ?? tutor.regionTag;
    onSaveVocab(
      buildTalkVocabSaveInput({
        term: opt.expression,
        meaning: opt.literalOrContext,
        exampleSentence: opt.example,
        language: tutor.language,
        dialect: tutor.dialectId,
        tutorId: tutor.id,
        regionTag,
        kind: opt.kind,
        workTalk,
        domain: workTalk ? domain : undefined,
        slangLevel,
      })
    );
    onSavedTerm?.(opt.expression);
  };

  return (
    <Dialog
      labelledBy="how-locals-say-title"
      onClose={onClose}
      closeOnBackdrop
      variant="sheet"
      className="w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl border border-[#23303E] bg-[#111922] p-5 pb-safe-4 sm:pb-5 max-h-full sm:max-h-[85dvh] overflow-y-auto space-y-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <h2 id="how-locals-say-title" className="font-display text-lg font-semibold text-[#F8FAFC]">
            How do locals say…
          </h2>
          <p className="text-xs text-[#94A3B8]">
            {tutor.name} · {tutor.city} ({slangSpec.label}){workTalk ? ' · Checks offline military repo first' : ''}
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close How do locals say"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#23303E] text-[#94A3B8] hover:text-white transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-2.5">
        <label htmlFor="how-locals-say-input" className="block text-xs font-medium text-[#CBD5E1]">
          Ask in English (type or speak)
        </label>
        <div className="flex items-center gap-2">
          <input
            id="how-locals-say-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              workTalk
                ? 'e.g. hydraulic leak, radio check, JTAC, server outage…'
                : 'e.g. I’m running late because of traffic'
            }
            className="flex-1 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] px-3.5 py-2 text-sm text-[#E6EDF3] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#D99B26]"
          />
          {stt.supported && (
            <button
              type="button"
              onClick={handleToggleVoice}
              aria-label={stt.isListening ? 'Stop voice input' : 'Speak English phrase'}
              className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border transition-colors shrink-0 ${
                stt.isListening
                  ? 'border-[#D99B26] bg-[#1B2531] text-[#F3C669]'
                  : 'border-[#23303E] bg-[#0B1117] text-[#CBD5E1] hover:text-white'
              }`}
            >
              {stt.isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
          )}
        </div>

        <button
          type="submit"
          disabled={!query.trim() || loading}
          className="w-full inline-flex items-center justify-center gap-2 min-h-[52px] px-4 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] disabled:opacity-45 transition-colors"
        >
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          <span>{loading ? `Asking ${tutor.name}…` : 'Look up phrase'}</span>
        </button>
      </form>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/40 bg-red-950/30 px-3.5 py-2.5 text-xs text-red-200"
        >
          {error}
        </div>
      )}

      {versions.length > 0 && (
        <div className="space-y-3 pt-1" data-testid="how-locals-say-results">
          {sourceBadge && (
            <div
              data-testid="how-locals-say-source"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2 text-xs"
            >
              {sourceBadge === 'offline_repo' ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                  <WifiOff className="w-3.5 h-3.5 shrink-0" />
                  <span>Offline Military Repo · 0 API calls</span>
                </span>
              ) : sourceBadge === 'cache' ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>Saved locally · 0 API calls</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-[#7DD3FC]">
                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  <span>Answered by {tutor.name} (cached for offline reuse)</span>
                </span>
              )}

              {sourceBadge === 'offline_repo' && (
                <button
                  type="button"
                  onClick={handleAskAiAnyway}
                  disabled={loading}
                  className="text-[#F3C669] hover:text-[#F8FAFC] underline underline-offset-2 transition-colors"
                >
                  Ask {tutor.name} (AI) for local slang too
                </button>
              )}
            </div>
          )}

          {versions.map((opt) => {
            const alreadySaved = isTermInVocab(opt.expression, tutor.language, vocabItems);
            return (
              <div key={opt.expression} className="rounded-xl border border-[#23303E] bg-[#0D141C] p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-base font-semibold text-[#F8FAFC]">{opt.expression}</p>
                    <p className="text-xs text-[#7DD3FC]">
                      {resolvedMeta?.city ?? tutor.city} · {opt.kind}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      tts.speak(opt.expression, {
                        lang: dialectInfo.bcp47,
                        rate: speechRate,
                        voiceURI,
                        natural: true,
                        liveVoice: tutor.voiceName,
                        language: tutor.language,
                        dialect: tutor.dialectId,
                        persona: 'sample',
                      })
                    }
                    aria-label={`Listen to ${opt.expression}`}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#23303E] text-[#CBD5E1] hover:text-[#F3C669] transition-colors shrink-0"
                  >
                    <Volume2 className="w-4 h-4" />
                  </button>
                </div>

                <p className="text-sm text-[#E6EDF3]">{opt.literalOrContext}</p>
                {opt.nuance && <p className="text-xs text-[#94A3B8] leading-relaxed">{opt.nuance}</p>}
                {opt.example && (
                  <p className="text-xs italic text-[#CBD5E1] border-l-2 border-[#D99B26]/50 pl-2.5">
                    &ldquo;{opt.example}&rdquo;
                  </p>
                )}

                <div className="pt-1 flex justify-end">
                  <button
                    type="button"
                    disabled={alreadySaved}
                    onClick={() => handleSaveOption(opt)}
                    className={`inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-lg text-xs font-semibold transition-colors ${
                      alreadySaved
                        ? 'border border-emerald-500/35 bg-emerald-950/25 text-emerald-300 cursor-default'
                        : 'bg-[#D99B26] text-[#0B1117] hover:bg-[#E5AE42]'
                    }`}
                  >
                    {alreadySaved ? <Check className="w-3.5 h-3.5" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
                    <span>{alreadySaved ? 'Already in Vocab' : 'Save to Vocab'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Dialog>
  );
};
