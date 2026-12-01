import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectNotificationSupport,
  dispatchBrowserNotification,
  getNotificationSupport,
  NOTIFICATION_OPEN_VOCAB_RECALL,
} from './browserNotifications.ts';

test('support: iPhone needs the home-screen app; Android and desktop need the Notification API', () => {
  const base = {hasNotification: true, hasServiceWorker: true, isIOS: false, isStandalone: false};
  assert.equal(detectNotificationSupport(base), 'supported', 'Android Chrome tab');
  assert.equal(detectNotificationSupport({...base, isIOS: true}), 'ios_install_required', 'iPhone Safari tab');
  assert.equal(
    detectNotificationSupport({...base, isIOS: true, hasNotification: false}),
    'ios_install_required',
    'Safari tabs have no Notification API at all'
  );
  assert.equal(detectNotificationSupport({...base, isIOS: true, isStandalone: true}), 'supported', 'iOS 16.4+ app');
  assert.equal(
    detectNotificationSupport({...base, isIOS: true, isStandalone: true, hasNotification: false}),
    'unsupported',
    'older iOS home-screen app'
  );
  assert.equal(detectNotificationSupport({...base, hasNotification: false}), 'unsupported');
});

/** A browser-like global: Android Chrome (constructor throws) unless `constructorWorks`. */
function installBrowser(opts: {permission: NotificationPermission; constructorWorks: boolean; ua?: string}) {
  const g = globalThis as Record<string, unknown>;
  const saved = {window: g.window, Notification: g.Notification};
  const constructed: string[] = [];
  class FakeNotification {
    static permission = opts.permission;
    onclick: (() => void) | null = null;
    constructor(title: string) {
      if (!opts.constructorWorks) throw new TypeError("Failed to construct 'Notification': Illegal constructor.");
      constructed.push(title);
    }
    close() {}
  }
  g.Notification = FakeNotification;
  g.window = {
    Notification: FakeNotification,
    navigator: {userAgent: opts.ua ?? 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131 Mobile', maxTouchPoints: 5},
    matchMedia: () => ({matches: false}),
    focus: () => {},
  };
  return {
    constructed,
    restore: () => {
      g.window = saved.window;
      g.Notification = saved.Notification;
    },
  };
}

test('reminders go through the service worker (Android, iPhone app), with the tap target in data', async () => {
  const browser = installBrowser({permission: 'granted', constructorWorks: false});
  try {
    assert.equal(getNotificationSupport(), 'supported');
    const shown: Array<{title: string; options: {tag?: string; data?: unknown}}> = [];
    const sent = await dispatchBrowserNotification({
      title: '3 cards due',
      body: 'Review now',
      tag: 'vocab-es',
      showViaServiceWorker: async (title, options) => {
        shown.push({title, options});
      },
    });
    assert.equal(sent, true);
    assert.equal(shown.length, 1);
    assert.equal(shown[0].options.tag, 'vocab-es');
    assert.deepEqual(shown[0].options.data, {open: NOTIFICATION_OPEN_VOCAB_RECALL});
    assert.equal(browser.constructed.length, 0, 'the constructor (which throws on Android) is not used');

    // No service worker on Android: the constructor throws, so it reports false instead of claiming success.
    assert.equal(
      await dispatchBrowserNotification({title: 't', body: 'b', tag: 'x', showViaServiceWorker: null}),
      false
    );
  } finally {
    browser.restore();
  }
});

test('desktop without a service worker falls back to the constructor; no permission means nothing is shown', async () => {
  const desktop = installBrowser({
    permission: 'granted',
    constructorWorks: true,
    ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/131',
  });
  try {
    assert.equal(
      await dispatchBrowserNotification({title: 'Due', body: 'b', tag: 'x', showViaServiceWorker: null}),
      true
    );
    assert.deepEqual(desktop.constructed, ['Due']);
  } finally {
    desktop.restore();
  }

  const notAsked = installBrowser({permission: 'default', constructorWorks: true});
  let called = false;
  try {
    const sent = await dispatchBrowserNotification({
      title: 't',
      body: 'b',
      tag: 'x',
      showViaServiceWorker: async () => {
        called = true;
      },
    });
    assert.equal(sent, false);
    assert.equal(called, false);
  } finally {
    notAsked.restore();
  }
});

test('an iPhone Safari tab reports that the home-screen app is needed', () => {
  const iphone = installBrowser({
    permission: 'default',
    constructorWorks: false,
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1',
  });
  try {
    assert.equal(getNotificationSupport(), 'ios_install_required');
  } finally {
    iphone.restore();
  }
});
