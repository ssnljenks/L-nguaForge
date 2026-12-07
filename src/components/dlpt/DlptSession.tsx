import React, {useCallback, useEffect, useMemo, useReducer, useRef, useState} from 'react';
import {ArrowLeft, ArrowRight, Info, Loader2, Timer, X} from 'lucide-react';
import type {DlptPassagePayload, DlptPoolItem, DlptPracticeLevel, DlptSetup, MissionConfig} from '../../types';
import {
  canAdvance,
  canAnswer,
  canGoBack,
  createDlptSession,
  currentEntry,
  type DlptLineupEntry,
  type DlptSessionState,
  dlptSessionReducer,
  isLastPassage,
  loadPassageWithRetry,
  nextBackgroundTarget,
  type PassageLoadResult,
  plannedPassageCount,
  questionsForLevel,
  timeBudgetSeconds,
} from '../../utils/dlptSession';
import {clearDlptDraft, type DlptSessionDraft, saveDlptDraft} from '../../utils/dlptDraft';
import {SKILL_LABELS, DLPT_MODE_INFO} from '../../utils/dlptSetup';
import {DlptPassagePanel} from './DlptPassagePanel';
import {DlptQuestionCard} from './DlptQuestionCard';
import {DlptReviewScreen} from './DlptReviewScreen';
import {DlptRulesNote} from './DlptRulesNote';
import type {DlptPassageSource, DlptPoolResult} from './passageSource';
import {usePassageAudio} from './usePassageAudio';

interface DlptSessionProps {
  config: MissionConfig;
  setup: DlptSetup;
  source: DlptPassageSource;
  /** Use Gemini's natural voice for listening (falls back to the device voice). */
  naturalVoice: boolean;
  /** Optional saved in-progress draft restored after leaving the DLPT tab or reloading. */
  initialDraft?: DlptSessionDraft;
  onFinished: (session: DlptSessionState, pool: DlptPoolResult) => void;
  onExit: () => void;
  onChangeSetup: (patch: Partial<DlptSetup>) => void;
}

