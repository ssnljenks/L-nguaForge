/**
 * Detects iOS / iPhone safe-area edge cases where WebKit under-reports or returns 0px for
 * env(safe-area-inset-top) (common on Dynamic Island iPhone Pro Max models in standalone
 * Home Screen PWAs and iOS 18+ Safari), and sets lightweight data attributes on <html> so
 * CSS can guarantee clean top clearance without double-padding non-iOS or landscape views.
 */

export interface IosSafeAreaInput {
  userAgent: string;
  maxTouchPoints: number;
  isStandalone: boolean;
  innerWidth: number;
  innerHeight: number;
  screenWidth: number;
  screenHeight: number;
}

export interface IosSafeAreaAttributes {
  isIos: boolean;
  isIosTopCover: boolean;
}

export function resolveIosSafeAreaAttributes(input: IosSafeAreaInput): IosSafeAreaAttributes {
  const ua = input.userAgent || '';
  const isIPhoneOrIPod = /iphone|ipod/i.test(ua);
  const isIPad = /ipad/i.test(ua) || (/macintosh/i.test(ua) && input.maxTouchPoints > 1);
  const isIos = isIPhoneOrIPod || isIPad;

  if (!isIos) {
    return {isIos: false, isIosTopCover: false};
  }

  const isPortrait = input.innerHeight > input.innerWidth;
  const maxScreenDim = Math.max(input.screenWidth, input.screenHeight);
  const isFaceIdOrDynamicIslandIPhone = isIPhoneOrIPod && maxScreenDim >= 812;

  // When an iPhone Home Screen PWA runs edge-to-edge behind the Dynamic Island/status bar
  // (e.g., black-translucent WebClips), innerHeight spans virtually the entire physical screen
  // height. When iOS reserves a solid status bar above the webview, innerHeight is ~44-64px shorter.
  const spansBehindStatusBar = input.isStandalone && isPortrait && input.innerHeight >= maxScreenDim - 24;

  return {
    isIos: true,
    isIosTopCover: isFaceIdOrDynamicIslandIPhone && spansBehindStatusBar,
  };
}

export function installIosSafeAreaSync(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  const sync = () => {
    const isStandalone =
      window.matchMedia?.('(display-mode: standalone)').matches === true ||
      (window.navigator as unknown as {standalone?: boolean}).standalone === true;

    const attrs = resolveIosSafeAreaAttributes({
      userAgent: window.navigator.userAgent ?? '',
      maxTouchPoints: window.navigator.maxTouchPoints ?? 0,
      isStandalone,
      innerWidth: window.innerWidth ?? 0,
      innerHeight: window.innerHeight ?? 0,
      screenWidth: window.screen?.width ?? 0,
      screenHeight: window.screen?.height ?? 0,
    });

    const root = document.documentElement;
    if (attrs.isIos) {
      root.dataset.ios = 'true';
    } else {
      delete root.dataset.ios;
    }

    if (attrs.isIosTopCover) {
      root.dataset.iosTopCover = 'true';
    } else {
      delete root.dataset.iosTopCover;
    }
  };

  sync();
  window.addEventListener('resize', sync);
  window.addEventListener('orientationchange', sync);
  window.visualViewport?.addEventListener?.('resize', sync);

  return () => {
    window.removeEventListener('resize', sync);
    window.removeEventListener('orientationchange', sync);
    window.visualViewport?.removeEventListener?.('resize', sync);
  };
}
