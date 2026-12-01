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
import {DlptStartScreen} from './DlptStartScreen';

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

type View = {kind: 'setup'} | {kind: 'session'; setup: DlptSetup};

/** The DLPT tab: pick skill, level, length and mode, then run a listening or reading set. */
export const DlptModule: React.FC<DlptModuleProps> = ({config}) => {
  const [setup, setSetup] = useLocalStorage<DlptSetup>(DLPT_SETUP_STORAGE_KEY, DEFAULT_DLPT_SETUP, sanitizeDlptSetup);
  const [view, setView] = useState<View>({kind: 'setup'});

  const updateSetup = useCallback((patch: Partial<DlptSetup>) => setSetup((prev) => ({...prev, ...patch})), [setSetup]);

  // Work focus is honoured only while it is on in Settings.
  const effectiveSetup: DlptSetup = {...setup, workFocus: config.workFocusEnabled && setup.workFocus};

  if (view.kind === 'session') {
    return (
      <div className="space-y-4" data-testid="dlpt-session">
        <p className="text-sm text-[#CBD5E1]">Preparing your set…</p>
        <button
          type="button"
          onClick={() => setView({kind: 'setup'})}
          className="min-h-[44px] px-4 rounded-xl border border-[#23303E] text-sm text-[#CBD5E1]"
        >
          Back to setup
        </button>
      </div>
    );
  }

  return (
    <DlptStartScreen
      config={config}
      setup={effectiveSetup}
      onChange={updateSetup}
      onStart={() => setView({kind: 'session', setup: effectiveSetup})}
    />
  );
};
