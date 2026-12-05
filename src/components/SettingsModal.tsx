import React, {useEffect, useRef, useState} from 'react';
import {
  Bell,
  BellOff,
  Calendar,
  Download,
  HelpCircle,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import type {
  DrillHistoryEntry,
  GeminiLiveVoice,
  IlrGoalLevel,
  LiveInputMode,
  LiveMicSensitivity,
  MilitaryDomain,
  MissionConfig,
  TargetLanguage,
} from '../types';
import {LIVE_VOICE_OPTIONS} from '../data/tutors';
import {
  BACKUP_TOO_LARGE_MESSAGE,
  MAX_BACKUP_BYTES,
  parseAppBackup,
  type AppBackupData,
  type AppBackupSummary,
} from '../utils/appBackup';
import type {BrowserNotificationPermissionState, NotificationSupport} from '../utils/browserNotifications';
import type {VocabOverdueSummary, VocabReminderPrefs} from '../utils/vocabReminders';
import {DATA_SAFETY_SHORT_NOTICE} from '../utils/classificationGuard';
import {
  DIALECTS_BY_LANGUAGE,
  filterItemsByLanguage,
  getDefaultDialect,
  getDialectInfo,
  LANGUAGE_LABELS,
  MILITARY_DOMAINS,
} from '../utils/ilrLogic';
import {
  LIVE_INPUT_MODE_OPTIONS,
  LIVE_MIC_SENSITIVITY_OPTIONS,
  normalizeLiveInputMode,
  normalizeLiveMicSensitivity,
} from '../utils/liveMicGate';
import {DEFAULT_ILR_GOALS, formatTestCountdown, getDaysUntilTest, ILR_GOAL_OPTIONS} from '../utils/todayPlan';
import {clearWordCacheOnly, getLocalCacheStats, WORD_CACHE_EVENT} from '../utils/localDictionary';
import {useSpeechSynthesis} from '../hooks/useSpeech';
import {PWAInstallButton} from './PWAControls';
import {Dialog} from './shared/Dialog';

export interface SettingsMemoryCounts {
  vocabCount: number;
  sessionCount: number;
  chatThreadCount: number;
  drillLogCount: number;
  errorCount: number;
}

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  config: MissionConfig;
  onUpdateConfig: (patch: Partial<MissionConfig>) => void;
  history: DrillHistoryEntry[];
  apiSavedCount: number;
  memoryCounts?: SettingsMemoryCounts;
  reminderPrefs?: VocabReminderPrefs;
  overdueSummary?: VocabOverdueSummary;
  browserNotificationPermission?: BrowserNotificationPermissionState;
  notificationSupport?: NotificationSupport;
  isReminderSnoozed?: boolean;
  onToggleInAppReminder?: () => void;
  onToggleBrowserNotifications?: () => void;
  onClearReminderSnooze?: () => void;
  onOpenPermissions?: () => void;
  onOpenWalkthrough: () => void;
  onResetTabIntros: () => void;
  /** True while sample words or sessions are loaded (Settings › Load sample data). */
  hasSampleData?: boolean;
  onLoadSampleData?: () => void;
  onRemoveSampleData?: () => void;
  onExportBackup: () => void;
  /** When a backup was last downloaded on this device ("3 days ago"), or null if never. */
  lastBackupLabel?: string | null;
  onRestoreBackup: (data: AppBackupData, mode: 'replace' | 'merge') => void;
  onResetAllData: () => void;
}

