export const PWA_INSTALL_DISMISSED_STORAGE_KEY = 'linguaforge_pwa_prompt_dismissed_v1';

export type PwaInstallMode = 'native' | 'ios_safari' | 'ios_other' | 'android_manual' | 'desktop_manual';

export interface PwaEnvironment {
  isInstalled: boolean;
  isIOS: boolean;
  isIOSSafari: boolean;
  isAndroid: boolean;
  isMobile: boolean;
}

export interface DetectPwaEnvironmentInput {
  userAgent: string;
  maxTouchPoints?: number;
  isStandalone?: boolean;
  viewportWidth?: number;
}

/**
 * Pure platform & mobile detection for PWA install flows.
 * Handles iPhones, iPads (including iPadOS reporting Macintosh with touch points),
 * iOS Safari vs third-party/in-app iOS browsers, Android, and narrow touch viewports.
 */
export function detectPwaEnvironment({
  userAgent,
  maxTouchPoints = 0,
  isStandalone = false,
  viewportWidth = 0,
}: DetectPwaEnvironmentInput): PwaEnvironment {
  const ua = userAgent || '';
  const isAppleTouchDevice = /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && maxTouchPoints > 1);
  const isAndroid = /android/i.test(ua);
  const isMobileUa = /mobile|phone|webos|blackberry|iemobile|opera mini/i.test(ua);
  const isNarrowTouch = maxTouchPoints > 0 && viewportWidth > 0 && viewportWidth < 768;
  const isMobile = isAppleTouchDevice || isAndroid || isMobileUa || isNarrowTouch;

  // On iOS, Safari includes "Safari" without CriOS (Chrome), FxiOS (Firefox), EdgiOS (Edge), OPiOS, or common in-app webviews.
  const isThirdPartyIOSBrowser = /crios|fxios|edgios|opios|duckduckgo|fbav|fban|instagram|line\/|twitter|gsa\//i.test(
    ua
  );
  const isIOSSafari = isAppleTouchDevice && /safari/i.test(ua) && !isThirdPartyIOSBrowser;

  return {
    isInstalled: Boolean(isStandalone),
    isIOS: isAppleTouchDevice,
    isIOSSafari,
    isAndroid,
    isMobile,
  };
}

export function resolvePwaInstallMode(params: {
  hasDeferredPrompt: boolean;
  isIOS: boolean;
  isIOSSafari: boolean;
  isAndroid: boolean;
  isMobile: boolean;
}): PwaInstallMode {
  if (params.hasDeferredPrompt) return 'native';
  if (params.isIOS) return params.isIOSSafari ? 'ios_safari' : 'ios_other';
  if (params.isAndroid || params.isMobile) return 'android_manual';
  return 'desktop_manual';
}

export interface FirstVisitInstallPromptInput {
  isInstalled: boolean;
  dismissed: boolean;
  isAutostart: boolean;
  dataSafetyAck: boolean;
  hasDeferredPrompt: boolean;
  isMobile: boolean;
  isIOS: boolean;
}

/**
 * Determines whether the automatic first-visit install popup should appear.
 * Shows right after Data Safety is acknowledged on phones (iOS or Android) or whenever
 * the browser exposes a native beforeinstallprompt event, unless already installed or dismissed.
 */
export function shouldShowFirstVisitInstallPrompt(input: FirstVisitInstallPromptInput): boolean {
  if (input.isInstalled || input.dismissed || input.isAutostart || !input.dataSafetyAck) {
    return false;
  }
  return input.hasDeferredPrompt || input.isMobile || input.isIOS;
}