function formatClock(totalSeconds: number): string {
  const s = Math.max(0, totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}

/** Loads the passage pool, then hands over to the running set. */
export const DlptSession: React.FC<DlptSessionProps> = (props) => {
  const {config, setup, source, initialDraft} = props;
  const [pool, setPool] = useState<DlptPoolResult | null>(() =>
    initialDraft
      ? {
          items: initialDraft.session.pool,
          practiceFallback: initialDraft.poolMeta.practiceFallback,
          realAudioCount: initialDraft.poolMeta.realAudioCount,
          offline: initialDraft.poolMeta.offline,
        }
      : null
  );
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (initialDraft && attempt === 0) return;
    let cancelled = false;
    const count = plannedPassageCount(setup.length, setup.level, setup.skill, config.language);
    source
      .loadPool({
        language: config.language,
        skill: setup.skill,
        level: setup.level,
        count,
        topic: setup.topic,
        workFocus: config.workFocusEnabled && setup.workFocus,
        userDomain: config.domain,
        audioPreference: setup.audioPreference ?? 'prefer_real',
      })
      .then((result) => {
        if (!cancelled) setPool(result);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Passages could not be loaded.');
      });
    return () => {
      cancelled = true;
    };
  }, [
    initialDraft,
    source,
    config.language,
    config.workFocusEnabled,
    config.domain,
    setup.skill,
    setup.level,
    setup.length,
    setup.topic,
    setup.workFocus,
    setup.audioPreference,
    attempt,
  ]);

  if (error) {
    return (
      <div
        role="alert"
        data-testid="dlpt-pool-error"
        className="rounded-xl border border-[#F87171]/40 bg-red-950/30 p-4 space-y-3"
      >
        <p className="text-sm text-red-200">{error}</p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setAttempt((n) => n + 1);
            }}
            className="px-4 min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold"
          >
            Try again
          </button>
          <button
            type="button"
            onClick={props.onExit}
            className="px-4 min-h-[48px] rounded-xl border border-[#23303E] text-sm text-[#CBD5E1]"
          >
            Back to setup
          </button>
        </div>
      </div>
    );
  }

  if (!pool) {
    return (
      <div role="status" className="py-20 flex flex-col items-center gap-3 text-[#94A3B8]">
        <Loader2 className="w-6 h-6 animate-spin text-[#D99B26]" aria-hidden="true" />
        <p className="text-sm">Finding passages at Level {setup.level}…</p>
      </div>
    );
  }

  if (pool.items.length === 0) {
    const isRealAudioOnly = setup.skill === 'listening' && setup.audioPreference === 'real_only';
    return (
      <div
        data-testid="dlpt-empty"
        className="rounded-xl border border-[#23303E] bg-[#111922] p-6 text-center space-y-3"
      >
        <p className="text-base font-semibold text-[#F8FAFC]">
          {isRealAudioOnly
            ? 'No real audio recordings matched these choices right now'
            : 'No passages for these choices right now'}
        </p>
        <p className="text-sm text-[#94A3B8]">
          {isRealAudioOnly
            ? 'Try any topic, or allow real news articles read aloud as a fallback.'
            : setup.topic !== 'all' || setup.workFocus
              ? 'Try any topic, or turn off Work focus.'
              : 'The news feeds may be unreachable. Try again in a few minutes.'}
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {isRealAudioOnly && (
            <button
              type="button"
              data-testid="dlpt-allow-tts-fallback"
              onClick={() => {
                props.onChangeSetup({audioPreference: 'prefer_real'});
                setPool(null);
                setAttempt((n) => n + 1);
              }}
              className="px-4 min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold"
            >
              Allow voice fallback
            </button>
          )}
          {(setup.topic !== 'all' || setup.workFocus) && (
            <button
              type="button"
              onClick={() => {
                props.onChangeSetup({topic: 'all', workFocus: false});
                setPool(null);
                setAttempt((n) => n + 1);
              }}
              className={
                isRealAudioOnly
                  ? 'px-4 min-h-[48px] rounded-xl border border-[#23303E] text-sm text-[#CBD5E1]'
                  : 'px-4 min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold'
              }
            >
              Use any topic
            </button>
          )}
          <button
            type="button"
            onClick={props.onExit}
            className="px-4 min-h-[48px] rounded-xl border border-[#23303E] text-sm text-[#CBD5E1]"
          >
            Back to setup
          </button>
        </div>
      </div>
    );
  }

  return <DlptRunningSet {...props} pool={pool} />;
};

