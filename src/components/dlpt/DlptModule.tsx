import React, {useCallback, useState} from 'react';
import type {
  AppendErrorEventsFn,
  BriefItem,
  DlptDrillResult,
  DlptSetup,
  DrillHistoryEntry,
  MissionConfig,
  RecordErrorLogFn,
  VocabItem,
} from '../../types';
import type {SaveVocabFn} from '../../hooks/useWordLookup';
import {useLocalStorage} from '../../hooks/useLocalStorage';
import {createId} from '../../utils/ids';
import {buildDlptResult, dlptErrorEvents, dlptErrorLogEntries} from '../../utils/dlptScoring';
import {
  DEFAULT_DLPT_SETUP,
  DLPT_MODE_INFO,
  DLPT_SETUP_STORAGE_KEY,
  SKILL_LABELS,
  sanitizeDlptSetup,
} from '../../utils/dlptSetup';
import type {DlptSessionState} from '../../utils/dlptSession';
import {DlptProgress} from './DlptProgress';
import {DlptResults} from './DlptResults';
import {DlptSession} from './DlptSession';
import {DlptStartScreen} from './DlptStartScreen';
import {serverPassageSource} from './passageSource';

export interface DlptModuleProps {
  config: MissionConfig;
  vocabItems: VocabItem[];
  dlptResults?: DlptDrillResult[];
  onSaveVocab: SaveVocabFn;
  onLogHistory: (entry: DrillHistoryEntry) => void;
  onSaveDlptResult: (result: DlptDrillResult) => void;
  onRecordErrorLog: RecordErrorLogFn;
  onAppendErrorEvents?: AppendErrorEventsFn;
  onBriefItBack: (item: BriefItem) => void;
}

type View =
  | {kind: 'setup'}
  | {kind: 'session'; setup: DlptSetup; run: number}
  | {kind: 'results'; setup: DlptSetup; session: DlptSessionState; result: DlptDrillResult};

/** The DLPT tab: pick skill, level, length and mode, then run a listening or reading set. */
export const DlptModule: React.FC<DlptModuleProps> = ({
  config,
  vocabItems,
  dlptResults = [],
  onSaveVocab,
  onLogHistory,
  onSaveDlptResult,
  onRecordErrorLog,
  onAppendErrorEvents,
  onBriefItBack,
}) => {
  const [setup, setSetup] = useLocalStorage<DlptSetup>(
    DLPT_SETUP_STORAGE_KEY,
    DEFAULT_DLPT_SETUP,
    sanitizeDlptSetup,
    [],
    {syncAcrossTabs: false}
  );
  const [view, setView] = useState<View>({kind: 'setup'});

  const updateSetup = useCallback((patch: Partial<DlptSetup>) => setSetup((prev) => ({...prev, ...patch})), [setSetup]);

  // Work focus is honoured only while it is on in Settings.
  const effectiveSetup: DlptSetup = {...setup, workFocus: config.workFocusEnabled && setup.workFocus};

  /**
   * A finished set goes to the rest of the app once: the ILR profile (results), the error log and Patterns (one
   * event per trap fallen for), and the activity history. A set quit before the end saves nothing.
   */
  const handleFinished = useCallback(
    (session: DlptSessionState) => {
      if (view.kind !== 'session') return;
      const result = buildDlptResult(session, {
        id: createId('dlpt-res'),
        completedAt: new Date().toISOString(),
        dialect: config.dialect,
        setLength: view.setup.length,
      });
      if (result.totalQuestions > 0) {
        onSaveDlptResult(result);
        const events = dlptErrorEvents(session, result.id);
        if (events.length > 0) onAppendErrorEvents?.(events);
        const logEntries = dlptErrorLogEntries(session, config.dialect);
        if (logEntries.length > 0) onRecordErrorLog(logEntries);
        onLogHistory({
          id: createId('hist-dlpt'),
          module: 'brief_drill',
          language: result.language,
          dialect: result.dialect,
          domain: 'general_policy',
          completedAt: result.completedAt,
          summary: `DLPT ${SKILL_LABELS[result.skill]} · Level ${session.level} (${DLPT_MODE_INFO[result.mode].label} · ${result.correctCount}/${result.totalQuestions})`,
          scoreLabel: `${Math.round((result.correctCount / result.totalQuestions) * 100)}% · practice estimate`,
        });
      }
      setView({kind: 'results', setup: view.setup, session, result});
    },
    [view, config.dialect, onSaveDlptResult, onAppendErrorEvents, onRecordErrorLog, onLogHistory]
  );

  if (view.kind === 'session') {
    return (
      <DlptSession
        key={view.run}
        config={config}
        setup={view.setup}
        source={serverPassageSource}
        naturalVoice
        onFinished={handleFinished}
        onExit={() => setView({kind: 'setup'})}
        onChangeSetup={(patch) => {
          updateSetup(patch);
          setView((prev) => (prev.kind === 'session' ? {...prev, setup: {...prev.setup, ...patch}} : prev));
        }}
      />
    );
  }

  if (view.kind === 'results') {
    return (
      <DlptResults
        config={config}
        session={view.session}
        result={view.result}
        allResults={dlptResults}
        vocabItems={vocabItems}
        onSaveVocab={onSaveVocab}
        onAgain={() => setView({kind: 'session', setup: view.setup, run: Date.now()})}
        onChangeSetup={() => setView({kind: 'setup'})}
        onBriefItBack={onBriefItBack}
      />
    );
  }

  return (
    <div className="space-y-8">
      <DlptStartScreen
        config={config}
        setup={effectiveSetup}
        onChange={updateSetup}
        onStart={() => setView({kind: 'session', setup: effectiveSetup, run: Date.now()})}
      />
      <DlptProgress results={dlptResults} language={config.language} focusSkill={effectiveSetup.skill} />
    </div>
  );
};
