import React from 'react';
import {CheckCircle2, Quote, XCircle} from 'lucide-react';
import type {BriefDrillQuestion} from '../../types';
import {CHOICE_LETTERS, TRAP_TYPE_META} from '../../utils/dlptRules';
import {questionTypeLabel} from '../../utils/dlptScoring';

interface DlptQuestionCardProps {
  question: BriefDrillQuestion;
  number: number;
  total: number;
  choice: number | undefined;
  /** Practice: show right/wrong, the explanation and the evidence as soon as a choice is made. */
  showFeedback: boolean;
  disabled: boolean;
  /** Passage language, for the evidence quote. */
  language: string;
  /** Results: show the key and explanation even for a blank answer. */
  revealAll?: boolean;
  onChoose: (choice: number) => void;
}

/** One DLPT-style item: an English question or incomplete statement and four English choices. */
export const DlptQuestionCard: React.FC<DlptQuestionCardProps> = ({
  question: q,
  number,
  total,
  choice,
  showFeedback,
  disabled,
  language,
  revealAll,
  onChoose,
}) => {
  const answered = typeof choice === 'number';
  const reveal = showFeedback && (answered || Boolean(revealAll));
  const correct = choice === q.correctIndex;
  const picked = answered ? q.choices?.[choice as number] : undefined;
  const key = q.choices?.[q.correctIndex];
  const stem = q.questionEnglish || q.question;

  return (
    <fieldset
      data-testid="dlpt-question"
      className="p-4 sm:p-5 rounded-xl border border-[#23303E] bg-[#0B1117] space-y-3"
    >
      <legend className="sr-only">
        Question {number} of {total}: {stem}
      </legend>
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <p className="font-mono text-xs font-semibold text-[#7DD3FC] tabular-nums">
            Question {number} of {total}
            {reveal && q.questionType && (
              <span className="font-sans font-normal text-[#94A3B8]"> · {questionTypeLabel(q.questionType)}</span>
            )}
          </p>
          <p className="text-sm sm:text-base font-semibold text-[#F8FAFC] leading-snug">{stem}</p>
        </div>
        {reveal && (
          <span
            data-testid="dlpt-feedback-verdict"
            className={`shrink-0 inline-flex items-center gap-1 text-xs font-semibold ${correct ? 'text-[#7DD3FC]' : 'text-[#F87171]'}`}
          >
            {correct ? (
              <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
            ) : (
              <XCircle className="w-5 h-5" aria-hidden="true" />
            )}
            {correct ? 'Correct' : answered ? 'Not quite' : 'Blank'}
          </span>
        )}
      </div>

      <div className="space-y-2">
        {q.options.slice(0, 4).map((text, i) => {
          const letter = CHOICE_LETTERS[i];
          const selected = choice === i;
          let tone = selected
            ? 'border-[#D99B26] bg-[#D99B26]/12 text-[#F8FAFC]'
            : 'border-[#23303E] bg-[#111922] text-[#CBD5E1] hover:border-[#35495E]';
          if (reveal) {
            if (i === q.correctIndex) tone = 'border-[#7DD3FC] bg-[#7DD3FC]/12 text-[#F8FAFC]';
            else if (selected) tone = 'border-[#F87171] bg-[#F87171]/12 text-[#FECACA]';
            else tone = 'border-[#23303E] bg-[#111922]/60 text-[#94A3B8]';
          }
          const inputId = `${q.id}-${letter}`;
          return (
            <label
              key={letter}
              htmlFor={inputId}
              className={`flex items-start gap-3 px-3.5 py-3 min-h-[48px] rounded-xl border transition-colors focus-within:ring-2 focus-within:ring-[#7DD3FC] ${
                disabled ? 'cursor-default' : 'cursor-pointer'
              } ${tone}`}
            >
              <input
                id={inputId}
                type="radio"
                name={`dlpt-${q.id}`}
                checked={selected}
                disabled={disabled}
                onChange={() => onChoose(i)}
                className="mt-1 h-4 w-4 shrink-0 accent-[#D99B26]"
              />
              <span className="font-mono text-xs font-bold mt-0.5 shrink-0 text-[#94A3B8]" aria-hidden="true">
                ({letter})
              </span>
              <span className="text-sm leading-relaxed flex-1">{text}</span>
            </label>
          );
        })}
      </div>

      {reveal && (
        <div
          data-testid="dlpt-explanation"
          role="status"
          className="rounded-xl border border-[#23303E] bg-[#111922] p-3.5 space-y-2 text-sm leading-relaxed"
        >
          <p className="text-[#E2E8F0]">
            <span className="font-semibold text-[#7DD3FC]">({CHOICE_LETTERS[q.correctIndex]}) is correct. </span>
            {key?.justification || q.explanation}
          </p>
          {!correct && picked && (
            <p className="text-[#FECACA]">
              <span className="font-semibold">Your pick ({CHOICE_LETTERS[choice as number]}): </span>
              {picked.trapType && <span className="font-semibold">{TRAP_TYPE_META[picked.trapType]?.label}. </span>}
              {picked.justification}
            </p>
          )}
          {q.sourceQuote && (
            <p className="flex items-start gap-2 text-[#CBD5E1]">
              <Quote className="w-4 h-4 mt-0.5 shrink-0 text-[#D99B26]" aria-hidden="true" />
              <span>
                <span className="sr-only">Evidence from the passage: </span>
                <q lang={language} className="italic">
                  {q.sourceQuote}
                </q>
              </span>
            </p>
          )}
        </div>
      )}
    </fieldset>
  );
};