const DlptRunningSet: React.FC<DlptSessionProps & {pool: DlptPoolResult}> = ({
  config,
  setup,
  source,
  naturalVoice,
  initialDraft,
  pool,
  onFinished,
  onExit,
}) => {
  const [session, dispatch] = useReducer(dlptSessionReducer, undefined, () =>
    initialDraft
      ? initialDraft.session
      : createDlptSession({
          language: config.language,
          skill: setup.skill,
          mode: setup.mode,
          level: setup.level,
          length: setup.length,
          topic: setup.topic,
          pool: pool.items,
        })
  );
  const {rules} = session;
  const listening = session.skill === 'listening';
  const entry = currentEntry(session);
  const audio = usePassageAudio(initialDraft?.playsDone);
  const {stop: stopAudio} = audio;
  const mountedRef = useRef(true);
  const inFlight = useRef(new Map<string, Promise<PassageLoadResult>>());
  const prefetched = useRef(new Map<string, DlptPassagePayload>());
  const attachedLoads = useRef(new Set<string>());
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [showRules, setShowRules] = useState(false);
  const [confirmQuit, setConfirmQuit] = useState(false);
  const [showResumedNote, setShowResumedNote] = useState(() => Boolean(initialDraft));
  const resumedLocationRef = useRef(initialDraft ? `${initialDraft.session.stage}:${initialDraft.session.index}` : null);
  // Evidence to highlight in Practice: the quote for the last question answered on this passage.
  const [lastQuote, setLastQuote] = useState<{passageId: string; quote?: string} | null>(
    () => initialDraft?.lastQuote ?? null
  );
  const finishedRef = useRef(false);
  const exitingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    if (initialDraft) {
      for (const item of initialDraft.session.lineup) {
        if (item.payload) {
          prefetched.current.set(`${item.item.id}|${item.targetLevel}|${initialDraft.session.skill}`, item.payload);
        }
      }
    }
    return () => {
      mountedRef.current = false;
    };
  }, [initialDraft]);

  useEffect(() => {
    if (!showResumedNote || !resumedLocationRef.current) return;
    if (`${session.stage}:${session.index}` !== resumedLocationRef.current) {
      setShowResumedNote(false);
    }
  }, [showResumedNote, session.stage, session.index]);

  const cacheKey = useCallback(
    (id: string, targetLevel: DlptPracticeLevel) => `${id}|${targetLevel}|${session.skill}`,
    [session.skill]
  );

  // Deduplicated loader with automatic single retry on transient errors.
  const ensureLoaded = useCallback(
    (item: DlptPoolItem, targetLevel: DlptPracticeLevel): Promise<PassageLoadResult> => {
      const key = cacheKey(item.id, targetLevel);
      const cached = prefetched.current?.get(key);
      if (cached) return Promise.resolve({ok: true, payload: cached, attempts: 0});
      const existing = inFlight.current.get(key);
      if (existing) return existing;
      const promise = loadPassageWithRetry(() => source.loadPassage(item, targetLevel, session.skill))
        .then((result) => {
          if (result.ok) prefetched.current?.set(key, result.payload);
          return result;
        })
        .finally(() => {
          inFlight.current.delete(key);
        });
      inFlight.current.set(key, promise);
      return promise;
    },
    [cacheKey, session.skill, source]
  );

  // Load one lineup entry; transient failures retry once and permanent/exhausted failures silently swap passages.
  const loadEntry = useCallback(
    (target: DlptLineupEntry | undefined, isCurrent: boolean) => {
      if (!target || target.payload || target.error) return;
      const key = cacheKey(target.item.id, target.targetLevel);
      const cached = prefetched.current?.get(key);
      if (cached) {
        dispatch({type: 'loaded', id: target.item.id, payload: cached});
        return;
      }
      if (attachedLoads.current.has(key)) return;
      attachedLoads.current.add(key);
      void ensureLoaded(target.item, target.targetLevel)
        .then((result) => {
          if (!mountedRef.current) return;
          if (result.ok) {
            dispatch({type: 'loaded', id: target.item.id, payload: result.payload});
          } else if (result.kind === 'rate_limited') {
            dispatch({type: 'loadFailed', id: target.item.id, error: result.error});
          } else if (result.isOutage) {
            dispatch({type: 'outageFailure', id: target.item.id, error: result.error, isCurrent});
          } else {
            dispatch({type: 'drop', id: target.item.id});
          }
        })
        .finally(() => {
          attachedLoads.current.delete(key);
        });
    },
    [cacheKey, ensureLoaded]
  );

  // Prepare the current passage, and prepare the next passage in the background while the learner answers.
  useEffect(() => {
    if (session.stage !== 'running') return;
    loadEntry(session.lineup[session.index], true);
    const bg = nextBackgroundTarget(session);
    if (!bg) return;
    if (bg.kind === 'lineup') {
      loadEntry(session.lineup[bg.index], false);
    }
  }, [loadEntry, session]);

  // New passage: stop audio, move focus and scroll to the top of the passage.
  const entryId = entry?.item.id;
  useEffect(() => {
    if (!entryId) return;
    stopAudio();
    headingRef.current?.focus({preventScroll: true});
    if (typeof window !== 'undefined') window.scrollTo({top: 0, behavior: 'auto'});
  }, [entryId, stopAudio]);

  // Timer: the set's share of the 3-hour limit (or the paused remaining seconds when resuming a saved draft).
  const plannedQuestions = useMemo(
    () => Math.max(1, session.planned) * questionsForLevel(setup.level, setup.skill, config.language),
    [session.planned, setup.level, setup.skill, config.language]
  );
  const [deadline] = useState(() => {
    if (!setup.timer) return null;
    if (initialDraft && initialDraft.remainingSeconds !== null) {
      return Date.now() + initialDraft.remainingSeconds * 1000;
    }
    return Date.now() + timeBudgetSeconds(plannedQuestions, setup.skill, config.language) * 1000;
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!deadline || session.stage === 'finished') return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [deadline, session.stage]);
  const secondsLeft = deadline ? Math.round((deadline - now) / 1000) : null;
  const timeUp = secondsLeft !== null && secondsLeft <= 0;
  useEffect(() => {
    if (timeUp) dispatch({type: 'timeUp'});
  }, [timeUp]);

  // Continuously persist active session state so accidentally switching tabs or reloading preserves progress.
  const latestDraftRef = useRef<Omit<DlptSessionDraft, 'savedAt'> | null>(null);

  useEffect(() => {
    if (session.stage === 'finished' || exitingRef.current || finishedRef.current) {
      latestDraftRef.current = null;
      return;
    }
    latestDraftRef.current = {
      version: 1,
      setup,
      session,
      poolMeta: {
        practiceFallback: pool.practiceFallback,
        ...(pool.realAudioCount !== undefined ? {realAudioCount: pool.realAudioCount} : {}),
        ...(pool.offline ? {offline: true} : {}),
      },
      remainingSeconds: secondsLeft !== null ? Math.max(0, secondsLeft) : null,
      playsDone: audio.state.playsDone,
      lastQuote,
    };
  }, [session, setup, pool, secondsLeft, audio.state.playsDone, lastQuote]);

  useEffect(() => {
    if (exitingRef.current || finishedRef.current || session.stage === 'finished') return;
    const draftBody = latestDraftRef.current;
    if (!draftBody) return;
    saveDlptDraft({...draftBody, savedAt: new Date().toISOString()});
  }, [session, setup, pool, audio.state.playsDone, lastQuote]);

  useEffect(() => {
    const flushDraft = () => {
      if (exitingRef.current || finishedRef.current || !latestDraftRef.current) return;
      saveDlptDraft({...latestDraftRef.current, savedAt: new Date().toISOString()});
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') flushDraft();
    };
    window.addEventListener('pagehide', flushDraft);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pagehide', flushDraft);
      document.removeEventListener('visibilitychange', handleVisibility);
      flushDraft();
    };
  }, []);

  const handleExitCleanly = useCallback(() => {
    exitingRef.current = true;
    clearDlptDraft(config.language);
    stopAudio();
    onExit();
  }, [config.language, stopAudio, onExit]);

  useEffect(() => {
    if (session.stage === 'finished' && !finishedRef.current) {
      finishedRef.current = true;
      clearDlptDraft(config.language);
      stopAudio();
      onFinished(session, pool);
    }
  }, [session, pool, config.language, onFinished, stopAudio]);

  if (session.stage === 'finished') {
    return (
      <div role="status" className="py-20 flex justify-center text-sm text-[#94A3B8]">
        Scoring your set…
      </div>
    );
  }

  const payload = entry?.payload;
  const questions = payload?.questions ?? [];
  const hasAnswers = questions.some((q) => typeof session.answers[q.id] === 'number');
  const allAnswered = questions.length > 0 && questions.every((q) => typeof session.answers[q.id] === 'number');
  const showText = !listening || (rules.instantFeedback && allAnswered);
  const nextAllowed = canAdvance(session);
  const nextLabel = session.fromReview
    ? 'Back to review'
    : isLastPassage(session)
      ? rules.endReview
        ? 'Review answers'
        : 'Finish'
      : 'Next passage';

  return (
    <div className="space-y-4" data-testid="dlpt-session">
      {/* Header: what this set is, progress, timer, rules, quit */}
      <div className="pb-2 border-b border-[#23303E] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-[#CBD5E1]">
            {SKILL_LABELS[session.skill]} · Level {setup.level} · {DLPT_MODE_INFO[session.mode].label}
          </p>
          <div className="flex items-center gap-1">
            {secondsLeft !== null && (
              <span
                data-testid="dlpt-timer"
                role="timer"
                aria-label={`Time left ${formatClock(secondsLeft)}`}
                className={`inline-flex items-center gap-1 px-2 font-mono text-xs tabular-nums ${secondsLeft < 300 ? 'text-[#F87171]' : 'text-[#CBD5E1]'}`}
              >
                <Timer className="w-3.5 h-3.5" aria-hidden="true" />
                {formatClock(secondsLeft)}
              </span>
            )}
            <button
              type="button"
              onClick={() => setShowRules((v) => !v)}
              aria-expanded={showRules}
              aria-label="Rules for this set"
              className="inline-flex items-center justify-center w-11 h-11 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#1A2634]"
            >
              <Info className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setConfirmQuit(true)}
              aria-label="Quit this set"
              className="inline-flex items-center justify-center w-11 h-11 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#1A2634]"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <p data-testid="dlpt-progress" className="font-mono text-xs text-[#7DD3FC] tabular-nums shrink-0">
            {session.stage === 'review' ? 'Review' : `Passage ${session.index + 1} of ${session.planned}`}
          </p>
          <div
            className="flex-1 h-1.5 rounded-full bg-[#1A2634] overflow-hidden"
            role="progressbar"
            aria-label="Set progress"
            aria-valuemin={0}
            aria-valuemax={session.planned}
            aria-valuenow={session.stage === 'review' ? session.planned : session.index}
          >
            <div
              className="h-full bg-[#D99B26] transition-all"
              style={{
                width: `${session.stage === 'review' ? 100 : Math.round((session.index / Math.max(1, session.planned)) * 100)}%`,
              }}
            />
          </div>
        </div>
      </div>

      {showRules && <DlptRulesNote language={session.language} skill={session.skill} mode={session.mode} />}

      {showResumedNote && (
        <div
          role="status"
          data-testid="dlpt-resumed-banner"
          className="flex items-center justify-between gap-2 rounded-xl border border-[#7DD3FC]/35 bg-[#7DD3FC]/5 px-3 py-1.5 text-xs sm:text-sm text-[#CBD5E1]"
        >
          <span>
            Picked up where you left off ·{' '}
            {session.stage === 'review' ? 'Review' : `Passage ${session.index + 1} of ${session.planned}`}
          </span>
          <button
            type="button"
            onClick={() => setShowResumedNote(false)}
            aria-label="Dismiss resumed notice"
            className="inline-flex items-center justify-center w-11 h-11 -mr-1.5 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#1A2634] shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {timeUp && session.mode === 'practice' && (
        <p role="status" className="rounded-xl border border-[#D99B26]/45 bg-[#D99B26]/10 p-3 text-sm text-[#F3C669]">
          Time is up. In the real test the set would end here; in Practice you can keep going.
        </p>
      )}

      {confirmQuit && (
        <div
          role="alertdialog"
          aria-labelledby="dlpt-quit-title"
          className="rounded-xl border border-[#23303E] bg-[#111922] p-4 space-y-3"
        >
          <p id="dlpt-quit-title" className="text-sm text-[#F8FAFC]">
            Quit this set? Your answers so far will not be saved.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setConfirmQuit(false)}
              className="px-4 min-h-[48px] rounded-xl border border-[#23303E] text-sm text-[#CBD5E1]"
            >
              Keep going
            </button>
            <button
              type="button"
              data-testid="dlpt-quit-confirm"
              onClick={handleExitCleanly}
              className="px-4 min-h-[48px] rounded-xl border border-[#F87171]/50 text-sm font-semibold text-[#FECACA]"
            >
              Quit
            </button>
          </div>
        </div>
      )}

      {session.stage === 'review' ? (
        <DlptReviewScreen
          session={session}
          onJump={(index) => dispatch({type: 'jump', index})}
          onSubmit={() => dispatch({type: 'submit'})}
        />
      ) : (
        <>
          <h2 ref={headingRef} tabIndex={-1} className="sr-only">
            Passage {session.index + 1} of {session.planned}
          </h2>

          {session.index === 0 && pool.offline && (
            <p
              data-testid="dlpt-offline-note"
              className="rounded-xl border border-[#7DD3FC]/35 bg-[#7DD3FC]/5 p-3 text-xs sm:text-sm text-[#CBD5E1]"
            >
              Offline: this set uses passages saved on this device ({pool.items.length} available).
            </p>
          )}

          {session.index === 0 && pool.practiceFallback && (
            <p
              data-testid="dlpt-practice-fallback"
              className="rounded-xl border border-[#D99B26]/45 bg-[#D99B26]/10 p-3 text-xs sm:text-sm text-[#F3C669]"
            >
              No real news passages are available right now, so this set uses LinguaForge practice passages (not real
              news).
            </p>
          )}

          {session.planned < session.intended && session.planned > 0 && (
            <p
              role="status"
              data-testid="dlpt-shortened-banner"
              className="rounded-xl border border-[#23303E] bg-[#111922] p-3 text-xs sm:text-sm text-[#CBD5E1]"
            >
              Only {session.planned} {session.planned === 1 ? 'passage was' : 'passages were'} available for these
              choices.
            </p>
          )}

          {entry?.error ? (
            <div
              role="alert"
              data-testid="dlpt-passage-error"
              className="rounded-xl border border-[#F87171]/40 bg-red-950/30 p-4 space-y-3"
            >
              <p className="text-sm text-red-200">{entry.error}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => dispatch({type: 'retry', id: entry.item.id})}
                  className="px-4 min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold"
                >
                  Try again
                </button>
                <button
                  type="button"
                  onClick={handleExitCleanly}
                  className="px-4 min-h-[48px] rounded-xl border border-[#23303E] text-sm text-[#CBD5E1]"
                >
                  Back to setup
                </button>
              </div>
            </div>
          ) : !payload ? (
            <div
              role="status"
              data-testid="dlpt-loading-passage"
              className="py-16 flex flex-col items-center gap-3 text-[#94A3B8]"
            >
              <Loader2 className="w-6 h-6 animate-spin text-[#D99B26]" aria-hidden="true" />
              <p className="text-sm">
                Preparing passage {session.index + 1} of {session.planned}…
              </p>
            </div>
          ) : (
            <>
              <DlptPassagePanel
                passage={payload.passage}
                listening={listening}
                showText={showText}
                highlightQuote={
                  rules.instantFeedback && lastQuote?.passageId === payload.passage.id ? lastQuote.quote : undefined
                }
                audio={audio}
                audioPlays={rules.audioPlays}
                tone={rules.toneBeforeSecondPlay}
                naturalVoice={naturalVoice}
                learnerDialect={config.dialect}
                audioDone={Boolean(session.audioDone[payload.passage.id])}
                hasAnswers={hasAnswers}
                onAudioDone={() => dispatch({type: 'audioDone', id: payload.passage.id})}
                onContinueWithoutAudio={() => dispatch({type: 'audioDone', id: payload.passage.id})}
                onAudioBroken={() => dispatch({type: 'drop', id: payload.passage.id, force: true})}
                allowFlag={rules.allowFlag}
                flagged={Boolean(session.flagged[payload.passage.id])}
                onFlag={(flagged) => dispatch({type: 'flag', id: payload.passage.id, flagged})}
              />

              <div className="space-y-3">
                {questions.map((q, i) => (
                  <DlptQuestionCard
                    key={q.id}
                    question={q}
                    number={i + 1}
                    total={questions.length}
                    choice={session.answers[q.id]}
                    showFeedback={rules.instantFeedback}
                    disabled={!canAnswer(session, q.id)}
                    language={payload.passage.language}
                    onChoose={(choice) => {
                      dispatch({type: 'answer', questionId: q.id, choice});
                      if (rules.instantFeedback) setLastQuote({passageId: payload.passage.id, quote: q.sourceQuote});
                    }}
                  />
                ))}
              </div>

              <nav aria-label="Passage navigation" className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {canGoBack(session) ? (
                  <button
                    type="button"
                    data-testid="dlpt-back"
                    onClick={() => dispatch({type: 'back'})}
                    className="inline-flex items-center gap-1.5 px-4 min-h-[48px] rounded-xl border border-[#23303E] bg-[#111922] text-sm font-semibold text-[#CBD5E1]"
                  >
                    <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                    Back
                  </button>
                ) : (
                  <span />
                )}
                {nextAllowed ? (
                  <button
                    type="button"
                    data-testid="dlpt-next"
                    onClick={() => dispatch({type: 'next'})}
                    className="inline-flex items-center gap-1.5 px-5 min-h-[52px] rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42]"
                  >
                    {nextLabel}
                    <ArrowRight className="w-4 h-4" aria-hidden="true" />
                  </button>
                ) : (
                  <p data-testid="dlpt-next-hint" className="text-xs text-[#94A3B8]">
                    {listening && rules.nextWaitsForAudio && !session.audioDone[payload.passage.id]
                      ? 'Next appears when the audio has played.'
                      : 'Answer every question to continue.'}
                  </p>
                )}
              </nav>
            </>
          )}
        </>
      )}
    </div>
  );
};
