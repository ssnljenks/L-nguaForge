import {describeMicError, detectEnv, type BrowserEnv, type Platform} from '../audio/capabilities';
import {
  getBrowserNotificationPermission,
  getNotificationSupport,
  requestBrowserNotificationPermission,
  type BrowserNotificationPermissionState,
  type NotificationSupport,
} from './browserNotifications';
import {primeNaturalAudioElement} from '../services/ttsService';

/**
 * Unified permission & capability layer for iPhone/iPad (iOS/iPadOS Safari & Home Screen PWAs),
 * Android, and Desktop browsers.
 *
 * Pure state-resolution helpers take explicit inputs so they are 100% unit-testable in Node;
 * thin browser adapters handle iOS WebKit quirks safely (Permissions API throwing on Safari,
 * navigator.audioSession for silent-switch playback, AudioContext unlock inside a tap gesture,
 * persistent storage to prevent 7-day iOS eviction, and Home-Screen-only iOS notifications).
 */

export type PermissionStatusState =
  | 'granted'
  | 'prompt'
  | 'denied'
  | 'unsupported'
  | 'ios_install_required'
  | 'insecure_context';

export type DevicePermissionId =
  | 'microphone'
  | 'audioPlayback'
  | 'speechRecognition'
  | 'notifications'
  | 'persistentStorage'
  | 'wakeLock';

export interface PermissionEntrySnapshot {
  id: DevicePermissionId;
  state: PermissionStatusState;
  detail: string;
}

export interface DevicePermissionsSnapshot {
  env: BrowserEnv;
  isIOS: boolean;
  platformLabel: string;
  microphone: PermissionStatusState;
  audioPlayback: PermissionStatusState;
  speechRecognition: PermissionStatusState;
  notifications: PermissionStatusState;
  notificationSupport: NotificationSupport;
  persistentStorage: PermissionStatusState;
  wakeLock: PermissionStatusState;
}

export interface ReadinessSummary {
  readyCount: number;
  totalCoreCount: number;
  blockedCount: number;
  headline: string;
  subline: string;
}

export interface IosTroubleshootingSection {
  id: string;
  title: string;
  steps: string[];
}

export function formatPlatformLabel(env: Pick<BrowserEnv, 'platform' | 'standalone'>): string {
  const mode = env.standalone ? 'Home Screen App' : 'Browser';
  switch (env.platform) {
    case 'ios':
      return env.standalone ? 'iPhone / iPad · Home Screen App' : 'iPhone / iPad · Safari';
    case 'android':
      return env.standalone ? 'Android · Installed App' : 'Android · Mobile Browser';
    case 'desktop':
      return `Desktop · ${mode}`;
    default:
      return mode;
  }
}

export function resolveMicrophoneState(input: {
  secureContext: boolean;
  hasGetUserMedia: boolean;
  queriedState?: 'granted' | 'prompt' | 'denied' | null;
  lastKnownState?: 'granted' | 'denied' | null;
}): PermissionStatusState {
  if (!input.secureContext) return 'insecure_context';
  if (!input.hasGetUserMedia) return 'unsupported';
  if (input.queriedState === 'granted') return 'granted';
  if (input.queriedState === 'denied') return 'denied';
  if (input.lastKnownState === 'granted') return 'granted';
  if (input.lastKnownState === 'denied') return 'denied';
  return 'prompt';
}

export function resolveAudioPlaybackState(input: {
  hasAudioOutput: boolean;
  audioUnlocked: boolean;
}): PermissionStatusState {
  if (!input.hasAudioOutput) return 'unsupported';
  return input.audioUnlocked ? 'granted' : 'prompt';
}

