import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Check, ChevronDown, Keyboard, Loader2, MessageSquare, Mic, MicOff, Volume2} from 'lucide-react';
import type {VocabFsrsRating, VocabItem} from '../../types';
import {getDialectInfo, LANGUAGE_LABELS, scorePhraseRecallMatch} from '../../utils/ilrLogic';
import {getFsrsIntervalPreviews} from '../../utils/vocabFsrs';
import {formatCardContextMeta, shouldShowRecallMatch} from '../../utils/vocabQueue';
import {evaluateRecallSentence} from '../../services/api';
import {useSpeechRecognition} from '../../hooks/useSpeech';

interface RecallCardProps {
  card: VocabItem;
  sessionKind?: 'due' | 'custom';
  /** When false in Custom Study, ratings advance the practice set without mutating FSRS due dates. */
  updateFsrs?: boolean;
  onGradeFsrs?: (rating: VocabFsrsRating) => void;
  onGrade: (mastery: VocabItem['mastery']) => void;
  onSpeak: (text: string, lang: string) => void;
}

/** Strips parenthetical notes such as "(formal)" from a term before speaking or scoring it. */
function stripNotes(term: string): string {
  return term.replace(/\s*\(.*?\)\s*/g, '').trim();
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A') {
    return true;
  }
  return target.isContentEditable;
}

/**
 * Focused, scroll-free Anki-style flashcard with a pinned bottom thumb-zone action/rating dock.
 * - Front defaults to classic mental recall with an optional collapsed "Type or speak answer" drawer.
 * - Back shows only the essentials (English reference, gold target term + inline audio, example sentence)
 *   and tucks optional AI sentence coaching behind a collapsed "Practice in a sentence" toggle.
 * The parent keys this component per card so every new card starts cleanly reset.
 */
