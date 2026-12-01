import React from 'react';
import {RotateCcw} from 'lucide-react';
import type {DlptSessionState} from '../../utils/dlptSession';
import {DlptPassagePanel} from './DlptPassagePanel';
import {DlptQuestionCard} from './DlptQuestionCard';
import {usePassageAudio} from './usePassageAudio';

interface DlptResultsProps {
  session: DlptSessionState;
  onAgain: () => void;
  onDone: () => void;
}

/** Score and a passage-by-passage review with the text, answers and explanations. */
export const DlptResults: React.FC<DlptResultsProps> = ({session, onAgain, onDone}) => {
  const audio = usePassageAudio();
  const loaded = session.lineup.filter((e) => e.payload);
  const questions = loaded.flatMap((e) => e.payload?.questions ?? []);
  const correct = questions.filter((q) => session.answers[q.id] === q.correctIndex).length;
  const pct = questions.length ? Math.round((correct / questions.length) * 100) : 0;

  return (
    <section aria-labelledby="dlpt-results-title" data-testid="dlpt-results" className="space-y-5">
      <div className="rounded-xl border border-[#D99B26]/45 bg-[#D99B26]/10 p-5 space-y-1">
        <h2 id="dlpt-results-title" className="text-xl font-bold text-[#F8FAFC]">
          {correct} of {questions.length} correct ({pct}%)
        </h2>
        <p className="text-xs text-[#94A3B8]">Practice estimate, not an official rating.</p>
      </div>
      {loaded.map((entry, i) => {
        const p = entry.payload!;
        return (
          <div key={entry.item.id} className="space-y-3">
            <h3 className="text-sm font-semibold text-[#F8FAFC]">
              Passage {i + 1}: <span lang={p.passage.language}>{p.passage.title}</span>
            </h3>
            <DlptPassagePanel
              passage={p.passage}
              listening={false}
              showText
              audio={audio}
              audioPlays={null}
              tone={false}
              naturalVoice={false}
              onAudioDone={() => undefined}
              onAudioBroken={() => undefined}
              allowFlag={false}
              flagged={false}
              onFlag={() => undefined}
            />
            {p.questions.map((q, qi) => (
              <DlptQuestionCard
                key={q.id}
                question={q}
                number={qi + 1}
                total={p.questions.length}
                choice={session.answers[q.id]}
                showFeedback
                revealAll
                disabled
                language={p.passage.language}
                onChoose={() => undefined}
              />
            ))}
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onAgain}
          className="inline-flex items-center gap-1.5 px-4 min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold"
        >
          <RotateCcw className="w-4 h-4" aria-hidden="true" />
          New set
        </button>
        <button
          type="button"
          onClick={onDone}
          className="px-4 min-h-[48px] rounded-xl border border-[#23303E] text-sm text-[#CBD5E1]"
        >
          Done
        </button>
      </div>
    </section>
  );
};
