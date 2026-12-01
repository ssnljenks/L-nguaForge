import React from 'react';
import {CheckCircle2, Library, RotateCcw, SlidersHorizontal} from 'lucide-react';
import type {TargetLanguage} from '../../types';
import {LANGUAGE_LABELS} from '../../utils/ilrLogic';
import type {VocabCategoryFilter} from '../../utils/vocabFilters';
import type {NextScheduledDue} from '../../utils/vocabQueue';

interface VocabCaughtUpCardProps {
  variant: 'due' | 'custom';
  language: TargetLanguage;
  totalSavedCount: number;
  completedInSession: number;
  nextDue: NextScheduledDue | null;
  categoryFilter?: VocabCategoryFilter;
  otherCategoriesDueCount?: number;
  customScheduleUpdated?: boolean;
  onStartCustomStudy: () => void;
  onOpenRepository: () => void;
  onShowAllCategories?: () => void;
  onRepeatCustom?: () => void;
  onReturnToDue?: () => void;
}

/**
 * Calm completion screen shown when no due cards remain (Anki-style "All Caught Up")
 * or when a finite Custom Study deck finishes.
 */
export const VocabCaughtUpCard: React.FC<VocabCaughtUpCardProps> = ({
  variant,
  language,
  totalSavedCount,
  completedInSession,
  nextDue,
  categoryFilter = 'all',
  otherCategoriesDueCount = 0,
  customScheduleUpdated = false,
  onStartCustomStudy,
  onOpenRepository,
  onShowAllCategories,
  onRepeatCustom,
  onReturnToDue,
}) => {
  const isCategoryFiltered = variant === 'due' && categoryFilter !== 'all' && otherCategoriesDueCount > 0;

  return (
    <section
      aria-label={variant === 'custom' ? 'Custom study complete' : 'All caught up'}
      data-testid={variant === 'custom' ? 'vocab-custom-complete' : 'vocab-caught-up'}
      className="max-w-2xl mx-auto rounded-xl border border-[#23303E] bg-[#111922] p-6 sm:p-8 text-center space-y-5"
    >
      <div className="inline-flex items-center justify-center w-11 h-11 rounded-full bg-emerald-500/12 border border-emerald-500/30 text-emerald-400 mx-auto">
        <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
      </div>

      <div className="space-y-2">
        <h2 className="font-display text-xl sm:text-2xl font-semibold text-[#F8FAFC] text-balance">
          {variant === 'custom'
            ? 'Custom study complete'
            : isCategoryFiltered
              ? `All caught up in ${categoryFilter}`
              : 'All caught up for today'}
        </h2>

        {variant === 'custom' ? (
          <p className="text-sm text-[#CBD5E1] leading-relaxed">
            Finished{' '}
            <span className="font-mono tabular-nums text-[#F8FAFC]">{completedInSession}</span>{' '}
            {completedInSession === 1 ? 'card' : 'cards'} in your custom set.{' '}
            {customScheduleUpdated
              ? 'Your FSRS review dates were updated.'
              : 'Your scheduled FSRS due dates were left unchanged.'}
          </p>
        ) : isCategoryFiltered ? (
          <p className="text-sm text-[#CBD5E1] leading-relaxed">
            No due cards remain in this category. You still have{' '}
            <span className="font-mono tabular-nums text-[#F3C669]">{otherCategoriesDueCount}</span>{' '}
            {otherCategoriesDueCount === 1 ? 'card' : 'cards'} due across other categories.
          </p>
        ) : (
          <div className="space-y-1 text-sm text-[#CBD5E1] leading-relaxed">
            <p>
              {completedInSession > 0 ? (
                <>
                  You reviewed{' '}
                  <span className="font-mono tabular-nums text-[#F8FAFC]">{completedInSession}</span>{' '}
                  {completedInSession === 1 ? 'card' : 'cards'} this session. Every scheduled{' '}
                  {LANGUAGE_LABELS[language]} word is safely tucked away until it is due again.
                </>
              ) : (
                <>
                  No {LANGUAGE_LABELS[language]} words are due right now. Cards stay hidden here until their FSRS
                  review date arrives.
                </>
              )}
            </p>
            <p className="text-xs text-[#94A3B8]">
              {nextDue ? (
                <>
                  Next scheduled review: <strong className="text-[#F3C669]">due {nextDue.label}</strong>
                  <span className="mx-1.5" aria-hidden="true">
                    ·
                  </span>
                </>
              ) : null}
              <span className="font-mono tabular-nums">{totalSavedCount}</span> saved in All Vocabulary
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5 pt-1">
        {variant === 'custom' ? (
          <>
            {onRepeatCustom && (
              <button
                type="button"
                onClick={onRepeatCustom}
                className="inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
                <span>Study set again</span>
              </button>
            )}
            <button
              type="button"
              onClick={onStartCustomStudy}
              className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl border border-[#23303E] bg-[#16202B] text-sm font-medium text-[#E6EDF3] hover:border-[#35495E] transition-colors whitespace-nowrap"
            >
              <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
              <span>New Custom Study</span>
            </button>
            {onReturnToDue && (
              <button
                type="button"
                onClick={onReturnToDue}
                className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl border border-[#23303E] bg-[#0B1117] text-sm font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors whitespace-nowrap"
              >
                <span>Back to Due Now</span>
              </button>
            )}
          </>
        ) : (
          <>
            {isCategoryFiltered && onShowAllCategories ? (
              <button
                type="button"
                onClick={onShowAllCategories}
                className="inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap"
              >
                <span>Show all {otherCategoriesDueCount} due cards</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="vocab-open-custom-study"
                onClick={onStartCustomStudy}
                className="inline-flex items-center justify-center gap-2 min-h-[52px] px-5 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap"
              >
                <SlidersHorizontal className="w-4 h-4" aria-hidden="true" />
                <span>Custom Study</span>
              </button>
            )}
            <button
              type="button"
              data-testid="vocab-open-all-repo"
              onClick={onOpenRepository}
              className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl border border-[#23303E] bg-[#16202B] text-sm font-medium text-[#E6EDF3] hover:border-[#35495E] transition-colors whitespace-nowrap"
            >
              <Library className="w-4 h-4" aria-hidden="true" />
              <span>All Vocabulary ({totalSavedCount})</span>
            </button>
          </>
        )}
      </div>
    </section>
  );
};