export const RecallCard: React.FC<RecallCardProps> = ({
  card,
  sessionKind = 'due',
  updateFsrs = true,
  onGradeFsrs,
  onGrade,
  onSpeak,
}) => {
  const [revealed, setRevealed] = useState(false);
  const [showTypeRecall, setShowTypeRecall] = useState(false);
  const [recallGuess, setRecallGuess] = useState('');
  const [submittedGuess, setSubmittedGuess] = useState('');
  const [recallMatchScore, setRecallMatchScore] = useState<number | null>(null);

  const [showSentencePractice, setShowSentencePractice] = useState(false);
  const [usageSentence, setUsageSentence] = useState('');
  const [sentenceEval, setSentenceEval] = useState<{
    isNatural: boolean;
    feedback: string;
    polishedVersion: string;
  } | null>(null);
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalError, setEvalError] = useState<string | null>(null);

  const stt = useSpeechRecognition();
  const recallInputRef = useRef<HTMLInputElement | null>(null);
  const sentenceInputRef = useRef<HTMLInputElement | null>(null);

  const spokenTerm = stripNotes(card.term);
  const bcp47 = getDialectInfo(card.language, card.dialect).bcp47;
  const fsrsPreviews = useMemo(() => getFsrsIntervalPreviews(card), [card]);
  const contextMeta = useMemo(() => formatCardContextMeta(card), [card]);
  const isPracticeOnly = sessionKind === 'custom' && !updateFsrs;

  const activeGuess = (recallGuess || (!revealed ? stt.finalTranscript : '')).trim();
  const showMatchScore = shouldShowRecallMatch(submittedGuess, recallMatchScore);

  const handleFsrsRate = (rating: VocabFsrsRating) => {
    stt.stopListening();
    if (onGradeFsrs) {
      onGradeFsrs(rating);
      return;
    }
    onGrade(rating === 'again' ? 'new' : rating === 'easy' ? 'mastered' : 'practicing');
  };

  const handleRevealCard = () => {
    const guess = (recallGuess || stt.finalTranscript).trim();
    stt.stopListening();
    if (guess) {
      setSubmittedGuess(guess);
      setRecallMatchScore(scorePhraseRecallMatch(spokenTerm, guess));
    } else {
      setSubmittedGuess('');
      setRecallMatchScore(null);
    }
    setRevealed(true);
  };

  const handleCheckRecallSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    handleRevealCard();
  };

  const handleVoiceInput = () => {
    if (stt.isListening) {
      stt.stopListening();
      if (stt.finalTranscript) {
        if (!revealed) setRecallGuess(stt.finalTranscript);
        else setUsageSentence(stt.finalTranscript);
      }
      return;
    }
    stt.resetTranscript();
    stt.startListening({
      lang: bcp47,
      continuous: false,
      onFinalSegment: (seg) => {
        if (!revealed) setRecallGuess((prev) => (prev ? `${prev} ${seg}` : seg));
        else setUsageSentence((prev) => (prev ? `${prev} ${seg}` : seg));
      },
    });
  };

  const handleEvaluateSentence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!usageSentence.trim()) return;
    stt.stopListening();
    setEvalLoading(true);
    setEvalError(null);
    try {
      const res = await evaluateRecallSentence({
        language: card.language,
        targetTerm: card.term,
        userSentence: usageSentence.trim(),
        domain: card.domain ?? 'general_policy',
      });
      setSentenceEval(res);
    } catch (err) {
      setEvalError(err instanceof Error ? err.message : 'Unable to evaluate sentence.');
    } finally {
      setEvalLoading(false);
    }
  };

  // Keyboard shortcuts for fast desktop reviews: Space/Enter flips, 1–4 rates.
  const latestHandlersRef = useRef({revealed, handleRevealCard, handleFsrsRate});
  useEffect(() => {
    latestHandlersRef.current = {revealed, handleRevealCard, handleFsrsRate};
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isInteractiveTarget(e.target)) return;
      const {revealed: isRevealed, handleRevealCard: reveal, handleFsrsRate: rate} = latestHandlersRef.current;

      if (!isRevealed) {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          reveal();
        }
        return;
      }

      if (e.key === '1') {
        e.preventDefault();
        rate('again');
      } else if (e.key === '2') {
        e.preventDefault();
        rate('hard');
      } else if (e.key === '3') {
        e.preventDefault();
        rate('good');
      } else if (e.key === '4') {
        e.preventDefault();
        rate('easy');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* Centered Card Stage */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4 sm:py-6 flex flex-col">
        <div
          data-testid="recall-card-surface"
          className="w-full max-w-xl mx-auto my-auto rounded-2xl border border-[#23303E] bg-[#111922] p-5 sm:p-8"
        >
          {!revealed ? (
            /* FRONT FACE: Clean Anki prompt + optional collapsed Type/Speak drawer */
            <div className="space-y-5">
              {contextMeta && <p className="text-xs text-[#94A3B8]">{contextMeta}</p>}

              <div className="py-4 sm:py-6">
                <h3
                  data-testid="recall-english-prompt"
                  className="font-display text-2xl sm:text-3xl font-semibold text-[#F8FAFC] leading-snug text-balance"
                >
                  {card.englishConcept}
                </h3>
              </div>

              <div className="pt-3 border-t border-[#1D2835]">
                <button
                  type="button"
                  data-testid="recall-toggle-type"
                  aria-expanded={showTypeRecall}
                  onClick={() => {
                    setShowTypeRecall((open) => {
                      const next = !open;
                      if (next) {
                        window.requestAnimationFrame(() => recallInputRef.current?.focus());
                      } else {
                        stt.stopListening();
                      }
                      return next;
                    });
                  }}
                  className="w-full min-h-[44px] flex items-center justify-between gap-2 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <Keyboard className="w-4 h-4 text-[#D99B26] shrink-0" aria-hidden="true" />
                    <span>Type or speak answer</span>
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 shrink-0 transition-transform duration-200 ${showTypeRecall ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                </button>

                {showTypeRecall && (
                  <form onSubmit={handleCheckRecallSubmit} className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleVoiceInput}
                      aria-label={stt.isListening ? 'Stop voice recall' : 'Speak target phrase from memory'}
                      className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border transition-colors shrink-0 ${
                        stt.isListening
                          ? 'border-red-500 bg-red-600 text-white'
                          : 'border-[#2E4054] bg-[#16202B] text-[#E6EDF3] hover:bg-[#1E2C3A]'
                      }`}
                    >
                      {stt.isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                    </button>

                    <label htmlFor="recall-attempt-input" className="sr-only">
                      Type or speak the {LANGUAGE_LABELS[card.language]} phrase from memory
                    </label>
                    <input
                      ref={recallInputRef}
                      id="recall-attempt-input"
                      type="text"
                      value={recallGuess}
                      onChange={(e) => setRecallGuess(e.target.value)}
                      placeholder={`Type ${LANGUAGE_LABELS[card.language]} phrase…`}
                      className="min-w-0 flex-1 min-h-[44px] rounded-xl border border-[#23303E] bg-[#0B1117] px-3.5 py-2 text-sm text-[#E6EDF3] placeholder:text-[#7D8FA3] focus:outline-none focus:border-[#D99B26]"
                    />
                  </form>
                )}
              </div>
            </div>
          ) : (
            /* BACK FACE: Compact answer, inline speaker, example sentence, optional sentence practice */
            <div className="space-y-4">
              {/* Quiet English reference + conditional recall match (only when typed/spoken) */}
              <div className="flex items-baseline justify-between gap-3 pb-3 border-b border-[#1D2835]">
                <p data-testid="recall-english-prompt" className="text-sm text-[#94A3B8] leading-snug min-w-0">
                  {card.englishConcept}
                </p>
                {showMatchScore && recallMatchScore !== null && (
                  <span
                    data-testid="recall-match-score"
                    className={`font-mono text-xs font-semibold tabular-nums shrink-0 ${
                      recallMatchScore >= 75 ? 'text-emerald-400' : 'text-amber-300'
                    }`}
                  >
                    {recallMatchScore}% match
                  </span>
                )}
              </div>

              {/* Focal Anchor: Target Expression + inline Listen button */}
              <div className="flex items-start justify-between gap-3 pt-1">
                <div className="min-w-0 space-y-1">
                  <p
                    data-testid="recall-revealed-term"
                    className="font-display text-2xl sm:text-3xl font-bold text-[#F3C669] leading-tight text-balance"
                  >
                    {card.term}
                  </p>
                  {contextMeta && <p className="text-xs text-[#7D8FA3]">{contextMeta}</p>}
                </div>

                <button
                  type="button"
                  onClick={() => onSpeak(spokenTerm, bcp47)}
                  aria-label="Listen to pronunciation"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-[#2E4054] bg-[#16202B] text-[#F3C669] hover:bg-[#1E2C3A] transition-colors shrink-0"
                >
                  <Volume2 className="w-5 h-5" aria-hidden="true" />
                </button>
              </div>

              {/* Clean Example Sentence */}
              {card.contextSentence.trim() && (
                <p className="text-sm sm:text-[15px] text-[#CBD5E1] italic leading-relaxed">
                  &ldquo;{card.contextSentence}&rdquo;
                </p>
              )}

              {/* Optional Collapsible Sentence Practice (Coach Check) */}
              <div className="pt-3 border-t border-[#1D2835]">
                <button
                  type="button"
                  data-testid="recall-toggle-sentence"
                  aria-expanded={showSentencePractice}
                  onClick={() => {
                    setShowSentencePractice((open) => {
                      const next = !open;
                      if (next) {
                        window.requestAnimationFrame(() => sentenceInputRef.current?.focus());
                      } else {
                        stt.stopListening();
                      }
                      return next;
                    });
                  }}
                  className="w-full min-h-[44px] flex items-center justify-between gap-2 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <MessageSquare className="w-4 h-4 text-[#D99B26] shrink-0" aria-hidden="true" />
                    <span>Practice in a sentence</span>
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 shrink-0 transition-transform duration-200 ${showSentencePractice ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                </button>

                {showSentencePractice && (
                  <form onSubmit={handleEvaluateSentence} className="mt-2.5 space-y-2.5">
                    <label htmlFor="recall-sentence-input" className="block text-xs text-[#94A3B8]">
                      Use &ldquo;{spokenTerm}&rdquo; in a {LANGUAGE_LABELS[card.language]} sentence:
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <button
                          type="button"
                          onClick={handleVoiceInput}
                          aria-label={stt.isListening ? 'Stop speaking sentence' : 'Speak sentence'}
                          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border shrink-0 transition-colors ${
                            stt.isListening
                              ? 'border-red-500 bg-red-600 text-white'
                              : 'border-[#2E4054] bg-[#16202B] text-[#E6EDF3] hover:bg-[#1E2C3A]'
                          }`}
                        >
                          {stt.isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                        </button>
                        <input
                          ref={sentenceInputRef}
                          id="recall-sentence-input"
                          type="text"
                          value={usageSentence}
                          onChange={(e) => setUsageSentence(e.target.value)}
                          placeholder={`Write a ${LANGUAGE_LABELS[card.language]} sentence…`}
                          className="min-w-0 flex-1 min-h-[44px] rounded-xl border border-[#23303E] bg-[#0B1117] px-3.5 py-2 text-sm text-[#E6EDF3] placeholder:text-[#7D8FA3] focus:outline-none focus:border-[#D99B26]"
                        />
                      </div>
                      <button
                        type="submit"
                        data-testid="recall-coach-check-btn"
                        disabled={!usageSentence.trim() || evalLoading}
                        className="w-full sm:w-auto px-4 py-2 min-h-[44px] rounded-xl border border-[#2E4054] bg-[#16202B] text-xs font-semibold text-[#F8FAFC] hover:bg-[#1E2C3A] disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
                      >
                        {evalLoading ? (
                          <Loader2 className="w-4 h-4 animate-spin mx-auto" aria-label="Checking sentence" />
                        ) : (
                          'Coach Check'
                        )}
                      </button>
                    </div>

                    {evalError && (
                      <p className="text-xs text-red-300" role="alert">
                        {evalError}
                      </p>
                    )}

                    {sentenceEval && (
                      <div className="rounded-xl border border-[#23303E] bg-[#0B1117] p-3.5 space-y-1.5">
                        <p
                          className={`text-xs font-semibold ${sentenceEval.isNatural ? 'text-emerald-400' : 'text-amber-300'}`}
                        >
                          {sentenceEval.isNatural ? 'Natural Register' : 'Suggested Adjustment'}
                        </p>
                        <p className="text-xs text-[#CBD5E1] leading-relaxed">{sentenceEval.feedback}</p>
                        <p className="text-xs text-[#94A3B8]">
                          Polished: <span className="text-[#F8FAFC]">{sentenceEval.polishedVersion}</span>
                        </p>
                      </div>
                    )}
                  </form>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Pinned Bottom Thumb-Zone Action / Rating Dock */}
      <div
        data-testid="recall-action-dock"
        className="shrink-0 border-t border-[#23303E] bg-[#0B1117]/95 backdrop-blur-md px-4 sm:px-6 pt-3 pb-[max(0.875rem,var(--safe-bottom))]"
      >
        <div className="max-w-xl mx-auto">
          {!revealed ? (
            <>
              <button
                type="button"
                data-testid="recall-show-answer"
                onClick={handleRevealCard}
                className="w-full min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] active:scale-[0.99] transition-all"
              >
                {activeGuess ? 'Check Recall' : 'Show Answer'}
              </button>
              <p className="hidden sm:block text-center text-[11px] text-[#7D8FA3] mt-2">
                Press Space to show answer · Esc to close
              </p>
            </>
          ) : (
            <>
              <div className="grid grid-cols-4 gap-2" role="group" aria-label="Rate recall">
                <button
                  type="button"
                  data-testid="recall-rate-again"
                  onClick={() => handleFsrsRate('again')}
                  className="flex flex-col items-center justify-center px-1.5 py-2 min-h-[56px] rounded-xl border border-red-500/35 bg-red-950/25 text-xs font-semibold text-red-300 hover:bg-red-950/45 active:scale-[0.98] transition-all"
                >
                  <span>Again</span>
                  <span className="font-mono text-[11px] text-red-300/80 tabular-nums mt-0.5">
                    {isPracticeOnly ? 'Repeat' : fsrsPreviews.again}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="recall-rate-hard"
                  onClick={() => handleFsrsRate('hard')}
                  className="flex flex-col items-center justify-center px-1.5 py-2 min-h-[56px] rounded-xl border border-amber-500/35 bg-amber-950/25 text-xs font-semibold text-amber-300 hover:bg-amber-950/45 active:scale-[0.98] transition-all"
                >
                  <span>Hard</span>
                  <span className="font-mono text-[11px] text-amber-300/80 tabular-nums mt-0.5">
                    {isPracticeOnly ? 'Done' : fsrsPreviews.hard}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="recall-rate-good"
                  onClick={() => handleFsrsRate('good')}
                  className="flex flex-col items-center justify-center px-1.5 py-2 min-h-[56px] rounded-xl border border-sky-500/35 bg-sky-950/25 text-xs font-semibold text-[#7DD3FC] hover:bg-sky-950/45 active:scale-[0.98] transition-all"
                >
                  <span>Good</span>
                  <span className="font-mono text-[11px] text-[#7DD3FC]/80 tabular-nums mt-0.5">
                    {isPracticeOnly ? 'Done' : fsrsPreviews.good}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="recall-rate-easy"
                  onClick={() => handleFsrsRate('easy')}
                  className="flex flex-col items-center justify-center px-1.5 py-2 min-h-[56px] rounded-xl bg-emerald-600/20 border border-emerald-500/40 text-xs font-semibold text-emerald-300 hover:bg-emerald-600/35 active:scale-[0.98] transition-all"
                >
                  <span className="inline-flex items-center gap-1">
                    <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Easy</span>
                  </span>
                  <span className="font-mono text-[11px] text-emerald-300/80 tabular-nums mt-0.5">
                    {isPracticeOnly ? 'Done' : fsrsPreviews.easy}
                  </span>
                </button>
              </div>
              <p className="hidden sm:block text-center text-[11px] text-[#7D8FA3] mt-2">
                Keys 1–4 to rate · Esc to close
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
