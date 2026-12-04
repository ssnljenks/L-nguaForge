import React, {useEffect, useMemo, useState} from 'react';
import {BookmarkPlus, Check, MessageSquare, Play, RotateCcw, Settings2, Square} from 'lucide-react';
import type {BriefItem, DlptDrillResult, DlptPassage, MissionConfig, VocabItem} from '../../types';
import {type SaveVocabFn, useWordLookup} from '../../hooks/useWordLookup';
import {playBoundedAudioClip, primeNaturalAudioElement, stopNaturalAudio} from '../../services/ttsService';
import type {DlptSessionState} from '../../utils/dlptSession';
import {accuracyByType, missedVocabulary} from '../../utils/dlptScoring';
import {DLPT_MODE_INFO, SKILL_LABELS} from '../../utils/dlptSetup';
import {TappableText} from '../shared/TappableText';
import {WordLookupPopover} from '../shared/WordLookupPopover';
import {DlptSourceLine} from './DlptPassagePanel';
import {DlptProgress} from './DlptProgress';
import {DlptQuestionCard} from './DlptQuestionCard';

interface DlptResultsProps {
  config: MissionConfig;
  session: DlptSessionState;
  result: DlptDrillResult;
  /** Every stored result (for the estimate and history). */
  allResults: readonly DlptDrillResult[];
  vocabItems: VocabItem[];
  onSaveVocab: SaveVocabFn;
  onAgain: () => void;
  onChangeSetup: () => void;
  onBriefItBack: (item: BriefItem) => void;
}

