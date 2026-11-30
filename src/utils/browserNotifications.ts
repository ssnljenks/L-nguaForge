export type BrowserNotificationPermissionState = NotificationPermission | 'unsupported';

export function isBrowserNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getBrowserNotificationPermission(): BrowserNotificationPermissionState {
  if (!isBrowserNotificationSupported()) return 'unsupported';
  try {
    return Notification.permission;
  } catch {
    return 'unsupported';
  }
}

export async function requestBrowserNotificationPermission(): Promise<BrowserNotificationPermissionState> {
  if (!isBrowserNotificationSupported()) return 'unsupported';
  try {
    const result = await Notification.requestPermission();
    return result;
  } catch {
    return getBrowserNotificationPermission();
  }
}

export function dispatchBrowserNotification(params: {
  title: string;
  body: string;
  tag: string;
  onClick?: () => void;
}): boolean {
  if (getBrowserNotificationPermission() !== 'granted') return false;
  try {
    const notification = new Notification(params.title, {
      body: params.body,
      tag: params.tag,
    });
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
