import React, {useEffect, useRef, useState} from 'react';
import {RotateCcw, X} from 'lucide-react';
import {VOCAB_UNDO_MS} from '../../utils/vocabUndo';

interface VocabUndoToastProps {
  term: string;
  onUndo: () => void;
  onExpire: () => void;
}

/**
 * "Deleted ‹word› · Undo" after a Vocab word is deleted (REVIEW-2026-12-05 H-1). It closes by itself after
 * VOCAB_UNDO_MS, but the countdown pauses while the pointer or keyboard focus is on it, so nobody loses the chance to
 * undo while reaching for the button. Mount it with `key` set to the deleted word's id so each new delete starts a
 * fresh countdown.
 */
export const VocabUndoToast: React.FC<VocabUndoToastProps> = ({term, onUndo, onExpire}) => {
  const [paused, setPaused] = useState(false);
  const remainingRef = useRef(VOCAB_UNDO_MS);
  const onExpireRef = useRef(onExpire);

  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    if (paused) return;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => onExpireRef.current(), remainingRef.current);
    return () => {
      window.clearTimeout(timer);
      remainingRef.current = Math.max(1_000, remainingRef.current - (Date.now() - startedAt));
    };
  }, [paused]);

  return (
    <div
      data-testid="vocab-undo-toast"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setPaused(false);
      }}
      className="fixed z-40 left-0 right-0 bottom-above-vocab-cta px-safe-4 md:left-auto md:right-6 md:bottom-6 md:px-0 md:w-[26rem]"
    >
      <div className="flex items-center gap-2 rounded-xl border border-[#35495E] bg-[#111922] pl-4 pr-1.5 py-1.5 shadow-lg text-sm text-[#E6EDF3]">
        <span role="status" className="min-w-0 flex-1 truncate">
          Deleted <span className="font-semibold">&ldquo;{term}&rdquo;</span>
        </span>
        <button
          type="button"
          data-testid="vocab-undo-btn"
          onClick={onUndo}
          className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg text-sm font-semibold text-[#F3C669] hover:bg-[#192533] shrink-0"
        >
          <RotateCcw className="w-4 h-4" aria-hidden="true" />
          Undo
        </button>
        <button
          type="button"
          onClick={() => onExpireRef.current()}
          aria-label="Close"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#192533] shrink-0"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};