/** Score, accuracy by question type, the ILR practice estimate per skill, missed words, and a full review. */
export const DlptResults: React.FC<DlptResultsProps> = ({
  config,
  session,
  result,
  allResults,
  vocabItems,
  onSaveVocab,
  onAgain,
  onChangeSetup,
  onBriefItBack,
}) => {
  const results = useMemo(
    () => (allResults.some((r) => r.id === result.id) ? allResults : [result, ...allResults]),
    [allResults, result]
  );
  const pct = result.totalQuestions ? Math.round((result.correctCount / result.totalQuestions) * 100) : 0;
  const byType = accuracyByType(result.outcomes);
  const missed = useMemo(() => missedVocabulary(session), [session]);
  const savedTerms = new Set(
    vocabItems.filter((v) => v.language === session.language).map((v) => v.term.trim().toLowerCase())
  );
  const unsaved = missed.filter((w) => !savedTerms.has(w.term.toLowerCase()));
  const [justSaved, setJustSaved] = useState(false);
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const errorsLogged = result.outcomes.filter((o) => o.answered && !o.correct && o.trapType).length;
  const wordLookup = useWordLookup({config, vocabItems, onSaveVocab, vocabSource: 'brief', omitDomain: true});
  const loaded = session.lineup.filter((e) => e.payload);

  useEffect(() => () => stopNaturalAudio(), []);

  const toggleReplay = (passage: DlptPassage) => {
    const clip = passage.audioClip;
    if (!clip) return;
    if (replayingId === passage.id) {
      stopNaturalAudio();
      setReplayingId(null);
      return;
    }
    primeNaturalAudioElement();
    setReplayingId(passage.id);
    playBoundedAudioClip(
      clip.url,
      {startSec: clip.startSec, endSec: clip.endSec},
      {
        onEnd: () => setReplayingId((cur) => (cur === passage.id ? null : cur)),
        onBlocked: () => setReplayingId((cur) => (cur === passage.id ? null : cur)),
        onError: () => setReplayingId((cur) => (cur === passage.id ? null : cur)),
      }
    );
  };

  const saveWords = () => {
    for (const w of unsaved) {
      onSaveVocab({
        term: w.term,
        englishConcept: w.english,
        contextSentence: w.context,
        registerTag: 'Standard Press',
        category: 'High-Register Connectors',
        source: 'brief',
        language: session.language,
        dialect: config.dialect,
      });
    }
    setJustSaved(true);
  };

  return (
    <section aria-labelledby="dlpt-results-title" data-testid="dlpt-results" className="space-y-6">
      <div className="rounded-xl border border-[#D99B26]/45 bg-[#D99B26]/10 p-5 space-y-2">
        <p className="font-mono text-xs uppercase tracking-wider text-[#D99B26]">
          {SKILL_LABELS[session.skill]} · Level {session.level} · {DLPT_MODE_INFO[session.mode].label}
        </p>
        <h2 id="dlpt-results-title" data-testid="dlpt-score" className="text-2xl font-bold text-[#F8FAFC]">
          {result.totalQuestions === 0
            ? 'No passages could be prepared'
            : `${result.correctCount} of ${result.totalQuestions} correct (${pct}%)`}
        </h2>
        {session.endedEarly === 'time_up' && (
          <p className="text-sm text-[#F3C669]">Time ran out, so the set ended there, as on the real test.</p>
        )}
        {session.endedEarly === 'pool_exhausted' && loaded.length > 0 && (
          <p data-testid="dlpt-shortened-note" className="text-sm text-[#F3C669]">
            Only {loaded.length} {loaded.length === 1 ? 'passage was' : 'passages were'} available for these choices, so
            the set was shorter than planned.
          </p>
        )}
        {session.endedEarly === 'pool_exhausted' && loaded.length === 0 && (
          <p data-testid="dlpt-shortened-note" className="text-sm text-[#F3C669]">
            None of the available passages could be prepared right now. Try again in a moment, or pick another level or
            topic.
          </p>
        )}
        <p className="text-xs text-[#94A3B8]">Practice estimate, not an official rating.</p>
      </div>

      {byType.length > 0 && (
        <section aria-labelledby="dlpt-bytype-title" className="space-y-2">
          <h2 id="dlpt-bytype-title" className="text-base font-semibold text-[#F8FAFC]">
            Accuracy by question type
          </h2>
          <ul data-testid="dlpt-by-type" className="space-y-2">
            {byType.map((t) => (
              <li key={t.type} className="space-y-1">
                <div className="flex justify-between text-sm">
                  <span className="text-[#E2E8F0]">{t.label}</span>
                  <span className="font-mono tabular-nums text-[#CBD5E1]">
                    {t.correct}/{t.total} · {t.pct}%
                  </span>
                </div>
                <div aria-hidden="true" className="h-2 rounded-full bg-[#1A2634] overflow-hidden">
                  <div className="h-full bg-[#7DD3FC]" style={{width: `${t.pct}%`}} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <DlptProgress results={results} language={session.language} focusSkill={session.skill} />

      {(missed.length > 0 || errorsLogged > 0) && (
        <section
          aria-labelledby="dlpt-followup-title"
          className="rounded-xl border border-[#23303E] bg-[#111922] p-4 space-y-3"
        >
          <h2 id="dlpt-followup-title" className="text-base font-semibold text-[#F8FAFC]">
            Keep working on it
          </h2>
          {missed.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm text-[#CBD5E1]">Words from the questions you missed:</p>
              <ul className="flex flex-wrap gap-1.5" lang={session.language}>
                {missed.map((w) => (
                  <li
                    key={w.term}
                    className="px-2.5 py-1 rounded-lg border border-[#23303E] bg-[#0B1117] text-xs text-[#E2E8F0]"
                  >
                    {w.term}{' '}
                    <span className="text-[#94A3B8]" lang="en">
                      ({w.english})
                    </span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                data-testid="dlpt-save-missed"
                onClick={saveWords}
                disabled={unsaved.length === 0}
                className="inline-flex items-center gap-1.5 px-4 min-h-[48px] rounded-xl border border-[#D99B26]/50 bg-[#D99B26]/10 text-sm font-semibold text-[#F3C669] disabled:opacity-70"
              >
                {unsaved.length === 0 ? (
                  <Check className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <BookmarkPlus className="w-4 h-4" aria-hidden="true" />
                )}
                {unsaved.length === 0
                  ? justSaved
                    ? 'Added to Vocab'
                    : 'All in Vocab already'
                  : `Add ${unsaved.length} ${unsaved.length === 1 ? 'word' : 'words'} to Vocab`}
              </button>
            </div>
          )}
          {errorsLogged > 0 && (
            <p data-testid="dlpt-errors-logged" className="text-sm text-[#CBD5E1]">
              {errorsLogged} {errorsLogged === 1 ? 'miss was' : 'misses were'} added to your error log. Recurring traps
              show under Recurring errors on Today.
            </p>
          )}
        </section>
      )}

      <section aria-labelledby="dlpt-review-answers-title" className="space-y-3">
        <h2 id="dlpt-review-answers-title" className="text-base font-semibold text-[#F8FAFC]">
          Review the passages
        </h2>
        {loaded.map((entry, i) => {
          const p = entry.payload!;
          const right = p.questions.filter((q) => session.answers[q.id] === q.correctIndex).length;
          return (
            <details
              key={entry.item.id}
              className="group rounded-xl border border-[#23303E] bg-[#0B1117]"
              open={i === 0}
            >
              <summary className="flex items-center justify-between gap-3 min-h-[52px] px-4 cursor-pointer">
                <span className="text-sm font-semibold text-[#F8FAFC]">
                  Passage {i + 1} · Level {entry.targetLevel}
                </span>
                <span className="font-mono text-xs tabular-nums text-[#CBD5E1]">
                  {right}/{p.questions.length}
                </span>
              </summary>
              <div className="px-4 pb-4 space-y-3">
                <p className="text-sm font-semibold text-[#E2E8F0]" lang={p.passage.language}>
                  {p.passage.title}
                </p>
                <p className="text-xs italic text-[#94A3B8]">{p.passage.orientationLine}</p>
                <DlptSourceLine passage={p.passage} listening={session.skill === 'listening'} />
                {session.skill === 'listening' && p.passage.audioClip && (
                  <button
                    type="button"
                    data-testid="dlpt-results-replay-audio"
                    onClick={() => toggleReplay(p.passage)}
                    className="inline-flex items-center gap-2 px-3.5 min-h-[44px] rounded-xl border border-[#D99B26]/50 bg-[#D99B26]/10 text-xs font-semibold text-[#F3C669] hover:bg-[#D99B26]/20 transition-colors"
                  >
                    {replayingId === p.passage.id ? (
                      <>
                        <Square className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Stop recording</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Replay recording while reading</span>
                      </>
                    )}
                  </button>
                )}
                <div
                  lang={p.passage.language}
                  className="p-3.5 rounded-xl bg-[#111922] border border-[#23303E] text-[15px] text-[#F8FAFC] leading-relaxed whitespace-pre-line"
                >
                  <TappableText
                    text={p.passage.text}
                    activeWord={wordLookup.lookup?.word}
                    onWordTap={(w) => void wordLookup.lookUpWord(`dlpt-${p.passage.id}`, w, p.passage.text)}
                  />
                </div>
                <p className="text-[11px] text-[#94A3B8]">Tap a word to look it up and save it to Vocab.</p>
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
                {entry.item.sourceKind !== 'practice' && entry.item.summary && (
                  <button
                    type="button"
                    onClick={() =>
                      onBriefItBack({
                        id: entry.item.id,
                        title: entry.item.title,
                        sourceName: entry.item.sourceName,
                        sourceUrl: entry.item.sourceUrl,
                        ...(p.passage.author ? {author: p.passage.author} : {}),
                        ...(p.passage.licenseName ? {licenseName: p.passage.licenseName} : {}),
                        ...(p.passage.licenseUrl ? {licenseUrl: p.passage.licenseUrl} : {}),
                        mediaType: 'text',
                        language: entry.item.language,
                        dialectId: entry.item.dialectId,
                        publishedAt: entry.item.publishedAt,
                        ilrLevel: entry.item.ilrLevel,
                        topic: entry.item.topic,
                        orientationLine: entry.item.orientationLine,
                        summary: entry.item.summary ?? entry.item.title,
                        matchingDomains: [],
                        estimatedMinutes: 2,
                        lengthLabel: `${p.passage.words} words`,
                        sourceKind: entry.item.sourceKind,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg text-xs font-semibold text-[#7DD3FC] hover:text-white"
                  >
                    <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
                    Retell this story in an OPI
                  </button>
                )}
              </div>
            </details>
          );
        })}
      </section>

      {wordLookup.lookup && (
        <WordLookupPopover
          lookup={wordLookup.lookup}
          onClose={wordLookup.close}
          onRetry={wordLookup.retry}
          onSave={wordLookup.save}
        />
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="dlpt-again"
          onClick={onAgain}
          className="inline-flex items-center gap-1.5 px-5 min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42]"
        >
          <RotateCcw className="w-4 h-4" aria-hidden="true" />
          Another set like this
        </button>
        <button
          type="button"
          onClick={onChangeSetup}
          className="inline-flex items-center gap-1.5 px-4 min-h-[48px] rounded-xl border border-[#23303E] bg-[#111922] text-sm font-semibold text-[#CBD5E1]"
        >
          <Settings2 className="w-4 h-4" aria-hidden="true" />
          Change setup
        </button>
      </div>
    </section>
  );
};
