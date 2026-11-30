import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectPwaEnvironment,
  resolvePwaInstallMode,
  shouldShowFirstVisitInstallPrompt,
} from './pwaInstallLogic.ts';

test('detectPwaEnvironment identifies iOS Safari, iOS Chrome, iPadOS, Android, and desktop accurately', () => {
  const iphoneSafari = detectPwaEnvironment({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    maxTouchPoints: 5,
    viewportWidth: 390,
  });
  assert.equal(iphoneSafari.isIOS, true);
  assert.equal(iphoneSafari.isIOSSafari, true);
  assert.equal(iphoneSafari.isMobile, true);
  assert.equal(iphoneSafari.isAndroid, false);

  const iphoneChrome = detectPwaEnvironment({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
    maxTouchPoints: 5,
    viewportWidth: 390,
  });
  assert.equal(iphoneChrome.isIOS, true);
  assert.equal(iphoneChrome.isIOSSafari, false);
  assert.equal(iphoneChrome.isMobile, true);

  const ipadDesktopUa = detectPwaEnvironment({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    maxTouchPoints: 5,
    viewportWidth: 820,
  });
  assert.equal(ipadDesktopUa.isIOS, true);
  assert.equal(ipadDesktopUa.isIOSSafari, true);
  assert.equal(ipadDesktopUa.isMobile, true);

  const androidChrome = detectPwaEnvironment({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
    maxTouchPoints: 5,
    viewportWidth: 412,
  });
  assert.equal(androidChrome.isAndroid, true);
  assert.equal(androidChrome.isMobile, true);
  assert.equal(androidChrome.isIOS, false);

  const desktopChrome = detectPwaEnvironment({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    maxTouchPoints: 0,
    viewportWidth: 1440,
  });
  assert.equal(desktopChrome.isMobile, false);
  assert.equal(desktopChrome.isIOS, false);
  assert.equal(desktopChrome.isAndroid, false);
});

test('resolvePwaInstallMode prefers native prompt when available and falls back by platform', () => {
  assert.equal(
    resolvePwaInstallMode({
      hasDeferredPrompt: true,
      isIOS: false,
      isIOSSafari: false,
      isAndroid: true,
      isMobile: true,
    }),
    'native'
  );
  assert.equal(
    resolvePwaInstallMode({
      hasDeferredPrompt: false,
      isIOS: true,
      isIOSSafari: true,
      isAndroid: false,
      isMobile: true,
    }),
    'ios_safari'
  );
  assert.equal(
    resolvePwaInstallMode({
      hasDeferredPrompt: false,
      isIOS: true,
      isIOSSafari: false,
      isAndroid: false,
      isMobile: true,
    }),
    'ios_other'
  );
  assert.equal(
    resolvePwaInstallMode({
      hasDeferredPrompt: false,
      isIOS: false,
      isIOSSafari: false,
      isAndroid: true,
      isMobile: true,
    }),
    'android_manual'
  );
  assert.equal(
    resolvePwaInstallMode({
      hasDeferredPrompt: false,
      isIOS: false,
      isIOSSafari: false,
      isAndroid: false,
      isMobile: false,
    }),
    'desktop_manual'
  );
});

test('shouldShowFirstVisitInstallPrompt sequences after data safety and suppresses when installed or dismissed', () => {
  const mobileBase = {
    isInstalled: false,
    dismissed: false,
    isAutostart: false,
    dataSafetyAck: true,
    hasDeferredPrompt: false,
    isMobile: true,
    isIOS: false,
  };

  assert.equal(shouldShowFirstVisitInstallPrompt(mobileBase), true);
  assert.equal(shouldShowFirstVisitInstallPrompt({...mobileBase, dataSafetyAck: false}), false);
  assert.equal(shouldShowFirstVisitInstallPrompt({...mobileBase, isInstalled: true}), false);
  assert.equal(shouldShowFirstVisitInstallPrompt({...mobileBase, dismissed: true}), false);
  assert.equal(shouldShowFirstVisitInstallPrompt({...mobileBase, isAutostart: true}), false);

  // Desktop without native prompt stays quiet; desktop WITH native prompt shows.
  assert.equal(
    shouldShowFirstVisitInstallPrompt({...mobileBase, isMobile: false, isIOS: false, hasDeferredPrompt: false}),
    false
  );
  assert.equal(
    shouldShowFirstVisitInstallPrompt({...mobileBase, isMobile: false, isIOS: false, hasDeferredPrompt: true}),
    true
  );
});