export function resolveSpeechRecognitionState(input: {
  hasSpeechRecognition: boolean;
  microphoneState: PermissionStatusState;
  platform: Platform;
  standalone: boolean;
  lastErrorCode?: string | null;
}): PermissionStatusState {
  if (!input.hasSpeechRecognition) return 'unsupported';
  if (input.microphoneState === 'insecure_context') return 'insecure_context';
  if (input.microphoneState === 'denied' || input.lastErrorCode === 'not-allowed') return 'denied';
  if (input.lastErrorCode === 'service-not-allowed') return 'denied';
  if (input.microphoneState === 'granted' && !(input.platform === 'ios' && input.standalone)) {
    return 'granted';
  }
  return 'prompt';
}

export function resolveNotificationPermissionState(input: {
  support: NotificationSupport;
  permission: BrowserNotificationPermissionState;
}): PermissionStatusState {
  if (input.support === 'ios_install_required') return 'ios_install_required';
  if (input.support === 'unsupported' || input.permission === 'unsupported') return 'unsupported';
  if (input.permission === 'granted') return 'granted';
  if (input.permission === 'denied') return 'denied';
  return 'prompt';
}

export function resolveStorageState(input: {
  hasStoragePersist: boolean;
  isPersisted: boolean | null;
}): PermissionStatusState {
  if (!input.hasStoragePersist) return 'unsupported';
  return input.isPersisted === true ? 'granted' : 'prompt';
}

export function resolveWakeLockState(input: {
  hasWakeLock: boolean;
  testedGranted?: boolean;
}): PermissionStatusState {
  if (!input.hasWakeLock) return 'unsupported';
  return input.testedGranted ? 'granted' : 'prompt';
}

export function summarizePermissionReadiness(snapshot: DevicePermissionsSnapshot): ReadinessSummary {
  const coreStates: PermissionStatusState[] = [snapshot.microphone, snapshot.audioPlayback];
  const readyCount = coreStates.filter((s) => s === 'granted').length;
  const allStates: PermissionStatusState[] = [
    snapshot.microphone,
    snapshot.audioPlayback,
    snapshot.speechRecognition,
    snapshot.notifications,
    snapshot.persistentStorage,
    snapshot.wakeLock,
  ];
  const blockedCount = allStates.filter((s) => s === 'denied' || s === 'insecure_context').length;

  if (snapshot.microphone === 'insecure_context') {
    return {
      readyCount,
      totalCoreCount: coreStates.length,
      blockedCount,
      headline: 'HTTPS required for microphone',
      subline: 'Open LinguaForge over a secure https:// link so iOS and mobile browsers allow microphone access.',
    };
  }

  if (snapshot.microphone === 'denied') {
    return {
      readyCount,
      totalCoreCount: coreStates.length,
      blockedCount,
      headline: 'Microphone is currently blocked',
      subline: snapshot.isIOS
        ? 'Follow the iPhone / iPad steps below to re-enable Microphone in Safari or iOS Settings.'
        : 'Allow microphone access in your browser site settings, then tap Recheck.',
    };
  }

  if (readyCount === coreStates.length) {
    return {
      readyCount,
      totalCoreCount: coreStates.length,
      blockedCount,
      headline: 'Microphone & voice audio ready',
      subline:
        snapshot.notifications === 'ios_install_required'
          ? 'Voice training is ready. Add LinguaForge to your Home Screen if you also want iPhone review notifications.'
          : 'Your device is ready for live voice calls, OPI simulations, and natural audio playback.',
    };
  }

  return {
    readyCount,
    totalCoreCount: coreStates.length,
    blockedCount,
    headline: snapshot.isIOS ? 'One-tap iPhone & iPad setup' : 'Quick device permission setup',
    subline:
      'Tap Allow All Recommended below to unlock speaker audio, request microphone access, and protect your offline study data.',
  };
}

