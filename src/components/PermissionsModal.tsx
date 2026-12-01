import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  HardDrive,
  Mic,
  MicOff,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sun,
  Volume2,
  X,
} from 'lucide-react';
import {
  getIosTroubleshootingSteps,
  probeDevicePermissions,
  requestMicrophonePermission,
  requestNotificationsFromCenter,
  requestPersistentStorage,
  startMicLevelMonitor,
  summarizePermissionReadiness,
  testScreenWakeLock,
  unlockAndTestAudioPlayback,
  type DevicePermissionsSnapshot,
  type MicMonitorHandle,
  type PermissionStatusState,
} from '../utils/devicePermissions';
import {Dialog} from './shared/Dialog';

interface PermissionsModalProps {
  open: boolean;
  onClose: () => void;
  /** Called whenever notification permission changes so App/Settings stay in sync. */
  onPermissionsUpdated?: () => void;
  /** Optional trigger to open the PWA install guide when iOS Home Screen installation is needed. */
  onOpenInstallGuide?: () => void;
}

function statusMeta(state: PermissionStatusState): {
  label: string;
  toneClass: string;
  isReady: boolean;
  isBlocked: boolean;
} {
  switch (state) {
    case 'granted':
      return {label: 'Allowed', toneClass: 'text-emerald-300', isReady: true, isBlocked: false};
    case 'prompt':
      return {label: 'Ask on tap', toneClass: 'text-[#F3C669]', isReady: false, isBlocked: false};
    case 'denied':
      return {label: 'Blocked', toneClass: 'text-red-300', isReady: false, isBlocked: true};
    case 'ios_install_required':
      return {label: 'Home-screen app only', toneClass: 'text-[#7DD3FC]', isReady: false, isBlocked: false};
    case 'insecure_context':
      return {label: 'HTTPS required', toneClass: 'text-red-300', isReady: false, isBlocked: true};
    default:
      return {label: 'Unavailable', toneClass: 'text-[#94A3B8]', isReady: false, isBlocked: false};
  }
}

