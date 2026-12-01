import React from 'react';
import {Check, Trash2, Volume2} from 'lucide-react';
import type {TargetLanguage, VocabItem} from '../../types';
import {getDialectInfo, getDomainInfo, LANGUAGE_LABELS} from '../../utils/ilrLogic';
import {formatDueSummary, isVocabCardDueToday} from '../../utils/vocabFsrsCore';

interface VaultItemListProps {
  language: TargetLanguage;
  items: VocabItem[];
  totalLanguageCount?: number;
  onDeleteVocab: (id: string) => void;
  onSpeak: (text: string, lang: string) => void;
  /** Optional multi-select mode for picking words into Custom Study directly from All Vocabulary. */
  selectable?: boolean;
  selectedIds?: ReadonlySet<string>;
  onToggleSelect?: (id: string) => void;
}

const MASTERY_LABELS: Record<VocabItem['mastery'], {label: string; className: string}> = {
  mastered: {label: 'Mastered', className: 'text-emerald-400'},
  practicing: {label: 'Practicing', className: 'text-amber-300'},
  new: {label: 'New', className: 'text-[#94A3B8]'},
};

const SOURCE_LABELS: Record<NonNullable<VocabItem['source']>, string> = {
  talk: 'Talk',
  opi: 'OPI',
  brief: 'Brief',
  manual: 'Manual',
};

/** The user's saved vocabulary for the current language and filters. */
export const VaultItemList: React.FC<VaultItemListProps> = ({
  language,
  items,
  totalLanguageCount,
  onDeleteVocab,
  onSpeak,
  selectable = false,
  selectedIds,
  onToggleSelect,
}) =>
  items.length === 0 ? (
    <div className="rounded-xl border border-[#23303E] bg-[#111922] p-10 text-center space-y-2">
      <p className="text-sm font-medium text-[#E6EDF3]">
        {totalLanguageCount === 0
          ? `No saved ${LANGUAGE_LABELS[language]} words yet.`
          : `No ${LANGUAGE_LABELS[language]} vocabulary entries match this filter.`}
      </p>
      <p className="text-xs text-[#94A3B8]">
        Tap words in Talk or OPI Transcript, wrap up a chat with your tutor, save upgrades from Debrief, or add a new{' '}
        {LANGUAGE_LABELS[language]} entry above.
      </p>
    </div>
  ) : (
    <div className="rounded-xl border border-[#23303E] bg-[#111922] divide-y divide-[#1D2835]">
      {items.map((item) => {
        const dialect = getDialectInfo(item.language, item.dialect);
        const domainShort = item.domain ? getDomainInfo(item.domain).shortLabel : null;
        const dueToday = isVocabCardDueToday(item);
        const dueLabel = formatDueSummary(item);
        const isSelected = Boolean(selectable && selectedIds?.has(item.id));
        return (
          <div
            key={item.id}
            className={`p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 transition-colors ${
              isSelected ? 'bg-[#D99B26]/8' : 'hover:bg-[#141E29]'
            }`}
          >
            <div className="flex items-start gap-3 min-w-0 flex-1">
              {selectable && onToggleSelect && (
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={isSelected}
                  aria-label={`Select ${item.term} for Custom Study`}
                  onClick={() => onToggleSelect(item.id)}
                  className="min-h-[44px] min-w-[44px] -ml-2 -mt-2 flex items-center justify-center shrink-0"
                >
                  <span
                    className={`w-5 h-5 rounded flex items-center justify-center border transition-colors ${
                      isSelected
                        ? 'bg-[#D99B26] border-[#D99B26] text-[#0B1117]'
                        : 'border-[#35495E] bg-[#0B1117]'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5" strokeWidth={3} />}
                  </span>
                </button>
              )}

              <div className="space-y-1.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h3 className="text-base font-semibold text-[#F8FAFC]">{item.term}</h3>
                  <span className="text-sm text-[#CBD5E1]">{item.englishConcept}</span>
                </div>
                <p className="text-xs text-[#94A3B8] leading-relaxed italic">&ldquo;{item.contextSentence}&rdquo;</p>
                <p className="text-xs text-[#7D8FA3]">
                  <span className={dueToday ? 'text-[#F3C669] font-medium' : 'text-[#94A3B8]'}>{dueLabel}</span>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  {domainShort ?? item.category}
                  {item.kind ? (
                    <>
                      <span className="mx-1.5" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-[#CBD5E1]">{item.kind}</span>
                    </>
                  ) : null}
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  {item.regionTag ? item.regionTag : `${LANGUAGE_LABELS[item.language]} (${dialect.short})`}
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  {item.registerTag}
                  {item.source ? (
                    <>
                      <span className="mx-1.5" aria-hidden="true">
                        ·
                      </span>
                      <span>{SOURCE_LABELS[item.source]}</span>
                    </>
                  ) : null}
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                  <span className={MASTERY_LABELS[item.mastery].className}>{MASTERY_LABELS[item.mastery].label}</span>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => onSpeak(item.term.replace(/\s*\(.*?\)\s*/g, ''), dialect.bcp47)}
                aria-label={`Listen to ${item.term}`}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#23303E] text-[#CBD5E1] hover:text-[#F3C669] hover:border-[#35495E] transition-colors"
              >
                <Volume2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onDeleteVocab(item.id)}
                aria-label={`Delete ${item.term}`}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#23303E] text-[#94A3B8] hover:text-red-400 hover:border-red-500/40 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
