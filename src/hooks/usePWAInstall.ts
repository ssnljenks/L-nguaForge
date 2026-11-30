import {useCallback, useSyncExternalStore} from 'react';
import {detectPwaEnvironment, resolvePwaInstallMode, type PwaInstallMode} from '../utils/pwaInstallLogic';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{outcome: 'accepted' | 'dismissed'; platform: string}>;
}

interface PwaStoreSnapshot {
  isInstallable: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  isIOSSafari: boolean;
  isAndroid: boolean;
  isMobile: boolean;
  installMode: PwaInstallMode;
}

const SERVER_SNAPSHOT: PwaStoreSnapshot = {
  isInstallable: false,
  isInstalled: false,
  isIOS: false,
  isIOSSafari: false,
  isAndroid: false,
  isMobile: false,
  installMode: 'desktop_manual',
};

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installedOverride = false;
let listenersInstalled = false;
const subscribers = new Set<() => void>();

function readCurrentSnapshot(): PwaStoreSnapshot {
  if (typeof window === 'undefined') return SERVER_SNAPSHOT;
  const isStandalone =
    installedOverride ||
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (window.navigator as unknown as {standalone?: boolean}).standalone === true;

  const env = detectPwaEnvironment({
    userAgent: window.navigator.userAgent ?? '',
    maxTouchPoints: window.navigator.maxTouchPoints ?? 0,
    isStandalone,
    viewportWidth: window.innerWidth ?? 0,
  });

  const hasDeferredPrompt = Boolean(deferredPrompt);
  const installMode = resolvePwaInstallMode({
    hasDeferredPrompt,
    isIOS: env.isIOS,
    isIOSSafari: env.isIOSSafari,
    isAndroid: env.isAndroid,
    isMobile: env.isMobile,
  });

  return {
    isInstallable: hasDeferredPrompt,
    isInstalled: env.isInstalled,
    isIOS: env.isIOS,
    isIOSSafari: env.isIOSSafari,
    isAndroid: env.isAndroid,
    isMobile: env.isMobile,
    installMode,
  };
}

let cachedSnapshot: PwaStoreSnapshot = typeof window === 'undefined' ? SERVER_SNAPSHOT : readCurrentSnapshot();

function notifyIfChanged() {
  const next = readCurrentSnapshot();
  if (
    next.isInstallable === cachedSnapshot.isInstallable &&
    next.isInstalled === cachedSnapshot.isInstalled &&
    next.isIOS === cachedSnapshot.isIOS &&
    next.isIOSSafari === cachedSnapshot.isIOSSafari &&
    next.isAndroid === cachedSnapshot.isAndroid &&
    next.isMobile === cachedSnapshot.isMobile &&
    next.installMode === cachedSnapshot.installMode
  ) {
    return;
  }
  cachedSnapshot = next;
  for (const listener of subscribers) {
    listener();
  }
}

function ensureGlobalPwaListeners() {
  if (listenersInstalled || typeof window === 'undefined') return;
  listenersInstalled = true;

  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    notifyIfChanged();
  });

  window.addEventListener('appinstalled', () => {
    installedOverride = true;
    deferredPrompt = null;
    notifyIfChanged();
  });

  const standaloneMedia = window.matchMedia?.('(display-mode: standalone)');
  standaloneMedia?.addEventListener?.('change', notifyIfChanged);
  window.addEventListener('resize', notifyIfChanged);
}

// Capture beforeinstallprompt immediately on module load so early browser events are never missed.
ensureGlobalPwaListeners();

function subscribePwa(listener: () => void): () => void {
  ensureGlobalPwaListeners();
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

function getPwaSnapshot(): PwaStoreSnapshot {
  return cachedSnapshot;
}

function getServerPwaSnapshot(): PwaStoreSnapshot {
  return SERVER_SNAPSHOT;
}

export function usePWAInstall() {
  const state = useSyncExternalStore(subscribePwa, getPwaSnapshot, getServerPwaSnapshot);

  const install = useCallback(async () => {
    if (!deferredPrompt) return false;
    const promptEvent = deferredPrompt;
    try {
      await promptEvent.prompt();
      const {outcome} = await promptEvent.userChoice;
      if (outcome === 'accepted') {
        installedOverride = true;
        deferredPrompt = null;
        notifyIfChanged();
        return true;
      }
      // Browser beforeinstallprompt events are single-use after prompt() resolves.
      deferredPrompt = null;
      notifyIfChanged();
      return false;
    } catch {
      return false;
    }
  }, []);

  return {
    ...state,
    install,
  };
}

function subscribeOnline(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}

function getOnlineSnapshot(): boolean {
  return typeof navigator !== 'undefined' ? navigator.onLine : true;
}

export function useOnlineStatus() {
  return useSyncExternalStore(subscribeOnline, getOnlineSnapshot, () => true);
}