export const PermissionsModal: React.FC<PermissionsModalProps> = ({
  open,
  onClose,
  onPermissionsUpdated,
  onOpenInstallGuide,
}) => {
  const [snapshot, setSnapshot] = useState<DevicePermissionsSnapshot | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isRunningAll, setIsRunningAll] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{tone: 'ok' | 'warn' | 'error'; text: string} | null>(null);
  const [testingMic, setTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [showIosGuide, setShowIosGuide] = useState<boolean>(false);
  const [guideInitialized, setGuideInitialized] = useState(false);

  const micMonitorRef = useRef<MicMonitorHandle | null>(null);

  const stopMicTest = useCallback(() => {
    if (micMonitorRef.current) {
      micMonitorRef.current.stop();
      micMonitorRef.current = null;
    }
    setTestingMic(false);
    setMicLevel(0);
  }, []);

  const refresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const next = await probeDevicePermissions();
      setSnapshot(next);
      if (!guideInitialized) {
        setShowIosGuide(next.isIOS || next.microphone === 'denied');
        setGuideInitialized(true);
      }
    } finally {
      setIsRefreshing(false);
    }
  }, [guideInitialized]);

  useEffect(() => {
    if (!open) {
      stopMicTest();
      return;
    }
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      stopMicTest();
    };
  }, [open, refresh, stopMicTest]);

  if (!open) return null;

  const readiness = snapshot ? summarizePermissionReadiness(snapshot) : null;
  const iosSteps = getIosTroubleshootingSteps(snapshot?.env ?? {platform: 'ios', standalone: false});

  const handleAllowMic = async () => {
    stopMicTest();
    setBusyAction('mic');
    setStatusMessage(null);
    try {
      const res = await requestMicrophonePermission({keepStream: false});
      setStatusMessage({
        tone: res.ok ? 'ok' : res.state === 'denied' || res.state === 'insecure_context' ? 'error' : 'warn',
        text: res.message,
      });
      if (!res.ok && snapshot?.isIOS) setShowIosGuide(true);
      await refresh();
      onPermissionsUpdated?.();
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleMicTest = async () => {
    if (testingMic) {
      stopMicTest();
      setStatusMessage({tone: 'ok', text: 'Microphone test stopped and released.'});
      return;
    }
    setBusyAction('mic-test');
    setStatusMessage(null);
    try {
      const res = await requestMicrophonePermission({keepStream: true});
      if (!res.ok || !res.stream) {
        setStatusMessage({
          tone: res.state === 'denied' || res.state === 'insecure_context' ? 'error' : 'warn',
          text: res.message,
        });
        if (snapshot?.isIOS) setShowIosGuide(true);
        await refresh();
        return;
      }
      setTestingMic(true);
      setStatusMessage({tone: 'ok', text: res.message});
      micMonitorRef.current = startMicLevelMonitor(res.stream, (lvl) => setMicLevel(lvl));
      await refresh();
      onPermissionsUpdated?.();
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnlockAudio = async () => {
    setBusyAction('audio');
    setStatusMessage(null);
    try {
      const res = await unlockAndTestAudioPlayback({playChime: true});
      setStatusMessage({tone: 'ok', text: res.message});
      await refresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handleAllowNotifications = async () => {
    setBusyAction('notifications');
    setStatusMessage(null);
    try {
      const res = await requestNotificationsFromCenter();
      setStatusMessage({
        tone: res.ok ? 'ok' : res.state === 'denied' ? 'error' : 'warn',
        text: res.message,
      });
      await refresh();
      onPermissionsUpdated?.();
    } finally {
      setBusyAction(null);
    }
  };

  const handleProtectStorage = async () => {
    setBusyAction('storage');
    setStatusMessage(null);
    try {
      const res = await requestPersistentStorage();
      setStatusMessage({tone: res.ok ? 'ok' : 'warn', text: res.message});
      await refresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestWakeLock = async () => {
    setBusyAction('wakelock');
    setStatusMessage(null);
    try {
      const res = await testScreenWakeLock();
      setStatusMessage({tone: res.ok ? 'ok' : 'warn', text: res.message});
      await refresh();
    } finally {
      setBusyAction(null);
    }
  };

  const handleAllowAllRecommended = async () => {
    stopMicTest();
    setIsRunningAll(true);
    setStatusMessage(null);
    try {
      const notes: string[] = [];
      let hadBlock = false;

      // 1. Unlock audio playback synchronously inside the tap first (critical for iOS Safari)
      await unlockAndTestAudioPlayback({playChime: true});
      notes.push('speaker audio unlocked');

      // 2. Request microphone permission
      const micRes = await requestMicrophonePermission({keepStream: false});
      if (micRes.ok) {
        notes.push('microphone allowed');
      } else {
        hadBlock = true;
        notes.push(micRes.state === 'denied' ? 'microphone blocked in device settings' : 'microphone unavailable');
      }

      // 3. Request persistent offline storage (non-blocking)
      const storageRes = await requestPersistentStorage();
      if (storageRes.ok) {
        notes.push('offline storage protected');
      }

      // 4. Test Wake Lock (silent, non-blocking)
      const wakeRes = await testScreenWakeLock();
      if (wakeRes.ok) {
        notes.push('screen wake lock ready');
      }

      // 5. Request notifications only when supported directly in this context (not iOS Safari tab)
      if (snapshot?.notificationSupport === 'supported' && snapshot.notifications === 'prompt') {
        const notifRes = await requestNotificationsFromCenter();
        if (notifRes.ok) {
          notes.push('notifications allowed');
        }
      }

      await refresh();
      onPermissionsUpdated?.();

      if (hadBlock) {
        setShowIosGuide(true);
        setStatusMessage({
          tone: 'warn',
          text: `Setup check finished (${notes.join(' · ')}). See the iPhone & iPad guide below to unblock Microphone.`,
        });
      } else {
        setStatusMessage({
          tone: 'ok',
          text: `Ready: ${notes.join(' · ')}.`,
        });
      }
    } finally {
      setIsRunningAll(false);
    }
  };

  const micMeta = statusMeta(snapshot?.microphone ?? 'prompt');
  const audioMeta = statusMeta(snapshot?.audioPlayback ?? 'prompt');
  const sttMeta = statusMeta(snapshot?.speechRecognition ?? 'prompt');
  const notifMeta = statusMeta(snapshot?.notifications ?? 'prompt');
  const storageMeta = statusMeta(snapshot?.persistentStorage ?? 'prompt');
  const wakeMeta = statusMeta(snapshot?.wakeLock ?? 'prompt');
  const hasCoreBlock = snapshot?.microphone === 'denied' || snapshot?.microphone === 'insecure_context';

  const levelPercent = Math.round(Math.min(100, Math.max(0, micLevel * 100)));

  return (
    <Dialog
      variant="sheet"
      labelledBy="permissions-modal-title"
      onClose={() => {
        stopMicTest();
        onClose();
      }}
      closeOnBackdrop
      className="w-full sm:max-w-2xl max-h-full sm:max-h-[88dvh] flex flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-[#23303E] bg-[#111922] shadow-2xl"
    >
      {/* Mobile sheet handle */}
      <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0" aria-hidden="true">
        <div className="w-10 h-1 rounded-full bg-[#35495E]" />
      </div>

      {/* Header */}
      <div className="px-5 pt-3 sm:pt-5 pb-4 border-b border-[#23303E] flex items-start justify-between gap-3 shrink-0">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
            <Smartphone className="w-3.5 h-3.5 text-[#D99B26] shrink-0" aria-hidden="true" />
            <span>{snapshot?.platformLabel ?? 'Checking device…'}</span>
          </div>
          <h2 id="permissions-modal-title" className="font-display text-lg font-semibold text-[#F8FAFC] leading-tight">
            Device &amp; iPhone Permissions
          </h2>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Allow and test Microphone, AI Voice Audio, Dictation, Notifications, and Offline Storage in one place.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            stopMicTest();
            onClose();
          }}
          aria-label="Close device permissions"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#192533] transition-colors shrink-0"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div data-testid="permissions-modal-body" className="flex-1 overflow-y-auto p-5 space-y-5">
        {/* Readiness Summary + Primary One-Tap Setup CTA */}
        <div className="rounded-xl border border-[#23303E] bg-[#0B1117] p-4 space-y-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                {hasCoreBlock ? (
                  <AlertTriangle className="w-4 h-4 text-amber-300 shrink-0" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="w-4 h-4 text-[#D99B26] shrink-0" aria-hidden="true" />
                )}
                <h3 className="text-sm font-semibold text-[#F8FAFC]">
                  {readiness?.headline ?? 'Checking permissions…'}
                </h3>
              </div>
              <p className="text-xs text-[#CBD5E1] leading-relaxed">
                {readiness?.subline ?? 'Inspecting microphone, audio playback, and iOS capabilities.'}
              </p>
            </div>
            {readiness && (
              <span className="font-mono text-xs text-[#F3C669] tabular-nums whitespace-nowrap shrink-0">
                {readiness.readyCount}/{readiness.totalCoreCount} voice ready
              </span>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              data-testid="permissions-allow-all-btn"
              disabled={isRunningAll || busyAction !== null}
              onClick={() => void handleAllowAllRecommended()}
              className="flex-1 inline-flex items-center justify-center gap-2 min-h-[52px] px-4 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] disabled:opacity-60 transition-colors whitespace-nowrap"
            >
              <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{isRunningAll ? 'Checking & Unlocking…' : 'Allow All Recommended'}</span>
            </button>

            <button
              type="button"
              data-testid="permissions-recheck-btn"
              disabled={isRefreshing || isRunningAll}
              onClick={() => void refresh()}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Recheck</span>
            </button>
          </div>

          {statusMessage && (
            <div
              role="status"
              data-testid="permissions-status-banner"
              className={`rounded-lg border px-3.5 py-2.5 text-xs leading-relaxed ${
                statusMessage.tone === 'ok'
                  ? 'border-emerald-500/35 bg-emerald-950/25 text-emerald-200'
                  : statusMessage.tone === 'error'
                    ? 'border-red-500/40 bg-red-950/25 text-red-200'
                    : 'border-[#D99B26]/40 bg-[#D99B26]/10 text-[#F3C669]'
              }`}
            >
              {statusMessage.text}
            </div>
          )}
        </div>

        {/* Permission Rows */}
        <div className="divide-y divide-[#1D2835] rounded-xl border border-[#23303E] bg-[#0B1117] overflow-hidden">
          {/* 1. Microphone */}
          <div className="p-4 space-y-3" data-testid="permission-row-microphone">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <Mic className="w-4 h-4 text-[#D99B26] shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-sm font-medium text-[#F8FAFC]">Microphone</span>
                    <span aria-hidden="true" className="text-[#7D8FA3]">
                      ·
                    </span>
                    <span className={`font-mono text-xs whitespace-nowrap ${micMeta.toneClass}`}>{micMeta.label}</span>
                  </div>
                  <p className="text-xs text-[#94A3B8] leading-relaxed">
                    Needed for Live Voice Talk, OPI Examiner calls, Role-play, and PREP/Interp recording.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0 pl-7 sm:pl-0">
                <button
                  type="button"
                  data-testid="permission-allow-mic-btn"
                  disabled={busyAction !== null || isRunningAll || snapshot?.microphone === 'unsupported'}
                  onClick={() => void handleAllowMic()}
                  className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#E6EDF3] hover:border-[#D99B26]/60 hover:text-white disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {busyAction === 'mic' ? 'Requesting…' : micMeta.isReady ? 'Re-verify' : 'Allow Mic'}
                </button>
                <button
                  type="button"
                  data-testid="permission-test-mic-btn"
                  disabled={
                    (busyAction !== null && busyAction !== 'mic-test') ||
                    isRunningAll ||
                    snapshot?.microphone === 'unsupported'
                  }
                  onClick={() => void handleToggleMicTest()}
                  className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap disabled:opacity-50 ${
                    testingMic
                      ? 'border-red-500/45 bg-red-950/30 text-red-200 hover:bg-red-950/45'
                      : 'border-[#23303E] bg-[#111922] text-[#CBD5E1] hover:text-white hover:border-[#35495E]'
                  }`}
                >
                  {testingMic ? (
                    <>
                      <MicOff className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Stop Test</span>
                    </>
                  ) : (
                    <span>Test Mic</span>
                  )}
                </button>
              </div>
            </div>

            {testingMic && (
              <div
                data-testid="permission-mic-meter"
                className="rounded-lg border border-[#23303E] bg-[#111922] px-3.5 py-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#CBD5E1]">Live microphone input — speak to check your iPhone/iPad mic</span>
                  <span className="font-mono text-[#F3C669] tabular-nums">{levelPercent}%</span>
                </div>
                <div className="h-2 w-full rounded-full bg-[#1C2836] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#D99B26] transition-[width] duration-75"
                    style={{width: `${Math.max(4, levelPercent)}%`}}
                  />
                </div>
              </div>
            )}
          </div>

          {/* 2. Speaker & AI Voice Audio */}
          <div
            className="p-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3"
            data-testid="permission-row-audio"
          >
            <div className="flex items-start gap-3 min-w-0 flex-1">
              <Volume2 className="w-4 h-4 text-[#7DD3FC] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-sm font-medium text-[#F8FAFC]">Speaker &amp; AI Voice Audio</span>
                  <span aria-hidden="true" className="text-[#7D8FA3]">
                    ·
                  </span>
                  <span className={`font-mono text-xs whitespace-nowrap ${audioMeta.toneClass}`}>
                    {audioMeta.isReady ? 'Unlocked' : 'Tap to unlock'}
                  </span>
                </div>
                <p className="text-xs text-[#94A3B8] leading-relaxed">
                  Unlocks iPhone/iPad web playback and routes AI examiner &amp; tutor voices through your active speaker
                  or headphones.
                </p>
              </div>
            </div>

            <div className="pl-7 sm:pl-0 shrink-0">
              <button
                type="button"
                data-testid="permission-unlock-audio-btn"
                disabled={busyAction !== null || isRunningAll}
                onClick={() => void handleUnlockAudio()}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#E6EDF3] hover:border-[#7DD3FC]/60 hover:text-white disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {busyAction === 'audio' ? 'Testing…' : 'Unlock & Test Sound'}
              </button>
            </div>
          </div>

          {/* 3. Voice Dictation (Speech Recognition) */}
          <div
            className="p-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3"
            data-testid="permission-row-dictation"
          >
            <div className="flex items-start gap-3 min-w-0 flex-1">
              <CheckCircle2 className="w-4 h-4 text-[#CBD5E1] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-sm font-medium text-[#F8FAFC]">Voice Dictation (Speech-to-Text)</span>
                  <span aria-hidden="true" className="text-[#7D8FA3]">
                    ·
                  </span>
                  <span className={`font-mono text-xs whitespace-nowrap ${sttMeta.toneClass}`}>
                    {snapshot?.isIOS && snapshot.env.standalone && sttMeta.label === 'Ask on tap'
                      ? 'Needs iOS Dictation'
                      : sttMeta.label}
                  </span>
                </div>
                <p className="text-xs text-[#94A3B8] leading-relaxed">
                  {snapshot?.isIOS
                    ? 'Uses Safari speech recognition. Also turn on Settings › General › Keyboard › Enable Dictation, or use your iPhone keyboard mic.'
                    : 'Used for hands-free OPI and Role-play responses. Typing is always available as a backup.'}
                </p>
              </div>
            </div>

            <div className="pl-7 sm:pl-0 shrink-0">
              <button
                type="button"
                onClick={() => setShowIosGuide(true)}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors whitespace-nowrap"
              >
                iOS Setup Steps
              </button>
            </div>
          </div>

          {/* 4. Review Notifications */}
          <div
            className="p-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3"
            data-testid="permission-row-notifications"
          >
            <div className="flex items-start gap-3 min-w-0 flex-1">
              <Bell className="w-4 h-4 text-[#7DD3FC] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-sm font-medium text-[#F8FAFC]">Review Notifications</span>
                  <span aria-hidden="true" className="text-[#7D8FA3]">
                    ·
                  </span>
                  <span className={`font-mono text-xs whitespace-nowrap ${notifMeta.toneClass}`}>
                    {notifMeta.label}
                  </span>
                </div>
                <p className="text-xs text-[#94A3B8] leading-relaxed">
                  {snapshot?.notificationSupport === 'ios_install_required'
                    ? 'On iPhone and iPad, notifications unlock after adding LinguaForge to your Home Screen (iOS 16.4+).'
                    : 'Alerts you when saved FSRS vocabulary cards are overdue for review.'}
                </p>
              </div>
            </div>

            <div className="pl-7 sm:pl-0 shrink-0">
              {snapshot?.notificationSupport === 'ios_install_required' && onOpenInstallGuide ? (
                <button
                  type="button"
                  onClick={() => {
                    stopMicTest();
                    onClose();
                    onOpenInstallGuide();
                  }}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border border-[#D99B26]/45 bg-[#D99B26]/12 text-xs font-medium text-[#F3C669] hover:bg-[#D99B26]/20 transition-colors whitespace-nowrap"
                >
                  Install on Home Screen
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="permission-allow-notifications-btn"
                  disabled={
                    busyAction !== null ||
                    isRunningAll ||
                    snapshot?.notifications === 'unsupported' ||
                    snapshot?.notifications === 'ios_install_required'
                  }
                  onClick={() => void handleAllowNotifications()}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#E6EDF3] hover:border-[#7DD3FC]/60 hover:text-white disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {busyAction === 'notifications'
                    ? 'Requesting…'
                    : notifMeta.isReady
                      ? 'Allowed'
                      : 'Allow Notifications'}
                </button>
              )}
            </div>
          </div>

          {/* 5. Offline Storage Protection */}
          <div
            className="p-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3"
            data-testid="permission-row-storage"
          >
            <div className="flex items-start gap-3 min-w-0 flex-1">
              <HardDrive className="w-4 h-4 text-[#94A3B8] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-sm font-medium text-[#F8FAFC]">Offline Data Protection</span>
                  <span aria-hidden="true" className="text-[#7D8FA3]">
                    ·
                  </span>
                  <span className={`font-mono text-xs whitespace-nowrap ${storageMeta.toneClass}`}>
                    {storageMeta.isReady
                      ? 'Protected'
                      : storageMeta.label === 'Ask on tap'
                        ? 'Standard'
                        : storageMeta.label}
                  </span>
                </div>
                <p className="text-xs text-[#94A3B8] leading-relaxed">
                  Asks iOS/Safari to keep your saved vocabulary, transcripts, and offline military dictionary safe from
                  7-day inactivity cleanup.
                </p>
              </div>
            </div>

            <div className="pl-7 sm:pl-0 shrink-0">
              <button
                type="button"
                data-testid="permission-protect-storage-btn"
                disabled={busyAction !== null || isRunningAll || snapshot?.persistentStorage === 'unsupported'}
                onClick={() => void handleProtectStorage()}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#E6EDF3] hover:border-[#35495E] hover:text-white disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {busyAction === 'storage' ? 'Saving…' : storageMeta.isReady ? 'Protected' : 'Protect Offline Data'}
              </button>
            </div>
          </div>

          {/* 6. Keep Screen Awake */}
          <div
            className="p-4 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3"
            data-testid="permission-row-wakelock"
          >
            <div className="flex items-start gap-3 min-w-0 flex-1">
              <Sun className="w-4 h-4 text-[#F3C669] shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-sm font-medium text-[#F8FAFC]">Keep Screen Awake During Calls</span>
                  <span aria-hidden="true" className="text-[#7D8FA3]">
                    ·
                  </span>
                  <span className={`font-mono text-xs whitespace-nowrap ${wakeMeta.toneClass}`}>
                    {wakeMeta.isReady ? 'Verified' : wakeMeta.label === 'Ask on tap' ? 'Supported' : wakeMeta.label}
                  </span>
                </div>
                <p className="text-xs text-[#94A3B8] leading-relaxed">
                  Prevents iPhone/iPad auto-lock from cutting off your microphone mid-call (paused when iOS Low Power
                  Mode is on).
                </p>
              </div>
            </div>

            <div className="pl-7 sm:pl-0 shrink-0">
              <button
                type="button"
                data-testid="permission-test-wakelock-btn"
                disabled={busyAction !== null || isRunningAll || snapshot?.wakeLock === 'unsupported'}
                onClick={() => void handleTestWakeLock()}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 rounded-lg border border-[#23303E] bg-[#111922] text-xs font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {busyAction === 'wakelock' ? 'Checking…' : 'Test Wake Lock'}
              </button>
            </div>
          </div>
        </div>

        {/* Expandable iPhone & iPad Permission Troubleshooting Guide */}
        <div className="rounded-xl border border-[#23303E] bg-[#0B1117] overflow-hidden">
          <button
            type="button"
            data-testid="permissions-ios-guide-toggle"
            aria-expanded={showIosGuide}
            onClick={() => setShowIosGuide((prev) => !prev)}
            className="w-full min-h-[48px] px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#111922] transition-colors"
          >
            <div>
              <p className="text-sm font-semibold text-[#F8FAFC]">iPhone &amp; iPad Permission Guide</p>
              <p className="text-xs text-[#94A3B8]">
                Step-by-step fixes for Safari Website Settings, iOS 17/18 Settings, Silent Switch, and Home Screen Apps
              </p>
            </div>
            {showIosGuide ? (
              <ChevronUp className="w-4 h-4 text-[#94A3B8] shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="w-4 h-4 text-[#94A3B8] shrink-0" aria-hidden="true" />
            )}
          </button>

          {showIosGuide && (
            <div
              data-testid="permissions-ios-guide-content"
              className="px-4 pb-4 pt-2 border-t border-[#1D2835] space-y-4"
            >
              {iosSteps.map((section) => (
                <div key={section.id} className="space-y-1.5">
                  <h4 className="text-xs font-semibold text-[#F3C669]">{section.title}</h4>
                  <ol className="space-y-1.5 text-xs text-[#CBD5E1] leading-relaxed list-decimal list-inside">
                    {section.steps.map((step, idx) => (
                      <li key={idx}>{step}</li>
                    ))}
                  </ol>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="px-5 pt-3.5 pb-safe-4 sm:py-4 border-t border-[#23303E] bg-[#0D141C] flex items-center justify-between gap-3 shrink-0">
        <p className="text-xs text-[#94A3B8]">Typing is always available if a device blocks voice input.</p>
        <button
          type="button"
          onClick={() => {
            stopMicTest();
            onClose();
          }}
          className="px-5 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] text-xs font-semibold text-[#F8FAFC] hover:border-[#35495E] transition-colors whitespace-nowrap shrink-0"
        >
          Done
        </button>
      </div>
    </Dialog>
  );
};