export function getIosTroubleshootingSteps(env: Pick<BrowserEnv, 'platform' | 'standalone'>): IosTroubleshootingSection[] {
  const isStandalone = env.standalone;
  return [
    {
      id: 'ios-mic',
      title: isStandalone
        ? 'Allow Microphone in Home Screen App (iPhone & iPad)'
        : 'Allow Microphone in Safari (iPhone & iPad)',
      steps: isStandalone
        ? [
            'Open the iOS Settings app on your iPhone or iPad.',
            'Go to Apps › Safari › Microphone (on iOS 17 and earlier: Settings › Safari › Microphone) and select Ask or Allow.',
            'Also check Settings › Privacy & Security › Microphone to confirm Safari is allowed.',
            'Return to LinguaForge and tap Allow Microphone. If iOS still blocks it in the Home Screen app, remove the icon and re-add it from Safari (Share › Add to Home Screen).',
          ]
        : [
            'Tap the Page Menu / “aA” icon on the left side of Safari’s address bar.',
            'Tap Website Settings (or the “…” menu › Website Settings on iOS 18+).',
            'Set Microphone to Allow, then tap Done and retry in LinguaForge.',
            'If it is still blocked globally, open iOS Settings › Apps › Safari › Microphone (or Settings › Safari › Microphone on iOS 17) and choose Ask or Allow.',
          ],
    },
    {
      id: 'ios-audio',
      title: 'Fix Missing Audio or Silent Switch Muting',
      steps: [
        'Tap Unlock & Test Sound above inside the app — iOS blocks web audio until unlocked by a direct tap.',
        'Check the physical Ring/Silent switch (or Action Button Silent Mode) on the side of your iPhone and turn volume up.',
        'If using AirPods or Bluetooth headphones, confirm they are connected as the active audio output in Control Center.',
      ],
    },
    {
      id: 'ios-dictation',
      title: 'Enable Voice Dictation for OPI & Role-Play',
      steps: [
        'Open iOS Settings › General › Keyboard and turn on Enable Dictation.',
        'In iOS Settings › General › Keyboard › Keyboards, add Spanish or Portuguese so the iOS keyboard mic transcribes your target language accurately.',
        'If Safari’s built-in voice button ever pauses in the Home Screen app, tap the text box and use the iPhone keyboard’s microphone key.',
      ],
    },
    {
      id: 'ios-pwa',
      title: 'Home Screen App Notifications & Offline Storage',
      steps: [
        'iPhone & iPad notifications require iOS 16.4+ and only work when LinguaForge is opened from your Home Screen (Safari › Share › Add to Home Screen).',
        'iOS keeps separate permission prompts for Safari tabs vs. the Home Screen icon — allow Microphone once after adding to your Home Screen.',
        'Adding to your Home Screen and tapping Protect Offline Data helps stop iOS from clearing saved vocabulary and offline dictionary cache after 7 days of inactivity.',
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// Module-level session flags (remember successful in-session grants on iOS
// where navigator.permissions.query may not reflect recent getUserMedia grants)
// ---------------------------------------------------------------------------

let sessionAudioUnlocked = false;
let sessionMicState: 'granted' | 'denied' | null = null;
let sessionWakeLockGranted = false;

export function markSessionAudioUnlocked(): void {
  sessionAudioUnlocked = true;
}

export function isSessionAudioUnlocked(): boolean {
  return sessionAudioUnlocked;
}

export function resetPermissionSessionForTests(): void {
  sessionAudioUnlocked = false;
  sessionMicState = null;
  sessionWakeLockGranted = false;
}

function getSpeechRecognitionCtor(): unknown {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown};
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Sets navigator.audioSession.type on iOS 17+ so audio plays even when the hardware Silent switch is on.
 */
export function configureIosAudioSession(mode: 'playback' | 'play-and-record'): boolean {
  if (typeof navigator === 'undefined') return false;
  try {
    const session = (navigator as unknown as {audioSession?: {type: string}}).audioSession;
    if (session) {
      session.type = mode;
      return true;
    }
  } catch {
    // Not supported on this browser/OS version
  }
  return false;
}

/**
 * Queries every permission/capability state safely without triggering any browser prompt.
 */
export async function probeDevicePermissions(): Promise<DevicePermissionsSnapshot> {
  const env = detectEnv();
  const isIOS = env.platform === 'ios';
  const hasGetUserMedia =
    typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';

  let queriedMic: 'granted' | 'prompt' | 'denied' | null = null;
  if (hasGetUserMedia && typeof navigator !== 'undefined' && navigator.permissions?.query) {
    try {
      const status = await navigator.permissions.query({name: 'microphone' as PermissionName});
      if (status.state === 'granted' || status.state === 'prompt' || status.state === 'denied') {
        queriedMic = status.state;
        if (status.state === 'granted' || status.state === 'denied') {
          sessionMicState = status.state;
        }
      }
    } catch {
      // Older Safari / WebKit versions reject permissions.query({name: 'microphone'}) — fall back gracefully.
    }
  }

  const microphone = resolveMicrophoneState({
    secureContext: env.secureContext,
    hasGetUserMedia,
    queriedState: queriedMic,
    lastKnownState: sessionMicState,
  });

  const hasAudioOutput =
    typeof window !== 'undefined' &&
    (typeof Audio !== 'undefined' ||
      typeof window.AudioContext !== 'undefined' ||
      typeof (window as unknown as {webkitAudioContext?: unknown}).webkitAudioContext !== 'undefined' ||
      'speechSynthesis' in window);

  const audioPlayback = resolveAudioPlaybackState({
    hasAudioOutput,
    audioUnlocked: sessionAudioUnlocked,
  });

  const speechRecognition = resolveSpeechRecognitionState({
    hasSpeechRecognition: Boolean(getSpeechRecognitionCtor()),
    microphoneState: microphone,
    platform: env.platform,
    standalone: env.standalone,
  });

  const notificationSupport = getNotificationSupport();
  const notificationPermission = getBrowserNotificationPermission();
  const notifications = resolveNotificationPermissionState({
    support: notificationSupport,
    permission: notificationPermission,
  });

  let isPersisted: boolean | null = null;
  const hasStoragePersist =
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.persist === 'function' &&
    typeof navigator.storage?.persisted === 'function';
  if (hasStoragePersist) {
    try {
      isPersisted = await navigator.storage.persisted();
    } catch {
      isPersisted = null;
    }
  }
  const persistentStorage = resolveStorageState({hasStoragePersist, isPersisted});

  const hasWakeLock =
    typeof navigator !== 'undefined' &&
    Boolean((navigator as unknown as {wakeLock?: {request?: unknown}}).wakeLock?.request);
  const wakeLock = resolveWakeLockState({
    hasWakeLock,
    testedGranted: sessionWakeLockGranted,
  });

  return {
    env,
    isIOS,
    platformLabel: formatPlatformLabel(env),
    microphone,
    audioPlayback,
    speechRecognition,
    notifications,
    notificationSupport,
    persistentStorage,
    wakeLock,
  };
}

export interface MicRequestResult {
  ok: boolean;
  state: PermissionStatusState;
  stream?: MediaStream;
  message: string;
}

/**
 * Requests microphone access inside a user tap. If `keepStream` is false (default), immediately
 * stops all tracks so the iOS orange microphone indicator disappears right away.
 */
export async function requestMicrophonePermission(options?: {keepStream?: boolean}): Promise<MicRequestResult> {
  const env = detectEnv();
  if (!env.secureContext) {
    return {
      ok: false,
      state: 'insecure_context',
      message: describeMicError(null, env),
    };
  }
  if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getUserMedia !== 'function') {
    return {
      ok: false,
      state: 'unsupported',
      message: 'Microphone access is not available in this browser.',
    };
  }

  configureIosAudioSession('play-and-record');

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (firstErr) {
    // Some older iOS WebKit builds throw OverconstrainedError for constraint objects; retry plain {audio: true}.
    const errName =
      firstErr && typeof firstErr === 'object' && 'name' in firstErr ? String((firstErr as {name: unknown}).name) : '';
    if (errName === 'OverconstrainedError') {
      try {
        stream = await navigator.mediaDevices.getUserMedia({audio: true});
      } catch (retryErr) {
        const denied =
          retryErr instanceof DOMException &&
          (retryErr.name === 'NotAllowedError' || retryErr.name === 'PermissionDeniedError');
        if (denied) sessionMicState = 'denied';
        return {
          ok: false,
          state: denied ? 'denied' : 'prompt',
          message: describeMicError(retryErr, env),
        };
      }
    } else {
      const denied =
        errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || errName === 'SecurityError';
      if (denied) sessionMicState = 'denied';
      return {
        ok: false,
        state: denied ? 'denied' : 'prompt',
        message: describeMicError(firstErr, env),
      };
    }
  }

  sessionMicState = 'granted';
  if (!options?.keepStream) {
    stream.getTracks().forEach((t) => t.stop());
    return {
      ok: true,
      state: 'granted',
      message: 'Microphone permission granted and ready for voice calls and OPI practice.',
    };
  }
  return {
    ok: true,
    state: 'granted',
    stream,
    message: 'Microphone active — speak normally to verify your input level.',
  };
}

export interface AudioUnlockResult {
  ok: boolean;
  audioSessionConfigured: boolean;
  message: string;
}

/**
 * Unlocks iOS/mobile audio playback inside a direct user tap:
 * 1. Configures navigator.audioSession ('play-and-record' or 'playback') for silent-switch resilience
 * 2. Primes the shared HTMLAudioElement used by natural neural TTS
 * 3. Unlocks browser speechSynthesis with a silent utterance
 * 4. Resumes Web AudioContext and plays a gentle confirmation chime (when `playChime` is true)
 */
export async function unlockAndTestAudioPlayback(options?: {playChime?: boolean}): Promise<AudioUnlockResult> {
  const playChime = options?.playChime !== false;
  const audioSessionConfigured = configureIosAudioSession('play-and-record') || configureIosAudioSession('playback');

  primeNaturalAudioElement();

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      const silent = new SpeechSynthesisUtterance('');
      silent.volume = 0;
      window.speechSynthesis.speak(silent);
    } catch {
      // Ignore speechSynthesis unlock errors
    }
  }

  let webAudioOk = false;
  if (typeof window !== 'undefined') {
    const AudioCtx =
      window.AudioContext || (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (AudioCtx) {
      let ctx: AudioContext | null = null;
      try {
        ctx = new AudioCtx();
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        webAudioOk = ctx.state === 'running';
        if (playChime && webAudioOk) {
          const now = ctx.currentTime;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(587.33, now); // D5
          osc.frequency.setValueAtTime(880, now + 0.08); // A5
          gain.gain.setValueAtTime(0.001, now);
          gain.gain.exponentialRampToValueAtTime(0.09, now + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now);
          osc.stop(now + 0.24);
          await new Promise<void>((resolve) => {
            window.setTimeout(resolve, 260);
          });
        }
      } catch {
        // Fallback: HTMLAudioElement was already primed
      } finally {
        if (ctx) {
          void ctx.close().catch(() => {});
        }
      }
    }
  }

  sessionAudioUnlocked = true;
  return {
    ok: true,
    audioSessionConfigured,
    message: playChime
      ? webAudioOk
        ? 'Speaker audio unlocked and test tone played. If you did not hear a chime, check your iPhone Silent switch or volume.'
        : 'Speaker audio unlocked for AI voice playback.'
      : 'Speaker audio unlocked for AI voice playback.',
  };
}

export async function requestPersistentStorage(): Promise<{
  ok: boolean;
  state: PermissionStatusState;
  message: string;
}> {
  if (typeof navigator === 'undefined' || typeof navigator.storage?.persist !== 'function') {
    return {
      ok: false,
      state: 'unsupported',
      message: 'This browser manages offline storage automatically.',
    };
  }
  try {
    const granted = await navigator.storage.persist();
    return granted
      ? {
          ok: true,
          state: 'granted',
          message: 'Offline storage is protected against automatic browser eviction.',
        }
      : {
          ok: false,
          state: 'prompt',
          message:
            'Browser kept standard storage mode. Adding LinguaForge to your Home Screen also protects local data on iOS.',
        };
  } catch {
    return {
      ok: false,
      state: 'unsupported',
      message: 'Could not request persistent storage on this browser.',
    };
  }
}

export async function testScreenWakeLock(): Promise<{
  ok: boolean;
  state: PermissionStatusState;
  message: string;
}> {
  const wakeLock = (
    typeof navigator !== 'undefined'
      ? (navigator as unknown as {wakeLock?: {request: (type: 'screen') => Promise<{release: () => Promise<void>}>}})
          .wakeLock
      : undefined
  );
  if (!wakeLock?.request) {
    return {
      ok: false,
      state: 'unsupported',
      message: 'Screen Wake Lock is unavailable in this browser. Keep your screen awake manually during long calls.',
    };
  }
  try {
    const sentinel = await wakeLock.request('screen');
    await sentinel.release().catch(() => {});
    sessionWakeLockGranted = true;
    return {
      ok: true,
      state: 'granted',
      message: 'Screen Wake Lock is active — your screen will stay awake during live voice and OPI sessions.',
    };
  } catch {
    return {
      ok: false,
      state: 'prompt',
      message:
        'Screen Wake Lock was paused by the device (often caused by iPhone Low Power Mode). Voice sessions still work.',
    };
  }
}

export async function requestNotificationsFromCenter(): Promise<{
  ok: boolean;
  state: PermissionStatusState;
  permission: BrowserNotificationPermissionState;
  message: string;
}> {
  const support = getNotificationSupport();
  if (support === 'ios_install_required') {
    return {
      ok: false,
      state: 'ios_install_required',
      permission: 'unsupported',
      message:
        'On iPhone and iPad, install LinguaForge to your Home Screen first (Share › Add to Home Screen, iOS 16.4+), then open it from the icon to enable notifications.',
    };
  }
  if (support === 'unsupported') {
    return {
      ok: false,
      state: 'unsupported',
      permission: 'unsupported',
      message: 'System notifications are unavailable in this browser. In-app review reminders still work.',
    };
  }
  const permission = await requestBrowserNotificationPermission();
  const state = resolveNotificationPermissionState({support, permission});
  if (permission === 'granted') {
    return {
      ok: true,
      state,
      permission,
      message: 'Notifications allowed for overdue vocabulary review reminders.',
    };
  }
  if (permission === 'denied') {
    return {
      ok: false,
      state,
      permission,
      message: 'Notifications are blocked for this site. Re-enable them in iPhone or browser Settings.',
    };
  }
  return {
    ok: false,
    state,
    permission,
    message: 'Notification prompt was dismissed. You can allow them anytime here.',
  };
}

export interface MicMonitorHandle {
  stop: () => void;
}

/**
 * Starts a lightweight live RMS level monitor on an active MediaStream so the user
 * can visually verify their iPhone/iPad microphone is picking up speech.
 */
export function startMicLevelMonitor(stream: MediaStream, onLevel: (level: number) => void): MicMonitorHandle {
  let stopped = false;
  let rafId: number | null = null;
  let ctx: AudioContext | null = null;

  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (AudioCtx) {
      ctx = new AudioCtx();
      void ctx.resume().catch(() => {});
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const buffer = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        if (stopped) return;
        analyser.getByteTimeDomainData(buffer);
        let sumSq = 0;
        for (let i = 0; i < buffer.length; i++) {
          const centered = (buffer[i] - 128) / 128;
          sumSq += centered * centered;
        }
        const rms = Math.sqrt(sumSq / buffer.length);
        onLevel(Math.min(1, rms * 5));
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }
  } catch {
    onLevel(0);
  }

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (ctx) void ctx.close().catch(() => {});
      stream.getTracks().forEach((t) => t.stop());
      onLevel(0);
    },
  };
}
