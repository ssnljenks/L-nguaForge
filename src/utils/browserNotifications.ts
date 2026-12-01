import {detectPwaEnvironment} from './pwaInstallLogic.ts';

/**
 * Review reminders as system notifications.
 *
 * Android Chrome and iPhone home-screen apps don't allow `new Notification()` (Chrome throws "Illegal
 * constructor"); notifications must come from the service worker (`registration.showNotification`). That is used
 * whenever a service worker is registered; the constructor is only a fallback for desktop browsers without one.
 * Taps are handled in public/sw-notifications.js, which focuses or opens the app on Vocab › Recall.
 *
 * There is no push server: reminders are checked while LinguaForge is open or running in the background. A fully
 * closed app (or an iPhone app the system has suspended) can't send one; the in-app reminder covers the next visit.
 */

export type BrowserNotificationPermissionState = NotificationPermission | 'unsupported';

/**
 * - supported: this browser can show reminders.
 * - ios_install_required: iPhone/iPad Safari tab; notifications only work from the home-screen app (iOS 16.4+).
 * - unsupported: no notification support (or an iOS version before 16.4).
 */
export type NotificationSupport = 'supported' | 'ios_install_required' | 'unsupported';

export const NOTIFICATION_CLICK_MESSAGE = 'linguaforge:notification-click';
export const NOTIFICATION_OPEN_PARAM = 'open';
export const NOTIFICATION_OPEN_VOCAB_RECALL = 'vocab-recall';

export function detectNotificationSupport(env: {
  hasNotification: boolean;
  hasServiceWorker: boolean;
  isIOS: boolean;
  isStandalone: boolean;
}): NotificationSupport {
  if (env.isIOS) {
    if (!env.isStandalone) return 'ios_install_required';
    return env.hasNotification && env.hasServiceWorker ? 'supported' : 'unsupported';
  }
  return env.hasNotification ? 'supported' : 'unsupported';
}

export function getNotificationSupport(): NotificationSupport {
  if (typeof window === 'undefined') return 'unsupported';
  const nav = window.navigator as Navigator & {standalone?: boolean};
  const isStandalone = nav.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches === true;
  const {isIOS} = detectPwaEnvironment({
    userAgent: nav.userAgent ?? '',
    maxTouchPoints: nav.maxTouchPoints ?? 0,
    isStandalone,
  });
  return detectNotificationSupport({
    hasNotification: 'Notification' in window,
    hasServiceWorker: 'serviceWorker' in nav,
    isIOS,
    isStandalone,
  });
}

export function isBrowserNotificationSupported(): boolean {
  return getNotificationSupport() === 'supported';
}

export function getBrowserNotificationPermission(): BrowserNotificationPermissionState {
  if (!isBrowserNotificationSupported()) return 'unsupported';
  try {
    return Notification.permission;
  } catch {
    return 'unsupported';
  }
}

/** Asks for permission. Call only from a tap: browsers ignore or penalise unprompted requests. */
export async function requestBrowserNotificationPermission(): Promise<BrowserNotificationPermissionState> {
  if (!isBrowserNotificationSupported()) return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return getBrowserNotificationPermission();
  }
}

type ShowNotification = (title: string, options: NotificationOptions & {data?: unknown}) => Promise<void>;

async function getServiceWorkerShow(): Promise<ShowNotification | null> {
  try {
    const sw = (globalThis.navigator as Navigator | undefined)?.serviceWorker;
    const registration = sw ? await sw.getRegistration() : undefined;
    if (!registration) return null;
    return (title, options) => registration.showNotification(title, options);
  } catch {
    return null;
  }
}

/**
 * Shows a reminder: through the service worker when one is registered (required on Android and iPhone), else the
 * Notification constructor (desktop). Resolves false if nothing could be shown.
 */
export async function dispatchBrowserNotification(params: {
  title: string;
  body: string;
  tag: string;
  onClick?: () => void;
  /** Test seam. */
  showViaServiceWorker?: ShowNotification | null;
}): Promise<boolean> {
  if (getBrowserNotificationPermission() !== 'granted') return false;
  const options = {
    body: params.body,
    tag: params.tag,
    icon: '/pwa-192x192.png',
    data: {open: NOTIFICATION_OPEN_VOCAB_RECALL},
  };
  const show = params.showViaServiceWorker !== undefined ? params.showViaServiceWorker : await getServiceWorkerShow();
  if (show) {
    try {
      await show(params.title, options);
      return true;
    } catch {
      // Fall through to the constructor (desktop browsers).
    }
  }
  try {
    const notification = new Notification(params.title, options);
    notification.onclick = () => {
      try {
        window.focus();
      } catch {
        // Ignore focus errors inside restricted iframes.
      }
      params.onClick?.();
      notification.close();
    };
    return true;
  } catch {
    return false;
  }
}

/** Runs `onOpen` when a reminder tap (handled by the service worker) asks this page to open Vocab › Recall. */
export function listenForNotificationClicks(onOpen: () => void): () => void {
  const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
  if (!sw) return () => {};
  const handler = (event: MessageEvent) => {
    const data = event.data as {type?: string; open?: string} | null;
    if (data?.type === NOTIFICATION_CLICK_MESSAGE && data.open === NOTIFICATION_OPEN_VOCAB_RECALL) onOpen();
  };
  sw.addEventListener('message', handler);
  return () => sw.removeEventListener('message', handler);
}
