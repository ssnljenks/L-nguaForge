import React, {useState} from 'react';
import {AlertTriangle, RotateCcw} from 'lucide-react';
import type {AppendErrorEventsFn, DebriefReport, OpiRedoRecord, OpiSession} from '../../types';
import {formatSecondsClock} from '../../utils/ilrLogic';
import {splitProblemSpan} from '../../utils/opiLogic';
import {CeilingRedoPanel} from './CeilingRedoPanel';

interface CeilingMomentCardProps {
  activeSession: OpiSession;
  ceiling: NonNullable<DebriefReport['ceilingMoment']>;
  onSaveRedo?: (sessionId: string, record: OpiRedoRecord) => void;
  onAppendErrorEvents?: AppendErrorEventsFn;
}

/**
 * "Where it broke down": the ceiling moment and Redo this answer. The app does not keep call audio, so there is no
 * replay of the moment (REVIEW-2026-12-05 M-3).
 */
export const CeilingMomentCard: React.FC<CeilingMomentCardProps> = ({
  activeSession,
  ceiling,
  onSaveRedo,
  onAppendErrorEvents,
}) => {
  const [redoOpen, setRedoOpen] = useState(false);

  const splitSpan = splitProblemSpan(ceiling.candidateUtterance, ceiling.problemSpan);

  return (
    <section
      data-testid="debrief-ceiling-card"
      className="rounded-xl border border-[#23303E] bg-[#111922] p-5 sm:p-6 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0" />
          <h2 className="font-display text-lg font-semibold text-[#F8FAFC]">Where it broke down</h2>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="font-mono tabular-nums px-2 py-0.5 rounded bg-[#0B1117] border border-[#23303E] text-[#CBD5E1]">
            {formatSecondsClock(ceiling.timestampSeconds)}
          </span>
          <span className="px-2.5 py-0.5 rounded bg-red-500/10 border border-[#F87171]/35 text-[#F87171] font-medium">
            {ceiling.failedFunctionLabel}
          </span>
        </div>
      </div>

      <div className="space-y-3">
        {ceiling.examinerPrompt && (
          <div className="space-y-1">
            <span className="text-xs font-medium text-[#7D8FA3]">Examiner prompt</span>
            <p className="text-sm text-[#CBD5E1] leading-relaxed">&ldquo;{ceiling.examinerPrompt}&rdquo;</p>
          </div>
        )}

        <div className="rounded-lg border border-[#23303E] bg-[#0B1117] p-4 space-y-3">
          <div className="space-y-1">
            <span className="text-xs font-medium text-[#94A3B8]">What you said</span>
            <p className="text-sm text-[#E6EDF3] leading-relaxed">
              &ldquo;
              {splitSpan?.match ? (
                <>
                  {splitSpan.before}
                  <mark
                    data-testid="ceiling-problem-span"
                    className="rounded bg-[#F87171]/20 text-[#FCA5A5] px-1 py-0.5 underline decoration-[#F87171] decoration-wavy underline-offset-2"
                  >
                    {splitSpan.match}
                  </mark>
                  {splitSpan.after}
                </>
              ) : (
                ceiling.candidateUtterance
              )}
              &rdquo;
            </p>
          </div>

          {ceiling.fix && (
            <div className="pt-3 border-t border-[#1D2835] space-y-1">
              <span className="text-xs font-medium text-emerald-400">Natural fix</span>
              <p className="text-sm font-medium text-[#F8FAFC] leading-relaxed">&ldquo;{ceiling.fix}&rdquo;</p>
            </div>
          )}

          {ceiling.explanation && <p className="text-xs text-[#94A3B8] leading-relaxed">{ceiling.explanation}</p>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5 pt-1">
        <button
          type="button"
          data-testid="debrief-redo-answer-btn"
          onClick={() => setRedoOpen((o) => !o)}
          className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl border border-[#7DD3FC]/40 bg-[#7DD3FC]/10 text-[#7DD3FC] text-xs sm:text-sm font-semibold hover:bg-[#7DD3FC]/20 transition-colors"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>{activeSession.redoRecord ? 'View / Redo this answer' : 'Redo this answer'}</span>
        </button>
      </div>

      {redoOpen && (
        <CeilingRedoPanel
          session={activeSession}
          ceiling={ceiling}
          existingRedo={activeSession.redoRecord}
          onSaveRedo={(sid, rec) => onSaveRedo?.(sid, rec)}
          onAppendErrorEvents={onAppendErrorEvents}
          onClose={() => setRedoOpen(false)}
        />
      )}
    </section>
  );
};
