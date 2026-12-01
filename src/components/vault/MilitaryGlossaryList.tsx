import React, {useState} from 'react';
import {BookmarkPlus, Check, ChevronDown, ChevronUp, Eye, EyeOff, Radio, Volume2} from 'lucide-react';
import type {MissionConfig} from '../../types';
import type {SaveVocabFn} from '../../hooks/useWordLookup';
import {LANGUAGE_LABELS} from '../../utils/ilrLogic';
import {getSpecialtyInfo, type OfflineMilitaryEntry, type OfflineMilitaryScript} from '../../data/militaryRepo';
import {normalizeLookupKey} from '../../utils/localDictionary';
import {lookupMilitaryRepoWord} from '../../utils/militaryRepoSearch';

export type GlossaryEntry = OfflineMilitaryEntry;
export type GlossarySubView = 'lexicon' | 'scripts';

interface MilitaryGlossaryListProps {
  config: MissionConfig;
  subView: GlossarySubView;
  entries: GlossaryEntry[];
  scripts: OfflineMilitaryScript[];
  /** Normalized terms already in the vault, shown as "In Vocab". */
  savedTerms: Set<string>;
  onAddVocab: SaveVocabFn;
  onSpeak: (text: string) => void;
}

const KIND_LABELS: Record<OfflineMilitaryEntry['kind'], string> = {
  radio_call: 'Radio Call',
  phrase: 'Phrase',
  term: 'Term',
};

