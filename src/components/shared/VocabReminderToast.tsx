import React from 'react';
import {Bell, Clock, X} from 'lucide-react';
import {LANGUAGE_LABELS} from '../../utils/ilrLogic';
import type {VocabOverdueSummary} from '../../utils/vocabReminders';

interface VocabReminderToastProps {
  summary: VocabOverdueSummary;
  onReviewNow: () => void;
  onSnooze: () => void;
  onDismiss: () => void;
  onEnableBrowserNotifications?: () => void;
  canPromptBrowserNotifications?: boolean;
}

export const VocabReminderToast: React.FC<VocabReminderToastProps> = ({
  summary,
  onReviewNow,
  onSnooze,
  onDismiss,
  onEnableBrowserNotifications,
  canPromptBrowserNotifications = false,
}) => {
  const languageLabel = LANGUAGE_LABELS[summary.language];
  const cardNoun = summary.overdueCount === 1 ? 'card' : 'cards';

  return (
    <aside
      role="status"
      aria-live="polite"
      aria-label="Overdue FSRS vocabulary reminder"
      data-testid="vocab-overdue-toast"
      className="mb-4 md:mb-0 md:fixed md:bottom-5 md:right-5 md:z-40 md:w-[400px] rounded-xl border border-[#D99B26]/40 bg-[#111922]/98 backdrop-blur-md p-4 shadow-2xl transition-all duration-200"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <Clock className="w-4 h-4 text-[#F3C669] shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#94A3B8]">
              <span className="font-semibold text-[#F8FAFC]">FSRS Review Due</span>
              <span aria-hidden="true" className="text-[#35495E]">
                ·
              </span>
              <span className="font-mono tabular-nums text-[#F3C669]">{summary.oldestOverdueLabel}</span>
            </div>

            <p className="text-sm text-[#CBD5E1] leading-snug">
              <span className="font-mono font-semibold tabular-nums text-[#F8FAFC]">{summary.overdueCount}</span>{' '}
              {languageLabel} {cardNoun} overdue for active recall
              {summary.mostOverdueItem ? (
                <>
                  {' '}
                  · Next:{' '}
                  <span className="font-medium text-[#F8FAFC] italic">
                    &ldquo;{summary.mostOverdueItem.term}&rdquo;
                  </span>
                </>
              ) : (
                '.'
              )}
            </p>
          </div>
        </div>

        <button
          type="button"
          data-testid="vocab-toast-dismiss"
          onClick={onDismiss}
          aria-label="Dismiss vocabulary reminder"
          className="min-h-[44px] min-w-[44px] -mt-1 -mr-1 flex items-center justify-center rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#192533] shrink-0 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="vocab-toast-review-now"
          onClick={onReviewNow}
          className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-lg border border-[#D99B26]/55 bg-[#D99B26]/15 text-xs font-semibold text-[#F3C669] hover:bg-[#D99B26]/25 transition-colors whitespace-nowrap shrink-0"
        >
          Review now
        </button>

        <button
          type="button"
          data-testid="vocab-toast-snooze"
          onClick={onSnooze}
          className="inline-flex items-center justify-center min-h-[44px] px-3.5 py-2 rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors whitespace-nowrap shrink-0"
        >
          Snooze 4h
        </button>

        {canPromptBrowserNotifications && onEnableBrowserNotifications && (
          <button
            type="button"
            data-testid="vocab-toast-enable-browser-alerts"
            onClick={onEnableBrowserNotifications}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3 py-2 rounded-lg text-xs font-medium text-[#7DD3FC] hover:text-white hover:bg-[#192533] transition-colors whitespace-nowrap shrink-0 ml-auto"
          >
            <Bell className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Browser alerts</span>
          </button>
        )}
      </div>
    </aside>
  );
};