const countLabel = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  onClose,
  config,
  onUpdateConfig,
  history,
  apiSavedCount,
  memoryCounts,
  reminderPrefs,
  overdueSummary,
  browserNotificationPermission = 'unsupported',
  notificationSupport = 'unsupported',
  isReminderSnoozed = false,
  onToggleInAppReminder,
  onToggleBrowserNotifications,
  onClearReminderSnooze,
  onOpenPermissions,
  onOpenWalkthrough,
  onResetTabIntros,
  hasSampleData = false,
  onLoadSampleData,
  onRemoveSampleData,
  onExportBackup,
  lastBackupLabel = null,
  onRestoreBackup,
  onResetAllData,
}) => {
  const tts = useSpeechSynthesis();
  const [cacheStats, setCacheStats] = useState(() => getLocalCacheStats(config.language));
  const [confirmingWipe, setConfirmingWipe] = useState(false);
  // Replace erases everything on this device, so it asks once more, like Wipe (REVIEW-2026-12-05).
  const [confirmingReplace, setConfirmingReplace] = useState(false);
  const [confirmingSample, setConfirmingSample] = useState<'load' | 'remove' | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [pendingBackup, setPendingBackup] = useState<{
    data: AppBackupData;
    summary: AppBackupSummary;
    filename: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleBackupFileSelected = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setRestoreError(null);
    setConfirmingWipe(false);
    if (file.size > MAX_BACKUP_BYTES) {
      setPendingBackup(null);
      setRestoreError(BACKUP_TOO_LARGE_MESSAGE);
      return;
    }
    try {
      const text = await file.text();
      const parsed = await parseAppBackup(text);
      if (!parsed.ok) {
        setPendingBackup(null);
        setRestoreError(parsed.error);
        return;
      }
      setConfirmingReplace(false);
      setPendingBackup({
        data: parsed.data,
        summary: parsed.summary,
        filename: file.name,
      });
    } catch {
      setPendingBackup(null);
      setRestoreError('Could not read the selected backup file.');
    }
  };

  useEffect(() => {
    if (!open) return;
    const refresh = () => setCacheStats(getLocalCacheStats(config.language));
    refresh();
    window.addEventListener(WORD_CACHE_EVENT, refresh);
    return () => window.removeEventListener(WORD_CACHE_EVENT, refresh);
  }, [open, config.language, apiSavedCount]);

  if (!open) return null;

  const dialectList = DIALECTS_BY_LANGUAGE[config.language];
  const dialectInfo = getDialectInfo(config.language, config.dialect);
  const matchingVoices = tts.voices.filter((v) => v.lang.toLowerCase().startsWith(config.language));
  const languageHistory = filterItemsByLanguage(history, config.language);

  const handleLanguageChange = (lang: TargetLanguage) => {
    onUpdateConfig({
      language: lang,
      dialect: getDefaultDialect(lang),
      voiceURI: '',
    });
  };

  return (
    <Dialog
      labelledBy="settings-modal-title"
      onClose={onClose}
      closeOnBackdrop
      className="w-full max-w-2xl max-h-full sm:max-h-[88dvh] overflow-y-auto rounded-xl border border-[#23303E] bg-[#111922] p-5 sm:p-6 space-y-6"
    >
      <div className="flex items-center justify-between pb-4 border-b border-[#23303E]">
        <div>
          <h2 id="settings-modal-title" className="text-lg font-semibold text-[#F8FAFC]">
            Mission &amp; Audio Configuration
          </h2>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            All preferences, saved vocabulary, transcripts, and drill logs persist locally in your browser.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close settings"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[#94A3B8] hover:text-white"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Data-Safety Notice */}
      <div
        role="note"
        aria-label="Data-safety notice"
        className="rounded-xl border border-[#D99B26]/35 bg-[#D99B26]/10 px-4 py-3 flex items-start gap-3"
      >
        <ShieldAlert className="w-4 h-4 text-[#D99B26] shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p className="text-xs font-semibold text-[#F8FAFC]">{DATA_SAFETY_SHORT_NOTICE}</p>
          <p className="text-xs text-[#CBD5E1]">
            Inputs with classification or control markings are rejected automatically before reaching AI models.
          </p>
        </div>
      </div>

      {/* Device & iPhone / iPad Permissions */}
      {onOpenPermissions && (
        <div
          data-testid="settings-device-permissions"
          className="rounded-xl border border-[#23303E] bg-[#0B1117] px-4 py-3.5 flex flex-wrap items-center justify-between gap-3"
        >
          {/* basis-56: on a phone the button wraps below the text instead of squeezing it to one word per line. */}
          <div className="flex items-start gap-3 min-w-0 flex-1 basis-56">
            <ShieldCheck className="w-4 h-4 text-[#7DD3FC] shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-0.5 min-w-0">
              <p className="text-xs font-semibold text-[#F8FAFC]">iPhone, iPad &amp; Device Permissions</p>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                Allow &amp; test Microphone, unlock iOS speaker audio, protect offline storage, and view Safari / iOS
                Settings fixes.
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="settings-open-permissions-btn"
            onClick={onOpenPermissions}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border border-[#7DD3FC]/45 bg-[#7DD3FC]/12 text-xs font-semibold text-[#7DD3FC] hover:bg-[#7DD3FC]/20 transition-colors whitespace-nowrap shrink-0"
          >
            <span>Permissions &amp; Mic Setup</span>
          </button>
        </div>
      )}

      {/* Language, Dialect, Domain */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <label htmlFor="settings-lang" className="text-xs font-medium text-[#CBD5E1]">
            Target Language
          </label>
          <select
            id="settings-lang"
            value={config.language}
            onChange={(e) => handleLanguageChange(e.target.value as TargetLanguage)}
            className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2 text-sm text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
          >
            <option value="es">Spanish (ES)</option>
            <option value="pt">Portuguese (PT)</option>
          </select>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="settings-dialect" className="text-xs font-medium text-[#CBD5E1]">
            Regional Dialect
          </label>
          <select
            id="settings-dialect"
            value={config.dialect}
            onChange={(e) => onUpdateConfig({dialect: e.target.value})}
            className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2 text-sm text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
          >
            {dialectList.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-2 rounded-xl border border-[#23303E] bg-[#0B1117] p-3.5 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <label htmlFor="settings-work-focus" className="text-xs font-semibold text-[#F8FAFC] cursor-pointer">
                Work focus
              </label>
              <p className="text-xs text-[#94A3B8]">
                Shows the &ldquo;Work talk&rdquo; option in Talk for practicing job duties and domain terminology.
              </p>
            </div>
            <button
              id="settings-work-focus"
              type="button"
              role="switch"
              aria-checked={config.workFocusEnabled}
              onClick={() => onUpdateConfig({workFocusEnabled: !config.workFocusEnabled})}
              className="relative inline-flex h-11 w-14 shrink-0 items-center justify-center rounded-full"
            >
              <span className="sr-only">Toggle Work focus</span>
              {/* 44 px hit area around the visual track (REVIEW M-12). */}
              <span
                aria-hidden="true"
                className={`relative inline-flex h-7 w-12 items-center rounded-full border transition-colors ${
                  config.workFocusEnabled ? 'border-[#D99B26] bg-[#D99B26]' : 'border-[#35495E] bg-[#16202B]'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full transition-transform ${
                    config.workFocusEnabled ? 'translate-x-6 bg-[#0B1117]' : 'translate-x-1 bg-[#94A3B8]'
                  }`}
                />
              </span>
            </button>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="settings-domain" className="text-xs font-medium text-[#CBD5E1]">
              Default Work Focus Domain
            </label>
            <select
              id="settings-domain"
              value={config.domain}
              onChange={(e) => onUpdateConfig({domain: e.target.value as MilitaryDomain})}
              className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] px-3 py-2 text-sm text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
            >
              {MILITARY_DOMAINS.map((dom) => (
                <option key={dom.id} value={dom.id}>
                  {dom.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* ILR Goal Levels & Optional DLPT/OPI Test Date */}
      <div className="pt-4 border-t border-[#23303E] space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">ILR Goals &amp; Test Date</h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Sets your target bars on Today&apos;s ILR profile (default 3 / 3 / 3) and optional exam countdown.
            </p>
          </div>
          {config.testDate && (
            <span className="font-mono text-xs text-[#F3C669] tabular-nums">
              {formatTestCountdown(getDaysUntilTest(config.testDate)) ?? config.testDate}
            </span>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2.5">
          {(['listening', 'reading', 'speaking'] as const).map((skill) => {
            const goals = config.ilrGoals ?? DEFAULT_ILR_GOALS;
            const currentVal = goals[skill];
            const label = skill === 'listening' ? 'Listening' : skill === 'reading' ? 'Reading' : 'Speaking';
            return (
              <div key={skill} className="space-y-1.5">
                <label htmlFor={`settings-goal-${skill}`} className="text-xs font-medium text-[#CBD5E1]">
                  {label} goal
                </label>
                <select
                  id={`settings-goal-${skill}`}
                  data-testid={`settings-goal-${skill}`}
                  value={currentVal}
                  onChange={(e) =>
                    onUpdateConfig({
                      ilrGoals: {
                        ...goals,
                        [skill]: e.target.value as IlrGoalLevel,
                      },
                    })
                  }
                  className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2 font-mono text-sm text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
                >
                  {ILR_GOAL_OPTIONS.map((lvl) => (
                    <option key={lvl} value={lvl}>
                      ILR {lvl}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="settings-test-date"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#CBD5E1]"
          >
            <Calendar className="w-3.5 h-3.5 text-[#D99B26]" />
            <span>Optional DLPT / OPI Test Date</span>
          </label>
          <div className="flex items-center gap-2">
            <input
              id="settings-test-date"
              data-testid="settings-test-date"
              type="date"
              value={config.testDate ?? ''}
              onChange={(e) => onUpdateConfig({testDate: e.target.value || undefined})}
              className="flex-1 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2 text-sm text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
            />
            {config.testDate && (
              <button
                type="button"
                onClick={() => onUpdateConfig({testDate: undefined})}
                className="min-h-[44px] px-3 rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#94A3B8] hover:text-white transition-colors"
              >
                Clear
              </button>
            )}
          </div>
        </div>
      </div>

      {/* FSRS Vocabulary Reminders */}
      {reminderPrefs && overdueSummary && (
        <div className="pt-4 border-t border-[#23303E] space-y-3" data-testid="settings-vocab-reminders">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#F8FAFC]">FSRS Vocabulary Reminders</h3>
              <p className="text-xs text-[#94A3B8] mt-0.5">
                Reminds you when saved {LANGUAGE_LABELS[config.language]} cards pass their FSRS review due time.
              </p>
            </div>
            <span className="font-mono text-xs text-[#F3C669] tabular-nums">
              {overdueSummary.overdueCount} overdue now
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              data-testid="settings-toggle-inapp-reminder"
              aria-pressed={reminderPrefs.inAppToastEnabled}
              onClick={onToggleInAppReminder}
              className={`flex items-center justify-between gap-3 min-h-[44px] px-3.5 py-2.5 rounded-lg border text-left transition-colors ${
                reminderPrefs.inAppToastEnabled
                  ? 'border-[#D99B26]/55 bg-[#D99B26]/10 text-[#F8FAFC]'
                  : 'border-[#23303E] bg-[#0B1117] text-[#94A3B8]'
              }`}
            >
              <span className="flex items-center gap-2 text-xs font-medium">
                {reminderPrefs.inAppToastEnabled ? (
                  <Bell className="w-3.5 h-3.5 text-[#F3C669]" aria-hidden="true" />
                ) : (
                  <BellOff className="w-3.5 h-3.5 text-[#7D8FA3]" aria-hidden="true" />
                )}
                <span>In-app reminder toast</span>
              </span>
              <span className="font-mono text-xs text-[#CBD5E1]">{reminderPrefs.inAppToastEnabled ? 'On' : 'Off'}</span>
            </button>

            <button
              type="button"
              data-testid="settings-toggle-browser-notifications"
              disabled={browserNotificationPermission === 'unsupported'}
              aria-pressed={reminderPrefs.browserNotificationsEnabled && browserNotificationPermission === 'granted'}
              onClick={onToggleBrowserNotifications}
              className={`flex items-center justify-between gap-3 min-h-[44px] px-3.5 py-2.5 rounded-lg border text-left transition-colors disabled:opacity-50 ${
                reminderPrefs.browserNotificationsEnabled && browserNotificationPermission === 'granted'
                  ? 'border-[#7DD3FC]/55 bg-[#7DD3FC]/10 text-[#F8FAFC]'
                  : 'border-[#23303E] bg-[#0B1117] text-[#94A3B8]'
              }`}
            >
              <span className="flex items-center gap-2 text-xs font-medium">
                <Bell className="w-3.5 h-3.5 text-[#7DD3FC]" aria-hidden="true" />
                <span>Phone &amp; browser notifications</span>
              </span>
              <span className="font-mono text-xs text-[#CBD5E1]">
                {notificationSupport === 'ios_install_required'
                  ? 'Home-screen app only'
                  : browserNotificationPermission === 'unsupported'
                    ? 'Unavailable'
                    : browserNotificationPermission === 'denied'
                      ? 'Blocked'
                      : reminderPrefs.browserNotificationsEnabled && browserNotificationPermission === 'granted'
                        ? 'Enabled'
                        : 'Off'}
              </span>
            </button>
          </div>

          <p data-testid="settings-notification-help" className="text-xs text-[#94A3B8] leading-relaxed">
            {notificationSupport === 'ios_install_required'
              ? 'On iPhone and iPad, notifications only work from the home-screen app (Share › Add to Home Screen, iOS 16.4 or later). Open LinguaForge from its icon, then turn this on. The in-app reminder works everywhere.'
              : notificationSupport === 'unsupported'
                ? "This browser can't show notifications (on iPhone, iOS 16.4 or later is needed). The in-app reminder still works."
                : browserNotificationPermission === 'denied'
                  ? "Notifications are blocked for this site. Allow them in your browser's or phone's site settings; the in-app reminder still works."
                  : 'Reminders arrive while LinguaForge is open or running in the background. A fully closed app can’t send them; the in-app reminder shows on your next visit.'}
          </p>

          {isReminderSnoozed && onClearReminderSnooze && (
            <div className="flex items-center justify-between gap-3 text-xs text-[#94A3B8]">
              <span>In-app reminder is currently snoozed for {LANGUAGE_LABELS[config.language]}.</span>
              <button
                type="button"
                onClick={onClearReminderSnooze}
                className="min-h-[44px] px-3 rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#7DD3FC] hover:text-white transition-colors"
              >
                Resume alerts
              </button>
            </div>
          )}
        </div>
      )}

      {/* Speech Synthesis & Live Voice Calibration */}
      <div className="pt-4 border-t border-[#23303E] space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Voice &amp; Audio Calibration</h3>
          <button
            type="button"
            onClick={() =>
              tts.speak(
                config.language === 'es'
                  ? 'Prueba de audio operativa en nivel tres.'
                  : 'Teste de áudio operacional no nível três.',
                {
                  lang: dialectInfo.bcp47,
                  rate: config.speechRate,
                  voiceURI: config.voiceURI,
                  natural: true,
                  liveVoice: config.liveVoice,
                  language: config.language,
                  dialect: dialectInfo.id,
                  persona: 'sample',
                }
              )
            }
            className="flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border border-[#23303E] text-xs text-[#CBD5E1] hover:text-white"
          >
            <Volume2 className="w-3.5 h-3.5 text-[#D99B26]" />
            <span>{tts.isSpeaking ? 'Playing…' : 'Test Voice'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="settings-live-voice" className="text-xs font-medium text-[#CBD5E1]">
              AI Voice (OPI, Role-play &amp; Briefings)
            </label>
            <select
              id="settings-live-voice"
              value={config.liveVoice}
              onChange={(e) => onUpdateConfig({liveVoice: e.target.value as GeminiLiveVoice})}
              className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2 text-xs text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
            >
              {LIVE_VOICE_OPTIONS.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label} ({v.gender === 'female' ? 'Female' : 'Male'}) — {v.hint}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-[#94A3B8]">
              Talk partners automatically use a voice matched to each partner.
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="settings-voice" className="text-xs font-medium text-[#CBD5E1]">
              Offline &amp; Vocab Fallback Voice
            </label>
            <select
              id="settings-voice"
              value={config.voiceURI}
              onChange={(e) => onUpdateConfig({voiceURI: e.target.value})}
              className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2 text-xs text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
            >
              <option value="">Auto-select ({dialectInfo.bcp47})</option>
              {matchingVoices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2 space-y-1.5">
            <label htmlFor="settings-live-input-mode" className="text-xs font-medium text-[#CBD5E1]">
              Voice Input Mode (Talk &amp; OPI)
            </label>
            <select
              id="settings-live-input-mode"
              data-testid="settings-live-input-mode"
              value={normalizeLiveInputMode(config.liveInputMode)}
              onChange={(e) => onUpdateConfig({liveInputMode: e.target.value as LiveInputMode})}
              className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2 text-xs text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
            >
              <option value="hands_free">Hands-Free — Automatic voice detection</option>
              <option value="push_to_talk">Push-to-Talk — Hold to talk or tap to lock</option>
            </select>
            <p className="text-[11px] text-[#94A3B8]">
              {LIVE_INPUT_MODE_OPTIONS.find((opt) => opt.id === normalizeLiveInputMode(config.liveInputMode))?.hint}
            </p>
          </div>

          {normalizeLiveInputMode(config.liveInputMode) === 'hands_free' && (
            <div className="sm:col-span-2 space-y-1.5">
              <label htmlFor="settings-live-mic-sensitivity" className="text-xs font-medium text-[#CBD5E1]">
                Live Voice Mic Sensitivity (Hands-Free)
              </label>
              <select
                id="settings-live-mic-sensitivity"
                data-testid="settings-live-mic-sensitivity"
                value={normalizeLiveMicSensitivity(config.liveMicSensitivity)}
                onChange={(e) => onUpdateConfig({liveMicSensitivity: e.target.value as LiveMicSensitivity})}
                className="w-full min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2 text-xs text-[#E6EDF3] focus:outline-none focus:border-[#D99B26]"
              >
                {LIVE_MIC_SENSITIVITY_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label} — {opt.hint}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="sm:col-span-2 space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[#CBD5E1]">
              <label htmlFor="settings-rate">Default Speech Rate</label>
              <span className="font-mono tabular-nums text-[#F3C669]">{config.speechRate.toFixed(2)}x</span>
            </div>
            <input
              id="settings-rate"
              type="range"
              min={0.75}
              max={1.25}
              step={0.05}
              value={config.speechRate}
              onChange={(e) => onUpdateConfig({speechRate: Number(e.target.value)})}
              className="w-full accent-[#D99B26]"
            />
          </div>
        </div>
      </div>

      {/* Offline Military Dictionary, Word Cache & Guided Tour */}
      <div className="pt-4 border-t border-[#23303E] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Offline Dictionary &amp; Local Word Cache</h3>
          <span className="font-mono text-xs text-emerald-400 tabular-nums">
            {apiSavedCount} API {apiSavedCount === 1 ? 'call' : 'calls'} saved locally
          </span>
        </div>

        <div className={`grid ${config.workFocusEnabled ? 'grid-cols-3' : 'grid-cols-2'} gap-2.5`}>
          {config.workFocusEnabled && (
            <div className="rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2">
              <p className="text-[11px] text-[#7D8FA3]">Military Dict ({config.language.toUpperCase()})</p>
              <p
                data-testid="settings-military-dict-count"
                className="font-mono text-sm font-semibold text-[#F8FAFC] tabular-nums"
              >
                {cacheStats.militaryCount} terms
              </p>
            </div>
          )}
          <div className="rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2">
            <p className="text-[11px] text-[#7D8FA3]">Core Dict ({config.language.toUpperCase()})</p>
            <p className="font-mono text-sm font-semibold text-[#F8FAFC] tabular-nums">{cacheStats.coreCount} terms</p>
          </div>
          <div className="rounded-lg border border-[#23303E] bg-[#0B1117] px-3 py-2">
            <p className="text-[11px] text-[#7D8FA3]">Cached AI Lookups</p>
            <p
              data-testid="settings-cached-word-count"
              className="font-mono text-sm font-semibold text-[#F3C669] tabular-nums"
            >
              {cacheStats.cachedWordCount} saved
            </p>
          </div>
        </div>

        <p className="text-xs text-[#94A3B8] leading-relaxed">
          {config.workFocusEnabled
            ? 'Tap-to-define and “How do locals say…” in Work talk check your Vocab, the built-in offline military dictionary (aviation, maintenance, radios, logistics and more), and your browser’s cache before calling AI. The OPI and role-play always use general content.'
            : 'Tap-to-define, “How do locals say…” and OPI hints check your Vocab, the built-in dictionary, and your browser’s cache before calling AI.'}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              clearWordCacheOnly();
              setCacheStats(getLocalCacheStats(config.language));
            }}
            disabled={cacheStats.cachedWordCount === 0 && cacheStats.cachedTotCount === 0}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-40 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5 text-[#94A3B8]" />
            <span>Clear Word Cache</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenWalkthrough();
            }}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors"
          >
            <HelpCircle className="w-3.5 h-3.5 text-[#D99B26]" />
            <span>Open Guided Walkthrough</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onResetTabIntros();
            }}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#94A3B8] hover:text-white hover:border-[#35495E] transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Replay Tab Tips</span>
          </button>
        </div>
      </div>

      {/* Recent Drill History */}
      <div className="pt-4 border-t border-[#23303E] space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">
            Recent {LANGUAGE_LABELS[config.language]} Drill History
          </h3>
          <span className="font-mono text-xs text-[#94A3B8] tabular-nums">{languageHistory.length} logged</span>
        </div>
        {languageHistory.length === 0 ? (
          <p className="text-xs text-[#7D8FA3]">
            Completed {LANGUAGE_LABELS[config.language]} OPIs, PREP monologues, Interp drills, and recall sessions will
            appear here.
          </p>
        ) : (
          <div className="max-h-36 overflow-y-auto divide-y divide-[#1D2835] border border-[#23303E] rounded-lg bg-[#0B1117]">
            {languageHistory.slice(0, 8).map((entry) => (
              <div key={entry.id} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <p className="text-[#E6EDF3] truncate">{entry.summary}</p>
                  <p className="text-[#7D8FA3]">
                    {LANGUAGE_LABELS[entry.language]} · {new Date(entry.completedAt).toLocaleDateString()}
                  </p>
                </div>
                <span className="font-mono text-[#F3C669] whitespace-nowrap shrink-0 tabular-nums">
                  {entry.scoreLabel}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Sample data for demos and quick testing */}
      {(onLoadSampleData || onRemoveSampleData) && (
        <div className="pt-4 border-t border-[#23303E] space-y-3" data-testid="settings-sample-data">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-[#F8FAFC]">Sample data</h3>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              Example words and an example OPI session for demos and quick testing. Samples never count toward your ILR
              profile or error log, and removing them leaves your own data alone.
            </p>
          </div>
          {confirmingSample ? (
            <div
              data-testid="sample-data-confirm"
              className="rounded-xl border border-[#D99B26]/45 bg-[#0B1117] p-4 space-y-3"
            >
              <p className="text-xs text-[#E6EDF3] leading-relaxed">
                {confirmingSample === 'load'
                  ? 'Add 8 example words and 1 example OPI session, marked as samples?'
                  : 'Remove all sample words and the sample session? Your own words, sessions and chats stay.'}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="confirm-sample-data-btn"
                  onClick={() => {
                    const action = confirmingSample;
                    setConfirmingSample(null);
                    if (action === 'load') onLoadSampleData?.();
                    else onRemoveSampleData?.();
                  }}
                  className="px-4 py-2 min-h-[52px] rounded-lg bg-[#D99B26] text-xs font-semibold text-[#0B1117] hover:bg-[#E5AE42] transition-colors"
                >
                  {confirmingSample === 'load' ? 'Yes, load sample data' : 'Yes, remove sample data'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingSample(null)}
                  className="px-4 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {!hasSampleData && onLoadSampleData && (
                <button
                  type="button"
                  data-testid="load-sample-data-btn"
                  onClick={() => setConfirmingSample('load')}
                  className="px-3.5 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors"
                >
                  Load sample data
                </button>
              )}
              {hasSampleData && onRemoveSampleData && (
                <button
                  type="button"
                  data-testid="remove-sample-data-btn"
                  onClick={() => setConfirmingSample('remove')}
                  className="px-3.5 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors"
                >
                  Remove sample data
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* App Memory, Backup & Restart */}
      <div className="pt-4 border-t border-[#23303E] space-y-3" data-testid="settings-app-memory">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC]">App Memory, Backup &amp; Restart</h3>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Back up your saved words, sessions, chats, and logs to a JSON file, restore from a backup, or wipe all app
              memory to restart empty.
            </p>
          </div>
        </div>

        <p data-testid="settings-last-backup" className="text-xs text-[#CBD5E1]">
          {lastBackupLabel ? (
            <>
              Last backup on this device: <span className="font-semibold text-[#F8FAFC]">{lastBackupLabel}</span>
            </>
          ) : (
            'No backup made on this device yet.'
          )}
        </p>

        {memoryCounts && (
          <p className="font-mono text-xs text-[#CBD5E1] tabular-nums">
            {memoryCounts.vocabCount === 0 &&
            memoryCounts.sessionCount === 0 &&
            memoryCounts.chatThreadCount === 0 &&
            memoryCounts.drillLogCount === 0 &&
            memoryCounts.errorCount === 0 &&
            cacheStats.cachedWordCount === 0
              ? 'App memory is currently empty (0 saved words, 0 sessions).'
              : `Stored locally: ${memoryCounts.vocabCount} words · ${memoryCounts.sessionCount} sessions · ${memoryCounts.chatThreadCount} chats · ${memoryCounts.drillLogCount} drills · ${memoryCounts.errorCount} logged errors`}
          </p>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          data-testid="backup-file-input"
          className="hidden"
          onChange={(e) => void handleBackupFileSelected(e)}
        />

        {restoreError && (
          <p role="alert" data-testid="backup-restore-error" className="text-xs text-red-300">
            {restoreError}
          </p>
        )}

        {pendingBackup ? (
          <div
            data-testid="backup-restore-preview"
            className="rounded-xl border border-[#7DD3FC]/45 bg-[#0B1117] p-4 space-y-3"
          >
            <div className="space-y-1">
              <p className="text-xs font-semibold text-[#F8FAFC]">
                Ready to restore: <span className="font-mono text-[#7DD3FC]">{pendingBackup.filename}</span>
              </p>
              <p className="font-mono text-xs text-[#CBD5E1] tabular-nums">
                {pendingBackup.summary.vocabCount} words · {pendingBackup.summary.sessionCount} sessions ·{' '}
                {pendingBackup.summary.chatThreadCount} chats · {pendingBackup.summary.drillLogCount} drills ·{' '}
                {pendingBackup.summary.errorCount} logged errors
                {pendingBackup.summary.exportedAt
                  ? ` · saved ${new Date(pendingBackup.summary.exportedAt).toLocaleDateString()}`
                  : ''}
              </p>
            </div>
            {confirmingReplace ? (
              <div
                data-testid="restore-replace-confirm-box"
                className="rounded-lg border border-red-500/45 bg-red-950/25 p-3 space-y-3"
              >
                <p className="text-xs text-red-200 leading-relaxed">
                  Replace erases everything saved on this device now
                  {memoryCounts
                    ? ` (${countLabel(memoryCounts.vocabCount, 'word')}, ${countLabel(memoryCounts.sessionCount, 'session')}, ${countLabel(memoryCounts.chatThreadCount, 'chat')}, ${countLabel(memoryCounts.drillLogCount, 'drill')})`
                    : ''}{' '}
                  and loads the backup instead. This can&apos;t be undone. To keep a copy, download a backup first.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="confirm-restore-replace-final-btn"
                    onClick={() => {
                      const data = pendingBackup.data;
                      setPendingBackup(null);
                      setConfirmingReplace(false);
                      onRestoreBackup(data, 'replace');
                    }}
                    className="flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-lg bg-red-600 text-xs font-semibold text-white hover:bg-red-500 transition-colors"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>Yes, replace my data</span>
                  </button>
                  <button
                    type="button"
                    onClick={onExportBackup}
                    className="flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors"
                  >
                    <Download className="w-3.5 h-3.5 text-[#7DD3FC]" />
                    <span>Download current data first</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingReplace(false)}
                    className="px-3.5 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#94A3B8] hover:text-white transition-colors"
                  >
                    Back
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="confirm-restore-replace-btn"
                  onClick={() => setConfirmingReplace(true)}
                  className="flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg border border-[#7DD3FC]/55 bg-[#7DD3FC]/15 text-xs font-semibold text-[#7DD3FC] hover:bg-[#7DD3FC]/25 transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Replace Current Data</span>
                </button>
                <button
                  type="button"
                  data-testid="confirm-restore-merge-btn"
                  onClick={() => {
                    const data = pendingBackup.data;
                    setPendingBackup(null);
                    onRestoreBackup(data, 'merge');
                  }}
                  className="flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#E6EDF3] hover:border-[#35495E] transition-colors"
                >
                  <span>Merge with Current</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPendingBackup(null)}
                  className="px-3.5 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#94A3B8] hover:text-white transition-colors"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        ) : confirmingWipe ? (
          <div
            data-testid="wipe-app-memory-confirm-box"
            className="rounded-xl border border-red-500/45 bg-red-950/25 p-4 space-y-3"
          >
            <p className="text-xs text-red-200 leading-relaxed">
              This will permanently erase all saved vocabulary, OPI and role-play transcripts, chat threads, drill
              history, error logs, daily plan progress, and cached dictionary lookups, returning the app to an empty
              restart state.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="confirm-wipe-app-memory-btn"
                onClick={() => {
                  setConfirmingWipe(false);
                  onResetAllData();
                }}
                className="flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-lg bg-red-600 text-xs font-semibold text-white hover:bg-red-500 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Yes, Wipe Everything</span>
              </button>
              <button
                type="button"
                onClick={() => setConfirmingWipe(false)}
                className="px-4 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="backup-export-btn"
              onClick={onExportBackup}
              className="flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-[#7DD3FC]" />
              <span>Download Backup</span>
            </button>
            <button
              type="button"
              data-testid="backup-import-btn"
              onClick={() => {
                setRestoreError(null);
                fileInputRef.current?.click();
              }}
              className="flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg border border-[#23303E] bg-[#0B1117] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors"
            >
              <Upload className="w-3.5 h-3.5 text-[#F3C669]" />
              <span>Restore Backup</span>
            </button>
            <button
              type="button"
              data-testid="wipe-app-memory-btn"
              onClick={() => {
                setRestoreError(null);
                setPendingBackup(null);
                setConfirmingWipe(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg border border-red-500/35 bg-red-950/15 text-xs font-medium text-red-300 hover:bg-red-950/35 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Wipe All App Memory</span>
            </button>
          </div>
        )}
      </div>

      {/* PWA Install + Done */}
      <div className="pt-4 border-t border-[#23303E] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <PWAInstallButton compact />
        </div>
        <button
          type="button"
          onClick={onClose}
          className="px-5 py-2 min-h-[52px] rounded-lg bg-[#D99B26] text-[#0B1117] text-xs font-semibold hover:bg-[#E5AE42]"
        >
          Done
        </button>
      </div>
    </Dialog>
  );
};