/** Built-in offline Air Force & joint military dictionary + radio/ops scripts with zero API calls. */
export const MilitaryGlossaryList: React.FC<MilitaryGlossaryListProps> = ({
  config,
  subView,
  entries,
  scripts,
  savedTerms,
  onAddVocab,
  onSpeak,
}) => {
  const [expandedScripts, setExpandedScripts] = useState<Record<string, boolean>>(() =>
    scripts[0] ? {[scripts[0].id]: true} : {}
  );
  const [showEnglishByScript, setShowEnglishByScript] = useState<Record<string, boolean>>({});
  const [savedScriptIds, setSavedScriptIds] = useState<Record<string, boolean>>({});

  const toggleScript = (id: string) => {
    setExpandedScripts((prev) => ({...prev, [id]: !prev[id]}));
  };

  const toggleEnglish = (id: string) => {
    setShowEnglishByScript((prev) => ({...prev, [id]: prev[id] === false}));
  };

  const handleSaveScriptKeyTerms = (script: OfflineMilitaryScript) => {
    for (const term of script.keyTerms) {
      if (savedTerms.has(normalizeLookupKey(term))) continue;
      const repoHit = lookupMilitaryRepoWord(config.language, [term]);
      onAddVocab({
        term: repoHit?.term ?? term,
        englishConcept: repoHit?.meaning ?? `${script.title} (${getSpecialtyInfo(script.specialty).shortLabel})`,
        contextSentence: repoHit?.example ?? script.turns[0]?.text ?? script.context,
        registerTag: repoHit?.register ?? 'Operational / Radio',
        category: 'Operational/Military Terms',
        language: config.language,
        dialect: config.dialect,
        domain: script.domain,
        source: 'manual',
      });
    }
    setSavedScriptIds((prev) => ({...prev, [script.id]: true}));
  };

  if (subView === 'scripts') {
    return (
      <div className="space-y-3" data-testid="offline-military-scripts">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
          <span>
            Built-in offline {LANGUAGE_LABELS[config.language]} radio &amp; ops scripts —{' '}
            <span className="font-mono text-[#E6EDF3] tabular-nums">{scripts.length}</span>{' '}
            {scripts.length === 1 ? 'conversation' : 'conversations'} ready with zero API calls
          </span>
        </div>

        {scripts.length === 0 ? (
          <div className="rounded-xl border border-[#23303E] bg-[#111922] p-10 text-center space-y-2">
            <p className="text-sm font-medium text-[#E6EDF3]">
              No offline {LANGUAGE_LABELS[config.language]} scripts match that filter.
            </p>
            <p className="text-xs text-[#94A3B8]">
              Try selecting &ldquo;All Specialties&rdquo; or clearing the search.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {scripts.map((script) => {
              const isOpen = Boolean(expandedScripts[script.id]);
              const showEnglish = showEnglishByScript[script.id] !== false;
              const allKeyTermsSaved =
                savedScriptIds[script.id] || script.keyTerms.every((t) => savedTerms.has(normalizeLookupKey(t)));
              const specialtyInfo = getSpecialtyInfo(script.specialty);

              return (
                <section
                  key={`${config.language}-${script.id}`}
                  className="rounded-xl border border-[#23303E] bg-[#111922] overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => toggleScript(script.id)}
                    aria-expanded={isOpen}
                    className="w-full p-4 sm:p-5 flex items-start justify-between gap-4 text-left hover:bg-[#141E29] transition-colors"
                  >
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Radio className="w-3.5 h-3.5 text-[#D99B26] shrink-0" />
                        <h3 className="text-base font-semibold text-[#F8FAFC]">{script.title}</h3>
                      </div>
                      <p className="text-xs text-[#94A3B8] leading-relaxed">{script.context}</p>
                      <p className="text-xs text-[#7D8FA3]">
                        {specialtyInfo.shortLabel}
                        <span className="mx-1.5" aria-hidden="true">
                          ·
                        </span>
                        {script.turns.length} turns
                        <span className="mx-1.5" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-emerald-400">Offline Ready</span>
                      </p>
                    </div>
                    <span className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#23303E] text-[#CBD5E1] shrink-0">
                      {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="border-t border-[#1D2835] bg-[#0D141C] p-4 sm:p-5 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs text-[#94A3B8]">
                          Key terms: <span className="text-[#CBD5E1]">{script.keyTerms.join(' · ')}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => toggleEnglish(script.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-xs text-[#CBD5E1] hover:text-white transition-colors"
                          >
                            {showEnglish ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            <span>{showEnglish ? 'Hide English' : 'Show English'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={allKeyTermsSaved}
                            onClick={() => handleSaveScriptKeyTerms(script)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] rounded-lg text-xs font-semibold transition-colors ${
                              allKeyTermsSaved
                                ? 'border border-emerald-500/35 bg-emerald-950/25 text-emerald-300 cursor-default'
                                : 'bg-[#D99B26] text-[#0B1117] hover:bg-[#E5AE42]'
                            }`}
                          >
                            {allKeyTermsSaved ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <BookmarkPlus className="w-3.5 h-3.5" />
                            )}
                            <span>{allKeyTermsSaved ? 'Key Terms in Vocab' : 'Save Key Terms to Vocab'}</span>
                          </button>
                        </div>
                      </div>

                      <ol className="space-y-2.5">
                        {script.turns.map((turn, idx) => (
                          <li
                            key={`${script.id}-turn-${idx}`}
                            className="rounded-lg border border-[#23303E] bg-[#111922] p-3.5 flex items-start justify-between gap-3"
                          >
                            <div className="space-y-1 min-w-0 flex-1">
                              <p className="text-[11px] font-mono uppercase tracking-wide text-[#F3C669]">
                                {idx + 1}. {turn.speaker}
                              </p>
                              <p className="text-sm text-[#F8FAFC] leading-relaxed">{turn.text}</p>
                              {showEnglish && <p className="text-xs text-[#94A3B8] leading-relaxed">{turn.english}</p>}
                            </div>
                            <button
                              type="button"
                              onClick={() => onSpeak(turn.text)}
                              aria-label={`Listen to turn ${idx + 1} by ${turn.speaker}`}
                              className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#23303E] text-[#CBD5E1] hover:text-[#F3C669] hover:border-[#35495E] transition-colors shrink-0"
                            >
                              <Volume2 className="w-4 h-4" />
                            </button>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="offline-military-lexicon">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#94A3B8]">
        <span>
          Built-in offline {LANGUAGE_LABELS[config.language]} Air Force &amp; joint military repository —{' '}
          <span className="font-mono text-[#E6EDF3] tabular-nums">{entries.length}</span>{' '}
          {entries.length === 1 ? 'entry' : 'entries'} ready with zero API calls
        </span>
      </div>

      {entries.length === 0 ? (
        <div className="rounded-xl border border-[#23303E] bg-[#111922] p-10 text-center space-y-2">
          <p className="text-sm font-medium text-[#E6EDF3]">
            No offline {LANGUAGE_LABELS[config.language]} military terms match that search.
          </p>
          <p className="text-xs text-[#94A3B8]">
            Try clearing the specialty filter or searching by English, {LANGUAGE_LABELS[config.language]}, or acronym
            (e.g., JTAC, FOD, ISR, PPR).
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-[#23303E] bg-[#111922] divide-y divide-[#1D2835]">
          {entries.map((entry) => {
            const alreadySaved = savedTerms.has(normalizeLookupKey(entry.term));
            const specialtyInfo = getSpecialtyInfo(entry.specialty);
            return (
              <div
                key={`${config.language}-${entry.id}`}
                className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 hover:bg-[#141E29] transition-colors"
              >
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h3 className="text-base font-semibold text-[#F8FAFC]">{entry.term}</h3>
                    <span className="text-sm text-[#CBD5E1]">{entry.meaning}</span>
                    {entry.needsReview && (
                      <span
                        data-testid="military-unverified-badge"
                        title={`Awaiting a native speaker's check: ${entry.needsReview}`}
                        className="inline-flex items-center px-1.5 py-0.5 rounded border border-[#F3C669]/60 text-[11px] font-semibold uppercase tracking-wide text-[#F3C669]"
                      >
                        Unverified
                      </span>
                    )}
                  </div>
                  {entry.needsReview && (
                    <p className="text-xs text-[#F3C669]">
                      Awaiting a native speaker&apos;s check: {entry.needsReview}
                    </p>
                  )}
                  {entry.alt && (
                    <p className="text-xs text-[#7DD3FC]">
                      Also used: <span className="text-[#CBD5E1]">{entry.alt}</span>
                    </p>
                  )}
                  <p className="text-xs text-[#94A3B8] leading-relaxed">{entry.note}</p>
                  {entry.example && (
                    <p className="text-xs italic text-[#CBD5E1] border-l-2 border-[#D99B26]/50 pl-2.5">
                      &ldquo;{entry.example}&rdquo;
                    </p>
                  )}
                  <p className="text-xs text-[#7D8FA3]">
                    {specialtyInfo.shortLabel}
                    <span className="mx-1.5" aria-hidden="true">
                      ·
                    </span>
                    <span className={entry.kind === 'radio_call' ? 'text-[#F3C669]' : 'text-[#94A3B8]'}>
                      {KIND_LABELS[entry.kind]}
                    </span>
                    <span className="mx-1.5" aria-hidden="true">
                      ·
                    </span>
                    {entry.register}
                    <span className="mx-1.5" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-emerald-400">Offline Ready</span>
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onSpeak(entry.term)}
                    aria-label={`Listen to ${entry.term}`}
                    className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#23303E] text-[#CBD5E1] hover:text-[#F3C669] hover:border-[#35495E] transition-colors"
                  >
                    <Volume2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={alreadySaved}
                    onClick={() =>
                      onAddVocab({
                        term: entry.term,
                        englishConcept: entry.meaning,
                        contextSentence: entry.example || entry.note,
                        registerTag: entry.register,
                        category: entry.category,
                        language: config.language,
                        dialect: config.dialect,
                        domain: entry.domain,
                        source: 'manual',
                      })
                    }
                    aria-label={alreadySaved ? `${entry.term} already in Vocab` : `Save ${entry.term} to Vocab`}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                      alreadySaved
                        ? 'border border-emerald-500/35 bg-emerald-950/25 text-emerald-300 cursor-default'
                        : 'bg-[#D99B26] text-[#0B1117] hover:bg-[#E5AE42]'
                    }`}
                  >
                    {alreadySaved ? <Check className="w-3.5 h-3.5" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
                    <span>{alreadySaved ? 'In Vocab' : 'Save to Vocab'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
