import {useEffect, useMemo, useRef, useState, useCallback, lazy, Suspense} from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  FileText,
  HelpCircle,
  Layers,
  MessageSquare,
  Mic,
  Settings,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import type {
  AppendErrorEventsFn,
  BriefItem,
  DebriefReport,
  DlptDrillResult,
  DrillHistoryEntry,
  ErrorEvent,
  ErrorLogEntry,
  FreeChatThread,
  MissionConfig,
  ModuleTab,
  OpiRedoRecord,
  OpiSession,
  RecordErrorLogFn,
  RoleplayDebriefResult,
  TargetLanguage,
  TodayPlanCompletionStore,
  TodayPlanStepId,
  VocabFsrsRating,
  VocabItem,
} from './types';
import {DEFAULT_MISSION_CONFIG} from './data/seedData';
import {createAppBackup, formatBackupFilename, mergeAppBackupData, type AppBackupData} from './utils/appBackup';
import {wipeAllAppMemory} from './utils/appWipe';
import {
  addSampleData,
  buildSampleData,
  hasSampleData,
  isSampleId,
  removeSampleData,
  withoutSampleErrorEvents,
} from './utils/sampleData';
import {appendErrorEventsToStore} from './utils/errorEventStore';
import {filterItemsByLanguage, getDialectInfo, getDomainInfo, LANGUAGE_LABELS} from './utils/ilrLogic';
import {API_SAVED_EVENT, getApiSavedCount} from './utils/lookupCacheStore';
import {STORAGE_WRITE_FAILED_EVENT} from './utils/storageWrite';
import {getLocalDateKey, getPlanCompletionKey} from './utils/planKeys';
import type {TodayPlanSpeakingItem} from './utils/todayPlan';
import {createInitialVocabFsrs, legacyMasteryToFsrsRating} from './utils/vocabFsrsCore';
import {LEGACY_VOCAB_STORAGE_KEYS, loadVocabReviewer, VOCAB_STORAGE_KEY} from './utils/vocabFsrsLoader';
import {
  buildBrowserNotificationPayload,
  clearVocabReminderSnooze,
  DEFAULT_REMINDER_SNOOZE_MS,
  DEFAULT_VOCAB_REMINDER_PREFS,
  getOverdueVocabSummary,
  isVocabReminderSnoozed,
  recordBrowserVocabNotification,
  sanitizeVocabReminderPrefs,
  shouldFireBrowserVocabNotification,
  snoozeVocabReminder,
  VOCAB_REMINDER_STORAGE_KEY,
  type VocabReminderPrefs,
} from './utils/vocabReminders';
import {
  dispatchBrowserNotification,
  getBrowserNotificationPermission,
  getNotificationSupport,
  listenForNotificationClicks,
  NOTIFICATION_OPEN_PARAM,
  NOTIFICATION_OPEN_VOCAB_RECALL,
  requestBrowserNotificationPermission,
} from './utils/browserNotifications';
import type {VocabMode} from './utils/vocabFilters';
import {useLocalStorage} from './hooks/useLocalStorage';
import {
  sanitizeActiveTab,
  sanitizeChatThreads,
  sanitizeDlptResults,
  sanitizeErrorEvents,
  sanitizeErrorLogEntries,
  sanitizeHistory,
  sanitizeMissionConfig,
  sanitizeSeenTabs,
  sanitizeSessions,
  sanitizeTodayPlanCompletion,
  sanitizeVocabItems,
} from './utils/storageSchemas';
import type {RoleplayLevelRequest, TestPrepView} from './components/TestPrepModule';
import type {TalkWorkRequest} from './components/FreeChatModule';
import {OfflineIndicator, PWAInstallButton, PWAInstallDialog} from './components/PWAControls';
import {VocabReminderToast} from './components/shared/VocabReminderToast';
import {ErrorBoundary} from './components/ErrorBoundary';
import {usePWAInstall} from './hooks/usePWAInstall';
import {setReportTab} from './services/errorReporter';
import {createId} from './utils/ids';
import {deleteVocabWithUndo, restoreDeletedVocab, type DeletedVocab} from './utils/vocabUndo';
import {VocabUndoToast} from './components/vault/VocabUndoToast';
import {
  askBrowserToKeepData,
  hasRealLearnerData,
  sanitizeStoragePersistState,
  shouldRequestPersistence,
  shouldShowIosHomeScreenTip,
  STORAGE_PERSIST_STORAGE_KEY,
  type StoragePersistState,
} from './utils/storagePersistence';
import {IosHomeScreenTip} from './components/shared/IosHomeScreenTip';
import {BackupReminderCard} from './components/shared/BackupReminderCard';
import {
  BACKUP_STATUS_STORAGE_KEY,
  formatLastBackup,
  oldestOwnRecordAt,
  recordBackupDownloaded,
  sanitizeBackupStatus,
  shouldShowBackupReminder,
  snoozeBackupReminder,
  type BackupStatus,
} from './utils/backupReminder';
import {PWA_INSTALL_DISMISSED_STORAGE_KEY, shouldShowFirstVisitInstallPrompt} from './utils/pwaInstallLogic';
import {getStartupOverlays} from './utils/startupOverlays';
import {setApiWorkFocus} from './services/requestContext';

// Tab modules and modals are code-split: each loads on first use, keeping the initial bundle small.
// (All chunks are still precached by the service worker, so tabs work offline after the first visit.)
const TodayModule = lazy(() => import('./components/today/TodayModule').then((m) => ({default: m.TodayModule})));
const FreeChatModule = lazy(() => import('./components/FreeChatModule').then((m) => ({default: m.FreeChatModule})));
const TestPrepModule = lazy(() => import('./components/TestPrepModule').then((m) => ({default: m.TestPrepModule})));
const DlptModule = lazy(() => import('./components/dlpt/DlptModule').then((m) => ({default: m.DlptModule})));
const VocabModule = lazy(() => import('./components/VocabModule').then((m) => ({default: m.VocabModule})));
const MissionSheet = lazy(() => import('./components/MissionSheet').then((m) => ({default: m.MissionSheet})));
const DataSafetyModal = lazy(() => import('./components/DataSafetyModal').then((m) => ({default: m.DataSafetyModal})));
const SettingsModal = lazy(() => import('./components/SettingsModal').then((m) => ({default: m.SettingsModal})));
const PermissionsModal = lazy(() =>
  import('./components/PermissionsModal').then((m) => ({default: m.PermissionsModal}))
);
const WalkthroughModal = lazy(() =>
  import('./components/WalkthroughModal').then((m) => ({default: m.WalkthroughModal}))
);
const TabIntroModal = lazy(() => import('./components/TabIntroModal').then((m) => ({default: m.TabIntroModal})));

