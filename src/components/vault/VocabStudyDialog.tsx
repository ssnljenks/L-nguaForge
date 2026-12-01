import React, {useEffect} from 'react';
import {X} from 'lucide-react';
import type {TargetLanguage, VocabFsrsRating, VocabItem} from '../../types';
import {LANGUAGE_LABELS} from '../../utils/ilrLogic';
import type {VocabCategoryFilter} from '../../utils/vocabFilters';
import {computeStudyProgressPct, type NextScheduledDue} from '../../utils/vocabQueue';
import {RecallCard} from './RecallCard';
import {VocabCaughtUpCard} from './VocabCaughtUpCard';

interface VocabStudyDialogProps {
  open: boolean;
  language: TargetLanguage;
  totalLanguageCount: number;
  sessionKind: 'due' | 'custom';
  customLabel?: string;
  updateFsrs?: boolean;
  card: VocabItem | null;
  cardSeq: number;
  remainingCount: number;
  completedInSession: number;
  nextDue: NextScheduledDue | null;
  categoryFilter: VocabCategoryFilter;
  otherCategoriesDueCount: number;
  onClose: () => void;
  onGradeFsrs: (rating: VocabFsrsRating) => void;
  onGradeLegacy: (mastery: VocabItem['mastery']) => void;
  onSpeak: (text: string, lang: string) => void;
  onStartCustomStudy: () => void;
  onOpenRepository: () => void;
  onShowAllCategories: () => void;
  onRepeatCustom?: () => void;
}

/**
 * Full-screen focus dialog for Vocabulary Active Recall and Custom Study.
 * Isolates flashcard testing from the underlying Vocab lists, filters, and app navigation,
 * with a slim top progress bar, centered card stage, and pinned bottom thumb-zone controls.
 */
export const VocabStudyDialog: React.FC<VocabStudyDialogProps> = ({
  open,
  language,
  totalLanguageCount,
  sessionKind,
  customLabel,
  updateFsrs = true,
  card,
  cardSeq,
  remainingCount,
  completedInSession,
  nextDue,
  categoryFilter,
  otherCategoriesDueCount,
  onClose,
  onGradeFsrs,
  onGradeLegacy,
  onSpeak,
  onStartCustomStudy,
  onOpenRepository,
  onShowAllCategories,
  onRepeatCustom,
}) => {
  // Lock background scroll and allow Escape to exit while open.
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const progressPct = computeStudyProgressPct(completedInSession, remainingCount);
  const isCustom = sessionKind === 'custom';
  const title = isCustom ? (customLabel ? `Custom · ${customLabel}` : 'Custom Study') : 'Flashcard Review';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="vocab-study-dialog-title"
      data-testid="vocab-study-dialog"
      className="fixed inset-0 h-dvh z-50 flex flex-col bg-[#0B1117] text-[#F8FAFC]"
    >
      {/* Compact Safe-Area Header + Slim Progress Bar */}
      <header className="shrink-0 bg-[#0B1117] pt-[max(0.5rem,var(--safe-top))] border-b border-[#23303E]">
        <div className="max-w-2xl mx-auto px-3 sm:px-6 h-12 flex items-center justify-between gap-2">
          <button
            type="button"
            data-testid="vocab-study-close"
            onClick={onClose}
            aria-label="Close flashcard study"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#94A3B8] hover:text-white hover:bg-[#111922] transition-colors shrink-0"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>

          <div className="min-w-0 flex-1 text-center">
            <h2
              id="vocab-study-dialog-title"
              className="font-display text-sm font-semibold text-[#F8FAFC] truncate"
            >
              {title}
            </h2>
            <p
              data-testid="recall-queue-meta"
              className="text-[11px] text-[#94A3B8] truncate tabular-nums"
            >
              {isCustom ? (
                <>
                  Custom Study · {remainingCount} {remainingCount === 1 ? 'card left' : 'cards left'} ·{' '}
                  {updateFsrs ? 'Updating FSRS' : 'Practice only (schedule unchanged)'}
                </>
              ) : remainingCount > 0 ? (
                <>
                  {remainingCount} {remainingCount === 1 ? 'due card left' : 'due cards left'}
                </>
              ) : (
                'All caught up'
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-2.5 flex items-center justify-center rounded-xl text-xs font-medium text-[#94A3B8] hover:text-white transition-colors shrink-0 whitespace-nowrap"
          >
            Done
          </button>
        </div>

        {/* 3px Session Progress Bar */}
        <div className="h-[3px] w-full bg-[#16202B] overflow-hidden" aria-hidden="true">
          <div
            className="h-full bg-[#D99B26] transition-[width] duration-200 ease-out"
            style={{width: `${progressPct}%`}}
          />
        </div>
      </header>

      {/* Main Study Stage */}
      {totalLanguageCount === 0 ? (
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-8 flex flex-col">
          <div className="w-full max-w-md mx-auto my-auto rounded-2xl border border-[#23303E] bg-[#111922] p-6 text-center space-y-4">
            <p className="text-sm text-[#CBD5E1] leading-relaxed">
              Save at least one {LANGUAGE_LABELS[language]} vocabulary item to start flashcard review.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="w-full min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors"
            >
              Back to Vocab
            </button>
          </div>
        </div>
      ) : card ? (
        <RecallCard
          key={`${sessionKind}-${cardSeq}`}
          card={card}
          sessionKind={sessionKind}
          updateFsrs={updateFsrs}
          onGradeFsrs={onGradeFsrs}
          onGrade={onGradeLegacy}
          onSpeak={onSpeak}
        />
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-6 flex flex-col">
          <div className="w-full max-w-xl mx-auto my-auto">
            <VocabCaughtUpCard
              variant={isCustom ? 'custom' : 'due'}
              language={language}
              totalSavedCount={totalLanguageCount}
              completedInSession={completedInSession}
              nextDue={nextDue}
              categoryFilter={categoryFilter}
              otherCategoriesDueCount={otherCategoriesDueCount}
              customScheduleUpdated={isCustom ? updateFsrs : undefined}
              onStartCustomStudy={onStartCustomStudy}
              onOpenRepository={onOpenRepository}
              onShowAllCategories={onShowAllCategories}
              onRepeatCustom={onRepeatCustom}
              onReturnToDue={onClose}
            />
          </div>
        </div>
      )}
    </div>
  );
};
