import React, {useState} from 'react';
import {AlertTriangle, Flag} from 'lucide-react';
import type {DlptSessionState} from '../../utils/dlptSession';
import {unansweredSummary} from '../../utils/dlptSession';

interface DlptReviewScreenProps {
  session: DlptSessionState;
  onJump: (index: number) => void;
  onSubmit: () => void;
}

/**
 * Lower-Range end-of-test review: every passage with its answered and blank questions and its mark, a jump to any
 * passage (audio never plays again), and Submit, with a warning about blanks since there is no guessing penalty.
 */
export const DlptReviewScreen: React.FC<DlptReviewScreenProps> = ({session, onJump, onSubmit}) => {
  const [confirming, setConfirming] = useState(false);
  const blanks = unansweredSummary(session);
  const listening = session.skill === 'listening';

  return (
    <section aria-labelledby="dlpt-review-title" data-testid="dlpt-review" className="space-y-4">
      <div className="space-y-1">
        <h2 id="dlpt-review-title" className="text-lg font-semibold text-[#F8FAFC]">
          Review your answers
        </h2>
        <p className="text-sm text-[#94A3B8]">
          Jump to any passage to answer blanks or change an answer.
          {listening ? ' The audio does not play again.' : ''}
        </p>
      </div>

      {blanks.total > 0 && (
        <p
          data-testid="dlpt-blank-warning"
          className="flex items-start gap-2 rounded-xl border border-[#D99B26]/45 bg-[#D99B26]/10 p-3 text-sm text-[#F3C669]"
        >
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            {blanks.total} {blanks.total === 1 ? 'question is' : 'questions are'} blank. There is no penalty for
            guessing, so answer every question before you submit.
          </span>
        </p>
      )}

      <ul className="space-y-2">
        {session.lineup.map((entry, i) => {
          const qs = entry.payload?.questions ?? [];
          const answered = qs.filter((q) => typeof session.answers[q.id] === 'number').length;
          const flagged = Boolean(session.flagged[entry.item.id]);
          const blank = qs.length - answered;
          return (
            <li key={entry.item.id}>
              <button
                type="button"
                onClick={() => onJump(i)}
                aria-label={`Passage ${i + 1}: ${answered} of ${qs.length} answered${blank ? `, ${blank} blank` : ''}${flagged ? ', marked' : ''}`}
                className="w-full flex items-center justify-between gap-3 px-4 min-h-[52px] rounded-xl border border-[#23303E] bg-[#111922] hover:border-[#35495E] text-left"
              >
                <span className="text-sm font-semibold text-[#F8FAFC]">Passage {i + 1}</span>
                <span className="flex items-center gap-2 text-xs">
                  {flagged && (
                    <span className="inline-flex items-center gap-1 text-[#D99B26]">
                      <Flag className="w-3.5 h-3.5" aria-hidden="true" />
                      Marked
                    </span>
                  )}
                  {blank > 0 ? (
                    <span className="px-2 py-0.5 rounded bg-[#F87171]/20 text-[#FECACA] font-semibold">
                      {blank} blank
                    </span>
                  ) : (
                    <span className="text-[#94A3B8]">
                      {answered}/{qs.length} answered
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {confirming ? (
        <div role="alertdialog" aria-labelledby="dlpt-submit-confirm" className="space-y-2">
          <p id="dlpt-submit-confirm" className="text-sm text-[#F8FAFC]">
            Submit with {blanks.total} blank {blanks.total === 1 ? 'question' : 'questions'}?
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="px-4 min-h-[48px] rounded-xl border border-[#23303E] text-sm text-[#CBD5E1]"
            >
              Keep reviewing
            </button>
            <button
              type="button"
              data-testid="dlpt-submit-anyway"
              onClick={onSubmit}
              className="px-4 min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold"
            >
              Submit anyway
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          data-testid="dlpt-submit"
          onClick={() => (blanks.total > 0 ? setConfirming(true) : onSubmit())}
          className="w-full min-h-[56px] rounded-xl bg-[#D99B26] text-[#0B1117] text-base font-semibold hover:bg-[#E5AE42]"
        >
          Submit
        </button>
      )}
    </section>
  );
};
