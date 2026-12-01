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
import {DEFAULT_DLPT_SETUP, DLPT_SETUP_STORAGE_KEY, sanitizeDlptSetup} from '../../utils/dlptSetup';
import type {DlptSessionState} from '../../utils/dlptSession';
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
  | {kind: 'results'; setup: DlptSetup; session: DlptSessionState};

/** The DLPT tab: pick skill, level, length and mode, then run a listening or reading set. */
export const DlptModule: React.FC<DlptModuleProps> = ({config}) => {
  const [setup, setSetup] = useLocalStorage<DlptSetup>(DLPT_SETUP_STORAGE_KEY, DEFAULT_DLPT_SETUP, sanitizeDlptSetup);
  const [view, setView] = useState<View>({kind: 'setup'});

  const updateSetup = useCallback((patch: Partial<DlptSetup>) => setSetup((prev) => ({...prev, ...patch})), [setSetup]);

  // Work focus is honoured only while it is on in Settings.
  const effectiveSetup: DlptSetup = {...setup, workFocus: config.workFocusEnabled && setup.workFocus};

  const handleFinished = useCallback((session: DlptSessionState) => {
    setView((prev) => (prev.kind === 'session' ? {kind: 'results', setup: prev.setup, session} : prev));
  }, []);

  if (view.kind === 'session') {
    return (
      <DlptSession
        key={view.run}
        config={config}
        setup={view.setup}
        source={serverPassageSource}
        naturalVoice={false}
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
        session={view.session}
        onAgain={() => setView({kind: 'session', setup: view.setup, run: Date.now()})}
        onDone={() => setView({kind: 'setup'})}
      />
    );
  }

  return (
    <DlptStartScreen
      config={config}
      setup={effectiveSetup}
      onChange={updateSetup}
      onStart={() => setView({kind: 'session', setup: effectiveSetup, run: Date.now()})}
    />
  );
};