const ModuleLoading: React.FC = () => (
  <div role="status" className="flex items-center justify-center py-24 text-sm text-[#94A3B8]">
    <span className="h-4 w-4 mr-3 rounded-full border-2 border-[#D99B26] border-t-transparent animate-spin" />
    Loading module…
  </div>
);

const NAV_ITEMS: {
  id: ModuleTab;
  label: string;
  shortLabel: string;
  icon: React.FC<{className?: string}>;
}[] = [
  {id: 'today', label: 'Today', shortLabel: 'Today', icon: Sun},
  {id: 'talk', label: 'Talk', shortLabel: 'Talk', icon: MessageSquare},
  // Keeps internal id 'test_prep' so stored tab state carries over.
  {id: 'test_prep', label: 'OPI prep', shortLabel: 'OPI prep', icon: Mic},
  // The DLPT tab keeps the internal id 'brief' so stored tab state carries over.
  {id: 'brief', label: 'DLPT', shortLabel: 'DLPT', icon: FileText},
  {id: 'vocab', label: 'Vocab', shortLabel: 'Vocab', icon: Layers},
];

const sanitizeStoredConfig = sanitizeMissionConfig(DEFAULT_MISSION_CONFIG);
const sanitizeBool = (raw: unknown): boolean | undefined => (typeof raw === 'boolean' ? raw : undefined);

export default function App() {
  const [activeTab, setActiveTab] = useLocalStorage<ModuleTab>(
    'linguaforge_active_tab_v3',
    'today',
    sanitizeActiveTab,
    [],
    {syncAcrossTabs: false}
  );
  const [testPrepView, setTestPrepView] = useState<TestPrepView>('opi');
  const [opiCallActive, setOpiCallActive] = useState(false);
  const [missionSheetOpen, setMissionSheetOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [walkthroughOpen, setWalkthroughOpen] = useState(false);

  const isAutostart =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('autostart') === '1';

  const [dataSafetyAck, setDataSafetyAck] = useLocalStorage<boolean>('linguaforge_data_safety_v1', false, sanitizeBool);
  const [pwaPromptDismissed, setPwaPromptDismissed] = useLocalStorage<boolean>(
    PWA_INSTALL_DISMISSED_STORAGE_KEY,
    false,
    sanitizeBool
  );
  const pwa = usePWAInstall();
  const [seenTabs, setSeenTabs] = useLocalStorage<ModuleTab[]>('linguaforge_seen_tabs_v2', [], sanitizeSeenTabs, [
    'linguaforge_seen_tabs_v1',
  ]);
  const [tabIntroOpen, setTabIntroOpen] = useState<ModuleTab | null>(null);

  const {showDataSafetyNotice: showDataSafetyModal, allowTabIntros} = getStartupOverlays({dataSafetyAck, isAutostart});
  const showFirstVisitInstallPrompt =
    !missionSheetOpen &&
    !settingsOpen &&
    !permissionsOpen &&
    !installGuideOpen &&
    !walkthroughOpen &&
    !opiCallActive &&
    shouldShowFirstVisitInstallPrompt({
      isInstalled: pwa.isInstalled,
      dismissed: pwaPromptDismissed,
      isAutostart,
      dataSafetyAck,
      hasDeferredPrompt: pwa.isInstallable,
      isMobile: pwa.isMobile,
      isIOS: pwa.isIOS,
    });

  // Client error reports say which tab the user was on.
  useEffect(() => {
    setReportTab(settingsOpen ? 'settings' : activeTab);
  }, [activeTab, settingsOpen]);

  const [apiSavedCount, setApiSavedCount] = useState<number>(() => getApiSavedCount());

  useEffect(() => {
    const handleSaved = () => setApiSavedCount(getApiSavedCount());
    window.addEventListener(API_SAVED_EVENT, handleSaved);
    return () => window.removeEventListener(API_SAVED_EVENT, handleSaved);
  }, []);

  const scrollViewportToTop = () => {
    if (typeof window === 'undefined') return;
    window.scrollTo({top: 0, left: 0, behavior: 'auto'});
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  };

  useEffect(() => {
    scrollViewportToTop();
    const rafId = window.requestAnimationFrame(scrollViewportToTop);
    return () => window.cancelAnimationFrame(rafId);
  }, [activeTab, testPrepView]);

  const navigateToTab = (tab: ModuleTab, nextTestPrepView?: TestPrepView, nextVocabMode: VocabMode = 'due') => {
    if (tab === 'test_prep') {
      setTestPrepView(nextTestPrepView ?? 'opi');
    }
    if (tab === 'vocab') {
      setVocabInitialMode(nextVocabMode);
    } else {
      setVocabInitialMode('due');
    }
    setActiveTab(tab);
    scrollViewportToTop();
    if (allowTabIntros && !seenTabs.includes(tab)) {
      setTabIntroOpen(tab);
    }
  };

  const handleAcknowledgeDataSafety = () => {
    setDataSafetyAck(true);
  };

  const handleDismissTabIntro = (tab: ModuleTab) => {
    setTabIntroOpen(null);
    setSeenTabs((prev) => (prev.includes(tab) ? prev : [...prev, tab]));
    scrollViewportToTop();
    window.requestAnimationFrame(scrollViewportToTop);
  };

  const handleResetTabIntros = () => {
    setSeenTabs([]);
    setTabIntroOpen(activeTab);
  };

  // Not synced across tabs: a language change remounts the open module and would end a call in the other tab.
  const [config, setConfig] = useLocalStorage<MissionConfig>(
    'linguaforge_config_v1',
    DEFAULT_MISSION_CONFIG,
    sanitizeStoredConfig,
    [],
    {syncAcrossTabs: false}
  );

  // Every API request carries the Work focus setting (REVIEW H-3).
  useEffect(() => {
    setApiWorkFocus(config.workFocusEnabled);
  }, [config.workFocusEnabled]);
  // Brand-new installs start completely empty (no pre-seeded words or sample sessions).
  const [vocabItems, setVocabItems] = useLocalStorage<VocabItem[]>(
    VOCAB_STORAGE_KEY,
    [],
    sanitizeVocabItems,
    LEGACY_VOCAB_STORAGE_KEYS
  );
  const [sessions, setSessions] = useLocalStorage<OpiSession[]>('linguaforge_sessions_v1', [], sanitizeSessions);
  const [history, setHistory] = useLocalStorage<DrillHistoryEntry[]>('linguaforge_history_v1', [], sanitizeHistory);
  const [dlptResults, setDlptResults] = useLocalStorage<DlptDrillResult[]>(
    'linguaforge_dlpt_results_v1',
    [],
    sanitizeDlptResults
  );
  // Legacy gist hook kept for backward compatibility + Phase 8 unified append-only error log (60-day window)
  const [errorLog, setErrorLog] = useLocalStorage<ErrorLogEntry[]>(
    'linguaforge_error_log_v1',
    [],
    sanitizeErrorLogEntries
  );
  const [errorEvents, setErrorEvents] = useLocalStorage<ErrorEvent[]>(
    'linguaforge_error_events_v1',
    [],
    sanitizeErrorEvents
  );
  const [chatThreads, setChatThreads] = useLocalStorage<FreeChatThread[]>(
    'linguaforge_chat_threads_v2',
    [],
    sanitizeChatThreads,
    ['linguaforge_chat_threads_v1']
  );
  const [todayPlanCompletion, setTodayPlanCompletion] = useLocalStorage<TodayPlanCompletionStore>(
    'linguaforge_today_plan_done_v1',
    {},
    sanitizeTodayPlanCompletion
  );
  const [vocabReminderPrefs, setVocabReminderPrefs] = useLocalStorage<VocabReminderPrefs>(
    VOCAB_REMINDER_STORAGE_KEY,
    DEFAULT_VOCAB_REMINDER_PREFS,
    sanitizeVocabReminderPrefs
  );
  const [reminderNowMs, setReminderNowMs] = useState<number>(() => Date.now());
  const [dismissedToastByLang, setDismissedToastByLang] = useState<Partial<Record<TargetLanguage, boolean>>>({});
  const [browserPermission, setBrowserPermission] = useState(() => getBrowserNotificationPermission());
  const [vocabInitialMode, setVocabInitialMode] = useState<VocabMode>('due');
  const [selectedSessionId, setSelectedSessionId] = useState<string>(() => sessions[0]?.id ?? '');
  const [activeBriefStory, setActiveBriefStory] = useState<BriefItem | null>(null);
  const [requestedRoleplayLevel, setRequestedRoleplayLevel] = useState<RoleplayLevelRequest | null>(null);
  const [workTalkRequest, setWorkTalkRequest] = useState<TalkWorkRequest | null>(null);
  const [storageStatusNotice, setStorageStatusNotice] = useState<string | null>(null);
  // A change that could not be saved on this device (storage full or blocked). It stays on screen until dismissed.
  const [storageWriteFailed, setStorageWriteFailed] = useState(false);
  useEffect(() => {
    const handleWriteFailed = () => setStorageWriteFailed(true);
    window.addEventListener(STORAGE_WRITE_FAILED_EVENT, handleWriteFailed);
    return () => window.removeEventListener(STORAGE_WRITE_FAILED_EVENT, handleWriteFailed);
  }, []);
  const [activePlanReturn, setActivePlanReturn] = useState<{
    step: TodayPlanStepId;
    dateKey: string;
    label: string;
  } | null>(null);

  const handleMarkPlanStepDone = useCallback(
    (step: TodayPlanStepId, dateKey: string) => {
      const key = getPlanCompletionKey(config.language, dateKey);
      setTodayPlanCompletion((prev) => ({
        ...prev,
        [key]: {
          ...prev[key],
          [step]: true,
        },
      }));
    },
    [config.language, setTodayPlanCompletion]
  );

  const handleLaunchSpeakingPlanStep = useCallback(
    (item: TodayPlanSpeakingItem, dateKey: string) => {
      setActivePlanReturn({step: 'speaking', dateKey, label: item.title});
      if (item.kind === 'opi_brief_back' && item.briefItem) {
        setActiveBriefStory(item.briefItem);
        setTestPrepView('opi');
        navigateToTab('test_prep', 'opi');
        return;
      }
      if (item.kind === 'roleplay') {
        setRequestedRoleplayLevel({level: item.probeLevel ?? 2, token: Date.now()});
        setTestPrepView('roleplay');
        navigateToTab('test_prep', 'roleplay');
        return;
      }
      if (item.kind === 'talk_work') {
        setWorkTalkRequest({domain: item.workDomain ?? config.domain, token: Date.now()});
        navigateToTab('talk');
      }
    },
    [config.domain]
  );

  const handleCompleteActivePlanReturn = useCallback(() => {
    if (activePlanReturn) {
      handleMarkPlanStepDone(activePlanReturn.step, activePlanReturn.dateKey);
      setActivePlanReturn(null);
    }
    navigateToTab('today');
  }, [activePlanReturn, handleMarkPlanStepDone]);

  const handleBriefItBack = useCallback((story: BriefItem) => {
    setActiveBriefStory(story);
    setTestPrepView('opi');
    navigateToTab('test_prep', 'opi');
  }, []);

  const updateConfig = (patch: Partial<MissionConfig>) => {
    setConfig((prev) => ({...prev, ...patch}));
  };

  const handleSaveVocab = (item: Omit<VocabItem, 'id' | 'createdAt' | 'mastery' | 'reviewCount'>) => {
    setVocabItems((prev) => {
      const exists = prev.some((v) => v.language === item.language && v.term.toLowerCase() === item.term.toLowerCase());
      if (exists) return prev;
      const nowMs = Date.now();
      const newEntry: VocabItem = {
        ...item,
        id: createId('v'),
        createdAt: new Date(nowMs).toISOString(),
        mastery: 'new',
        reviewCount: 0,
        fsrs: createInitialVocabFsrs(nowMs),
      };
      return [newEntry, ...prev];
    });
  };

  const [persistState, setPersistState] = useLocalStorage<StoragePersistState>(
    STORAGE_PERSIST_STORAGE_KEY,
    {},
    sanitizeStoragePersistState
  );
  const hasRealData = useMemo(
    () => hasRealLearnerData({vocabItems, sessions, history, dlptResults, chatThreads}),
    [vocabItems, sessions, history, dlptResults, chatThreads]
  );
  const persistAskInFlightRef = useRef(false);
  // Ask the browser to keep the data once, when there is first something worth keeping (REVIEW-2026-12-05 H-2).
  // Whatever it answers is fine: a "no" is recorded quietly and the app works exactly the same.
  useEffect(() => {
    if (persistAskInFlightRef.current || !shouldRequestPersistence(persistState, hasRealData)) return;
    persistAskInFlightRef.current = true;
    void askBrowserToKeepData(typeof navigator === 'undefined' ? undefined : navigator.storage).then((result) => {
      setPersistState((prev) => ({...prev, askedAt: new Date().toISOString(), result}));
    });
  }, [persistState, hasRealData, setPersistState]);
  const showIosHomeScreenTip =
    !opiCallActive &&
    !showFirstVisitInstallPrompt &&
    shouldShowIosHomeScreenTip({
      isIOSSafari: pwa.isIOSSafari,
      isInstalled: pwa.isInstalled,
      hasRealData,
      state: persistState,
    });
  const dismissIosHomeScreenTip = () =>
    setPersistState((prev) => ({...prev, iosTipDismissedAt: new Date().toISOString()}));

  const [backupStatus, setBackupStatus] = useLocalStorage<BackupStatus>(
    BACKUP_STATUS_STORAGE_KEY,
    {},
    sanitizeBackupStatus
  );
  // Read once per launch: the reminder and the "last backup" wording need day precision, not a ticking clock.
  const [launchNowMs] = useState(() => Date.now());
  const oldestOwnDataAt = useMemo(
    () => oldestOwnRecordAt({vocabItems, sessions, history, dlptResults, chatThreads}),
    [vocabItems, sessions, history, dlptResults, chatThreads]
  );
  const lastBackupLabel = formatLastBackup(backupStatus.lastBackupAt, launchNowMs);
  const showBackupReminder = shouldShowBackupReminder({
    nowMs: launchNowMs,
    status: backupStatus,
    oldestOwnDataAt,
  });

  const [deletedVocab, setDeletedVocab] = useState<DeletedVocab | null>(null);

  const handleDeleteVocab = (id: string) => {
    const {removed} = deleteVocabWithUndo(vocabItems, id);
    setVocabItems((prev) => deleteVocabWithUndo(prev, id).items);
    if (removed) setDeletedVocab(removed);
  };

  const handleUndoDeleteVocab = () => {
    if (!deletedVocab) return;
    setVocabItems((prev) => restoreDeletedVocab(prev, deletedVocab));
    setDeletedVocab(null);
  };

  const handleReviewVocabFsrs = useCallback(
    (id: string, rating: VocabFsrsRating) => {
      const nowMs = Date.now();
      // ts-fsrs is loaded on first review instead of in the startup bundle (REVIEW M-7).
      void loadVocabReviewer().then((review) =>
        setVocabItems((prev) => prev.map((v) => (v.id === id ? review(v, rating, nowMs) : v)))
      );
    },
    [setVocabItems]
  );

  const handleUpdateMastery = (id: string, mastery: VocabItem['mastery']) => {
    handleReviewVocabFsrs(id, legacyMasteryToFsrsRating(mastery));
  };

  const handleLogHistory = (entry: DrillHistoryEntry) => {
    setHistory((prev) => [entry, ...prev].slice(0, 60));
  };

  const handleSaveDlptResult = (result: DlptDrillResult) => {
    setDlptResults((prev) => [result, ...prev].slice(0, 60));
  };

  const handleRecordErrorLog: RecordErrorLogFn = useCallback(
    (entries) => {
      if (entries.length === 0) return;
      const now = new Date().toISOString();
      const stamped: ErrorLogEntry[] = entries.map((entry) => ({
        ...entry,
        id: createId('errlog'),
        createdAt: now,
      }));
      setErrorLog((prev) => [...stamped, ...prev].slice(0, 200));
    },
    [setErrorLog]
  );

  const handleAppendErrorEvents: AppendErrorEventsFn = useCallback(
    (incomingAll) => {
      // Practice on a sample session never reaches the error log or recurring patterns.
      const incoming = withoutSampleErrorEvents(incomingAll);
      if (incoming.length === 0) return;
      const nowIso = new Date().toISOString();
      const stamped: ErrorEvent[] = incoming.map((ev) => ({
        ...ev,
        id: createId('err'),
        at: ev.at ?? nowIso,
      }));
      setErrorEvents((prev) => appendErrorEventsToStore(prev, stamped));
    },
    [setErrorEvents]
  );

  const handleCompleteOpiSession = (session: OpiSession) => {
    setSessions((prev) => [session, ...prev].slice(0, 25));
    setSelectedSessionId(session.id);
    const isRoleplay = session.type === 'roleplay';
    handleLogHistory({
      id: createId(isRoleplay ? 'hist-rp' : 'hist-opi'),
      module: isRoleplay ? 'roleplay' : 'opi',
      language: session.language,
      dialect: session.dialect,
      domain: session.domain ?? 'general_policy',
      completedAt: session.startedAt,
      summary: isRoleplay
        ? `Role-play Level ${session.roleplayScenario?.level ?? session.focusLevel ?? 2} (${session.messages.length} turns)`
        : `Live OPI Session (${session.messages.length} turns)`,
      scoreLabel: 'Ready for Debrief',
    });
    if (activePlanReturn?.step === 'speaking') {
      handleMarkPlanStepDone('speaking', activePlanReturn.dateKey);
      setActivePlanReturn(null);
      navigateToTab('today');
      return;
    }
    // Automatically open Debrief inside Test prep when an OPI or Role-play session finishes
    navigateToTab('test_prep', 'debrief');
  };

  const handleSaveMonologueSession = (session: OpiSession) => {
    setSessions((prev) => [session, ...prev].slice(0, 25));
    setSelectedSessionId(session.id);
  };

  const handleSaveDebrief = (sessionId: string, report: DebriefReport) => {
    setSessions((prev) => prev.map((s) => (s.id === sessionId ? {...s, debrief: report} : s)));
  };

  const handleSaveRoleplayDebrief = (sessionId: string, rpDebrief: RoleplayDebriefResult) => {
    setSessions((prev) => prev.map((s) => (s.id === sessionId ? {...s, roleplayDebrief: rpDebrief} : s)));
  };

  const handleSaveRedo = (sessionId: string, record: OpiRedoRecord) => {
    setSessions((prev) => prev.map((s) => (s.id === sessionId ? {...s, redoRecord: record} : s)));
  };

  const handleResetAllData = () => {
    wipeAllAppMemory({preserveDataSafetyAck: true});
    setConfig(DEFAULT_MISSION_CONFIG);
    setVocabItems([]);
    setSessions([]);
    setHistory([]);
    setDlptResults([]);
    setErrorLog([]);
    setErrorEvents([]);
    setTodayPlanCompletion({});
    setVocabReminderPrefs(DEFAULT_VOCAB_REMINDER_PREFS);
    setDismissedToastByLang({});
    setActiveBriefStory(null);
    setRequestedRoleplayLevel(null);
    setWorkTalkRequest(null);
    setActivePlanReturn(null);
    setChatThreads([]);
    setSeenTabs([]);
    setSelectedSessionId('');
    setActiveTab('today');
    setSettingsOpen(false);
    setStorageStatusNotice('All app memory wiped — starting fresh with 0 saved words and sessions.');
  };

  const handleLoadSampleData = async () => {
    const sample = await buildSampleData();
    const next = addSampleData({vocabItems, sessions, errorEvents}, sample);
    setVocabItems(next.vocabItems);
    setSessions(next.sessions);
    setSettingsOpen(false);
    setStorageStatusNotice(
      'Sample data loaded: example words and an example OPI session, marked as samples. They never count toward your ILR profile or error log.'
    );
  };

  const handleRemoveSampleData = () => {
    const next = removeSampleData({vocabItems, sessions, errorEvents});
    setVocabItems(next.vocabItems);
    setSessions(next.sessions);
    setErrorEvents(next.errorEvents);
    setSelectedSessionId((prev) => (isSampleId(prev) ? (next.sessions[0]?.id ?? '') : prev));
    setSettingsOpen(false);
    setStorageStatusNotice('Sample data removed. Your own words and sessions were not changed.');
  };

  const handleExportBackup = () => {
    const payload = createAppBackup({
      config,
      vocabItems,
      sessions,
      history,
      dlptResults,
      errorLog,
      errorEvents,
      chatThreads,
      todayPlanCompletion,
      vocabReminderPrefs,
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], {type: 'application/json;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = formatBackupFilename();
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    setBackupStatus((prev) => recordBackupDownloaded(prev, Date.now()));
    setStorageStatusNotice('Backup file downloaded to your device.');
  };

  const handleRestoreBackup = (incoming: AppBackupData, mode: 'replace' | 'merge') => {
    const current: AppBackupData = {
      config,
      vocabItems,
      sessions,
      history,
      dlptResults,
      errorLog,
      errorEvents,
      chatThreads,
      todayPlanCompletion,
      vocabReminderPrefs,
    };
    const next = mode === 'replace' ? incoming : mergeAppBackupData(current, incoming);
    if (mode === 'replace') {
      // The backup has no tab tips, install-prompt or DLPT choices: keep this device's, or they would all come back.
      wipeAllAppMemory({preserveDataSafetyAck: true, preserveDevicePreferences: true});
    }
    setConfig(next.config);
    setVocabItems(next.vocabItems);
    setSessions(next.sessions);
    setHistory(next.history);
    setDlptResults(next.dlptResults);
    setErrorLog(next.errorLog);
    setErrorEvents(next.errorEvents);
    setChatThreads(next.chatThreads);
    setTodayPlanCompletion(next.todayPlanCompletion);
    setVocabReminderPrefs(next.vocabReminderPrefs);
    setDismissedToastByLang({});
    setActiveBriefStory(null);
    setRequestedRoleplayLevel(null);
    setWorkTalkRequest(null);
    setActivePlanReturn(null);
    setSelectedSessionId(next.sessions[0]?.id ?? '');
    setActiveTab('today');
    setSettingsOpen(false);
    setStorageStatusNotice(
      `Backup ${mode === 'replace' ? 'restored' : 'merged'} — ${next.vocabItems.length} saved ${
        next.vocabItems.length === 1 ? 'word' : 'words'
      } and ${next.sessions.length} ${next.sessions.length === 1 ? 'session' : 'sessions'} loaded.`
    );
  };

  // Keep overdue FSRS clock current every minute and whenever the user returns to the tab.
  useEffect(() => {
    const refreshClock = () => {
      setReminderNowMs(Date.now());
      setBrowserPermission(getBrowserNotificationPermission());
    };
    const intervalId = window.setInterval(refreshClock, 60_000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') refreshClock();
    };
    window.addEventListener('focus', refreshClock);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', refreshClock);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const overdueVocabSummary = useMemo(
    () => getOverdueVocabSummary(vocabItems, config.language, reminderNowMs),
    [vocabItems, config.language, reminderNowMs]
  );

  const notificationInFlightRef = useRef(false);
  const openVocabRecallFromReminder = useCallback(() => {
    setDismissedToastByLang((prev) => ({...prev, [config.language]: true}));
    setVocabInitialMode('recall');
    setActiveTab('vocab');
  }, [config.language, setActiveTab, setDismissedToastByLang, setVocabInitialMode]);

  // A tap on a reminder is handled by the service worker: it messages an open window, or opens /?open=vocab-recall.
  useEffect(() => listenForNotificationClicks(openVocabRecallFromReminder), [openVocabRecallFromReminder]);
  const launchOpenHandledRef = useRef(false);
  useEffect(() => {
    if (launchOpenHandledRef.current) return;
    launchOpenHandledRef.current = true;
    const params = new URLSearchParams(window.location.search);
    if (params.get(NOTIFICATION_OPEN_PARAM) !== NOTIFICATION_OPEN_VOCAB_RECALL) return;
    params.delete(NOTIFICATION_OPEN_PARAM);
    const query = params.toString();
    window.history.replaceState(
      null,
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
    );
    openVocabRecallFromReminder();
  }, [openVocabRecallFromReminder]);

  // Dispatch optional native Browser Notification when enabled, granted, and overdue items exist.
  useEffect(() => {
    if (
      showDataSafetyModal ||
      !shouldFireBrowserVocabNotification(vocabReminderPrefs, overdueVocabSummary, reminderNowMs)
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      // One reminder in flight at a time: the effect can re-run before the service worker answers.
      if (notificationInFlightRef.current) return;
      notificationInFlightRef.current = true;
      const payload = buildBrowserNotificationPayload(overdueVocabSummary, LANGUAGE_LABELS[config.language]);
      void dispatchBrowserNotification({...payload, onClick: openVocabRecallFromReminder})
        .then((sent) => {
          if (sent) {
            setVocabReminderPrefs((prev) => recordBrowserVocabNotification(prev, overdueVocabSummary, reminderNowMs));
          }
        })
        .finally(() => {
          notificationInFlightRef.current = false;
        });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [
    showDataSafetyModal,
    vocabReminderPrefs,
    overdueVocabSummary,
    reminderNowMs,
    config.language,
    setVocabReminderPrefs,
    openVocabRecallFromReminder,
  ]);

  const handleToggleInAppReminder = () => {
    setVocabReminderPrefs((prev) => ({...prev, inAppToastEnabled: !prev.inAppToastEnabled}));
  };

  const handleToggleBrowserNotifications = async () => {
    if (vocabReminderPrefs.browserNotificationsEnabled) {
      setVocabReminderPrefs((prev) => ({...prev, browserNotificationsEnabled: false}));
      return;
    }
    const permission = await requestBrowserNotificationPermission();
    setBrowserPermission(permission);
    if (permission === 'granted') {
      setVocabReminderPrefs((prev) => ({...prev, browserNotificationsEnabled: true}));
      if (overdueVocabSummary.overdueCount > 0) {
        const payload = buildBrowserNotificationPayload(overdueVocabSummary, LANGUAGE_LABELS[config.language]);
        const sent = await dispatchBrowserNotification({...payload, onClick: openVocabRecallFromReminder});
        if (sent) {
          setVocabReminderPrefs((prev) => recordBrowserVocabNotification(prev, overdueVocabSummary, Date.now()));
        }
      }
    }
  };

  const handleSnoozeVocabToast = () => {
    setVocabReminderPrefs((prev) => snoozeVocabReminder(prev, config.language, DEFAULT_REMINDER_SNOOZE_MS, Date.now()));
  };

  const handleDismissVocabToast = () => {
    setDismissedToastByLang((prev) => ({...prev, [config.language]: true}));
  };

  const handleClearReminderSnooze = () => {
    setVocabReminderPrefs((prev) => clearVocabReminderSnooze(prev, config.language));
    setDismissedToastByLang((prev) => ({...prev, [config.language]: false}));
  };

  const isReminderSnoozed = isVocabReminderSnoozed(vocabReminderPrefs, config.language, reminderNowMs);
  const showVocabReminderToast =
    vocabReminderPrefs.inAppToastEnabled &&
    overdueVocabSummary.overdueCount > 0 &&
    !isReminderSnoozed &&
    !dismissedToastByLang[config.language] &&
    activeTab !== 'vocab' &&
    !opiCallActive &&
    !showDataSafetyModal &&
    !tabIntroOpen &&
    !settingsOpen &&
    !permissionsOpen &&
    !installGuideOpen &&
    !missionSheetOpen &&
    !walkthroughOpen;

  const todayCompletionKey = getPlanCompletionKey(config.language, getLocalDateKey());
  const todayDayCompletion = todayPlanCompletion[todayCompletionKey] ?? {};

  const dialectInfo = getDialectInfo(config.language, config.dialect);
  const domainInfo = getDomainInfo(config.domain);
  const activeLanguageVocabCount = filterItemsByLanguage(vocabItems, config.language).length;
  const activeLanguageSessionCount = filterItemsByLanguage(sessions, config.language).length;

  return (
    <div className="min-h-dvh bg-[#0B1117] text-[#E6EDF3] flex flex-col md:flex-row">
      {/* Desktop Left Sidebar Navigation (256px) */}
      <aside className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 border-r border-[#23303E] bg-[#0E151D] z-30">
        <div className="h-16 px-5 flex items-center border-b border-[#23303E]">
          <span className="font-display text-lg font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap">
            LinguaForge ILR
          </span>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1 overflow-y-auto" aria-label="Primary modules">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigateToTab(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 min-h-[44px] rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active ? 'bg-[#192533] text-[#F8FAFC]' : 'text-[#94A3B8] hover:text-[#E6EDF3] hover:bg-[#131C26]'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#D99B26]' : 'text-[#7D8FA3]'}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'vocab' && (
                  <span className="font-mono text-xs text-[#7D8FA3] tabular-nums">{activeLanguageVocabCount}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#23303E] space-y-2.5">
          <PWAInstallButton />
          <button
            type="button"
            data-testid="sidebar-permissions-btn"
            onClick={() => setPermissionsOpen(true)}
            className="w-full flex items-center gap-2.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-sm font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors whitespace-nowrap"
          >
            <ShieldCheck className="w-4 h-4 text-[#7DD3FC]" />
            <span>Device Permissions</span>
          </button>
          <button
            type="button"
            onClick={() => setWalkthroughOpen(true)}
            className="w-full flex items-center gap-2.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-sm font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors whitespace-nowrap"
          >
            <HelpCircle className="w-4 h-4 text-[#D99B26]" />
            <span>Guided Tour</span>
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="w-full flex items-center gap-2.5 px-3.5 py-2.5 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-sm font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors whitespace-nowrap"
          >
            <Settings className="w-4 h-4 text-[#94A3B8]" />
            <span>Mission Settings</span>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 md:pl-64 flex flex-col min-w-0">
        {/* Compact Mobile Top Bar (below Dynamic Island / status bar safe area + Pro Max top corner clearance) */}
        <header className="md:hidden sticky top-0 z-30 pt-header-safe border-b border-[#23303E] bg-[#0E151D]/95 backdrop-blur-md">
          <div className="min-h-[54px] py-1.5 px-safe-4 flex items-center justify-between gap-2.5">
            <span className="min-w-0 truncate font-display text-base font-bold tracking-tight text-[#F8FAFC]">
              LinguaForge ILR
            </span>

            <div className="flex items-center gap-1.5 shrink-0">
              <PWAInstallButton compact />

              <button
                type="button"
                onClick={() => setTabIntroOpen(activeTab)}
                aria-label="About this tab"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#23303E] bg-[#111922] text-[#D99B26]"
              >
                <HelpCircle className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                aria-label="Open mission settings"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg border border-[#23303E] bg-[#111922] text-[#CBD5E1]"
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        {/* Single Mission Chip Row below header */}
        <div className="border-b border-[#23303E] bg-[#0D141C] px-safe-4 sm:px-6 lg:px-8 py-2">
          <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
            <button
              type="button"
              data-testid="mission-chip"
              onClick={() => setMissionSheetOpen(true)}
              // Visible text first, so the accessible name contains what sighted users see (WCAG 2.5.3).
              aria-label={`${config.language.toUpperCase()} ${dialectInfo.short}${
                config.workFocusEnabled ? ` · ${domainInfo.shortLabel}` : ''
              } — change mission context`}
              className="inline-flex items-center gap-2 min-h-[44px] max-w-full px-3 rounded-lg border border-[#23303E] bg-[#111922] hover:border-[#D99B26]/60 text-left transition-colors"
            >
              <span className="px-1.5 py-0.5 rounded bg-[#D99B26] text-[#0B1117] font-mono text-[11px] font-bold shrink-0">
                {config.language.toUpperCase()}
              </span>{' '}
              <span className="text-xs sm:text-sm font-medium text-[#E6EDF3] truncate">
                {dialectInfo.short}
                {/* Domain is work content: shown only with Work focus ON (REVIEW H-3). */}
                {config.workFocusEnabled && (
                  <>
                    {' '}
                    <span aria-hidden="true" className="text-[#7D8FA3] mx-0.5">
                      ·
                    </span>{' '}
                    {domainInfo.shortLabel}
                  </>
                )}
              </span>
              <ChevronDown className="w-4 h-4 text-[#94A3B8] shrink-0" />
            </button>

            <div className="flex items-center gap-3 shrink-0">
              <div className="hidden lg:flex items-center gap-2 text-xs text-[#7D8FA3] shrink-0">
                <span>ILR 2 → 2+/3 Practice</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {activeLanguageSessionCount} {activeLanguageSessionCount === 1 ? 'session' : 'sessions'}
                </span>
              </div>
              <button
                type="button"
                data-testid="open-permissions-btn"
                onClick={() => setPermissionsOpen(true)}
                aria-label="Open device and iPhone permissions"
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#7DD3FC]/60 transition-colors whitespace-nowrap shrink-0"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#7DD3FC] shrink-0" aria-hidden="true" />
                <span>Permissions</span>
              </button>
            </div>
          </div>
        </div>

        {/* Main Content Viewport */}
        <main className="flex-1 px-safe-4 sm:px-6 lg:px-8 py-5 sm:py-6 pb-mobile-shell md:pb-10">
          <div className="max-w-6xl mx-auto">
            {storageWriteFailed && (
              <div
                role="alert"
                data-testid="storage-write-failed-banner"
                className="mb-4 rounded-xl border border-red-500/45 bg-red-950/25 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-red-200"
              >
                <span className="min-w-0 flex-1">
                  Your latest changes could not be saved on this device: its storage is full or blocked, so they will be
                  lost when the app closes. Download a backup now, then free some space on the device.
                </span>
                <span className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleExportBackup}
                    className="min-h-[52px] px-3 rounded-lg bg-[#D99B26] text-xs font-semibold text-[#0B1117] hover:bg-[#E5AE42]"
                  >
                    Download backup
                  </button>
                  <button
                    type="button"
                    onClick={() => setStorageWriteFailed(false)}
                    className="min-h-[52px] px-3 rounded-lg border border-red-500/35 bg-[#0B1117] text-xs font-medium text-red-200 hover:text-white"
                  >
                    Dismiss
                  </button>
                </span>
              </div>
            )}
            {storageStatusNotice && (
              <div
                role="status"
                data-testid="memory-wiped-banner"
                className="mb-4 rounded-xl border border-emerald-500/40 bg-emerald-950/25 px-4 py-3 flex items-center justify-between gap-3 text-xs text-emerald-200"
              >
                <span>{storageStatusNotice}</span>
                <button
                  type="button"
                  onClick={() => setStorageStatusNotice(null)}
                  className="min-h-[44px] px-3 rounded-lg border border-emerald-500/35 bg-[#0B1117] text-xs font-medium text-emerald-200 hover:text-white shrink-0"
                >
                  Dismiss
                </button>
              </div>
            )}
            {showVocabReminderToast && (
              <VocabReminderToast
                summary={overdueVocabSummary}
                onReviewNow={() => {
                  setDismissedToastByLang((prev) => ({...prev, [config.language]: true}));
                  navigateToTab('vocab', undefined, 'recall');
                }}
                onSnooze={handleSnoozeVocabToast}
                onDismiss={handleDismissVocabToast}
                canPromptBrowserNotifications={
                  browserPermission === 'default' && !vocabReminderPrefs.browserNotificationsEnabled
                }
                onEnableBrowserNotifications={() => void handleToggleBrowserNotifications()}
              />
            )}
            {showIosHomeScreenTip && (
              <IosHomeScreenTip
                onShowHow={() => {
                  dismissIosHomeScreenTip();
                  setInstallGuideOpen(true);
                }}
                onDismiss={dismissIosHomeScreenTip}
              />
            )}
            {showBackupReminder &&
              activeTab === 'today' &&
              !opiCallActive &&
              !storageWriteFailed &&
              !showIosHomeScreenTip && (
                <BackupReminderCard
                  lastBackupLabel={lastBackupLabel}
                  onBackup={handleExportBackup}
                  onSnooze={() => setBackupStatus((prev) => snoozeBackupReminder(prev, Date.now()))}
                />
              )}
            {deletedVocab && activeTab === 'vocab' && (
              <VocabUndoToast
                key={deletedVocab.item.id}
                term={deletedVocab.item.term}
                onUndo={handleUndoDeleteVocab}
                onExpire={() => setDeletedVocab(null)}
              />
            )}
            {activePlanReturn && activeTab !== 'today' && !opiCallActive && (
              <div
                data-testid="active-plan-return-bar"
                className="mb-4 rounded-xl border border-[#D99B26]/55 bg-[#D99B26]/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
              >
                <div className="flex items-center gap-2 min-w-0 text-xs">
                  <span className="font-mono font-semibold text-[#F3C669] shrink-0">Today&apos;s plan · 3/3</span>
                  <span className="text-[#CBD5E1] truncate">{activePlanReturn.label}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => navigateToTab('today')}
                    className="inline-flex items-center gap-1 min-h-[44px] px-2.5 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white transition-colors"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Today</span>
                  </button>
                  <button
                    type="button"
                    data-testid="complete-plan-step-return-btn"
                    onClick={handleCompleteActivePlanReturn}
                    className="inline-flex items-center gap-1.5 min-h-[52px] px-3 rounded-lg bg-[#D99B26] text-[#0B1117] text-xs font-semibold hover:bg-[#E5AE42] transition-colors"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Mark done &amp; return</span>
                  </button>
                </div>
              </div>
            )}

            {/* Keyed by language: switching language remounts the module, which resets its session state
                (modules rely on this instead of their own reset logic). */}
            <ErrorBoundary key={`${activeTab}-${config.language}`} scopeLabel="Active Module">
              <Suspense fallback={<ModuleLoading />}>
                {activeTab === 'today' && (
                  <TodayModule
                    config={config}
                    vocabItems={vocabItems}
                    sessions={sessions}
                    dlptResults={dlptResults}
                    errorEvents={errorEvents}
                    dayCompletion={todayDayCompletion}
                    onMarkPlanStepDone={handleMarkPlanStepDone}
                    onReviewVocabFsrs={handleReviewVocabFsrs}
                    onSaveVocab={handleSaveVocab}
                    onLogHistory={handleLogHistory}
                    onSaveDlptResult={handleSaveDlptResult}
                    onAppendErrorEvents={handleAppendErrorEvents}
                    onBriefItBack={handleBriefItBack}
                    onLaunchSpeakingPlanStep={handleLaunchSpeakingPlanStep}
                    onNavigateTab={navigateToTab}
                    onOpenSettings={() => setSettingsOpen(true)}
                  />
                )}

                {activeTab === 'talk' && (
                  <FreeChatModule
                    config={config}
                    threads={chatThreads}
                    vocabItems={vocabItems}
                    workTalkRequest={workTalkRequest}
                    onConsumeWorkTalkRequest={() => setWorkTalkRequest(null)}
                    onWrapUpComplete={() => {
                      if (activePlanReturn?.step === 'speaking') {
                        handleMarkPlanStepDone('speaking', activePlanReturn.dateKey);
                      }
                    }}
                    onUpdateThreads={setChatThreads}
                    onUpdateConfig={updateConfig}
                    onSaveVocab={handleSaveVocab}
                    onAppendErrorEvents={handleAppendErrorEvents}
                    onNavigateTab={navigateToTab}
                    onOpenTabHelp={() => setTabIntroOpen('talk')}
                    onOpenPermissions={() => setPermissionsOpen(true)}
                  />
                )}

                {activeTab === 'test_prep' && (
                  <TestPrepModule
                    config={config}
                    vocabItems={vocabItems}
                    sessions={sessions}
                    selectedSessionId={selectedSessionId}
                    activeView={testPrepView}
                    briefStory={activeBriefStory}
                    requestedRoleplayLevel={requestedRoleplayLevel}
                    onConsumeRoleplayLevel={() => setRequestedRoleplayLevel(null)}
                    onChangeView={setTestPrepView}
                    onSelectSession={setSelectedSessionId}
                    onCallActiveChange={setOpiCallActive}
                    onSaveVocab={handleSaveVocab}
                    onCompleteOpiSession={handleCompleteOpiSession}
                    onSaveMonologueSession={handleSaveMonologueSession}
                    onSaveDebrief={handleSaveDebrief}
                    onSaveRoleplayDebrief={handleSaveRoleplayDebrief}
                    onSaveRedo={handleSaveRedo}
                    onLogHistory={handleLogHistory}
                    onAppendErrorEvents={handleAppendErrorEvents}
                    onUpdateConfig={updateConfig}
                    onOpenPermissions={() => setPermissionsOpen(true)}
                  />
                )}

                {activeTab === 'brief' && (
                  <DlptModule
                    config={config}
                    vocabItems={vocabItems}
                    dlptResults={dlptResults}
                    onSaveVocab={handleSaveVocab}
                    onLogHistory={handleLogHistory}
                    onSaveDlptResult={handleSaveDlptResult}
                    onRecordErrorLog={handleRecordErrorLog}
                    onAppendErrorEvents={handleAppendErrorEvents}
                    onBriefItBack={handleBriefItBack}
                  />
                )}

                {activeTab === 'vocab' && (
                  <VocabModule
                    config={config}
                    items={vocabItems}
                    initialMode={vocabInitialMode}
                    onAddVocab={handleSaveVocab}
                    onDeleteVocab={handleDeleteVocab}
                    onUpdateMastery={handleUpdateMastery}
                    onReviewVocabFsrs={handleReviewVocabFsrs}
                    onLogHistory={handleLogHistory}
                  />
                )}
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>
      </div>

      {/* Mobile Fixed Bottom Tab Bar (hidden during active full-screen OPI calls) */}
      {!opiCallActive && (
        <nav
          aria-label="Mobile navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-[#23303E] bg-[#0E151D]/95 backdrop-blur-md pb-safe pl-[var(--safe-left)] pr-[var(--safe-right)]"
        >
          <div className="grid grid-cols-5 h-[60px] items-center">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => navigateToTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`flex flex-col items-center justify-center gap-1 h-full py-1.5 transition-colors ${
                    active ? 'text-[#D99B26]' : 'text-[#8B9BB0]'
                  }`}
                >
                  <Icon className="w-[18px] h-[18px] shrink-0" />
                  <span className="text-[10px] font-medium leading-tight whitespace-nowrap">{item.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      <Suspense fallback={null}>
        {missionSheetOpen && (
          <MissionSheet open onClose={() => setMissionSheetOpen(false)} config={config} onUpdateConfig={updateConfig} />
        )}
        {showDataSafetyModal && <DataSafetyModal open onAcknowledge={handleAcknowledgeDataSafety} />}
        {(showFirstVisitInstallPrompt || installGuideOpen) && (
          <PWAInstallDialog
            open
            installMode={pwa.installMode}
            isFirstVisit={showFirstVisitInstallPrompt && !installGuideOpen}
            onInstall={pwa.install}
            onOpenPermissions={() => {
              if (showFirstVisitInstallPrompt) setPwaPromptDismissed(true);
              setInstallGuideOpen(false);
              setPermissionsOpen(true);
            }}
            onClose={() => {
              if (showFirstVisitInstallPrompt) setPwaPromptDismissed(true);
              setInstallGuideOpen(false);
            }}
          />
        )}
        {permissionsOpen && (
          <PermissionsModal
            open
            onClose={() => {
              setPermissionsOpen(false);
              setBrowserPermission(getBrowserNotificationPermission());
            }}
            onPermissionsUpdated={() => setBrowserPermission(getBrowserNotificationPermission())}
            onOpenInstallGuide={() => setInstallGuideOpen(true)}
          />
        )}
        {settingsOpen && (
          <SettingsModal
            open
            onClose={() => setSettingsOpen(false)}
            config={config}
            onUpdateConfig={updateConfig}
            history={history}
            apiSavedCount={apiSavedCount}
            memoryCounts={{
              vocabCount: vocabItems.length,
              sessionCount: sessions.length,
              chatThreadCount: chatThreads.length,
              drillLogCount: history.length + dlptResults.length,
              errorCount: errorEvents.length,
            }}
            reminderPrefs={vocabReminderPrefs}
            overdueSummary={overdueVocabSummary}
            browserNotificationPermission={browserPermission}
            notificationSupport={getNotificationSupport()}
            isReminderSnoozed={isReminderSnoozed}
            onToggleInAppReminder={handleToggleInAppReminder}
            onToggleBrowserNotifications={() => void handleToggleBrowserNotifications()}
            onClearReminderSnooze={handleClearReminderSnooze}
            onOpenPermissions={() => {
              setSettingsOpen(false);
              setPermissionsOpen(true);
            }}
            onOpenWalkthrough={() => setWalkthroughOpen(true)}
            onResetTabIntros={handleResetTabIntros}
            hasSampleData={hasSampleData({vocabItems, sessions})}
            onLoadSampleData={() => void handleLoadSampleData()}
            onRemoveSampleData={handleRemoveSampleData}
            onExportBackup={handleExportBackup}
            lastBackupLabel={lastBackupLabel}
            onRestoreBackup={handleRestoreBackup}
            onResetAllData={handleResetAllData}
          />
        )}
        {!showDataSafetyModal && !showFirstVisitInstallPrompt && tabIntroOpen && (
          <TabIntroModal
            tab={tabIntroOpen}
            onDismiss={handleDismissTabIntro}
            onOpenFullTour={() => setWalkthroughOpen(true)}
          />
        )}
        {walkthroughOpen && (
          <WalkthroughModal
            open
            onClose={() => setWalkthroughOpen(false)}
            onNavigateTab={navigateToTab}
            apiSavedCount={apiSavedCount}
          />
        )}
      </Suspense>

      <OfflineIndicator />
    </div>
  );
}
