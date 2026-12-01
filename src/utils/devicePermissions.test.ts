import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPlatformLabel,
  getIosTroubleshootingSteps,
  resolveAudioPlaybackState,
  resolveMicrophoneState,
  resolveNotificationPermissionState,
  resolveSpeechRecognitionState,
  resolveStorageState,
  resolveWakeLockState,
  summarizePermissionReadiness,
  type DevicePermissionsSnapshot,
} from './devicePermissions.ts';

test('formatPlatformLabel distinguishes iPhone/iPad Safari vs Home Screen App vs Android & Desktop', () => {
  assert.equal(formatPlatformLabel({platform: 'ios', standalone: false}), 'iPhone / iPad · Safari');
  assert.equal(formatPlatformLabel({platform: 'ios', standalone: true}), 'iPhone / iPad · Home Screen App');
  assert.equal(formatPlatformLabel({platform: 'android', standalone: false}), 'Android · Mobile Browser');
  assert.equal(formatPlatformLabel({platform: 'android', standalone: true}), 'Android · Installed App');
  assert.equal(formatPlatformLabel({platform: 'desktop', standalone: false}), 'Desktop · Browser');
});

test('resolveMicrophoneState handles HTTPS, unsupported browsers, Safari missing Permissions API, and session cache', () => {
  assert.equal(
    resolveMicrophoneState({secureContext: false, hasGetUserMedia: true, queriedState: 'prompt'}),
    'insecure_context'
  );
  assert.equal(
    resolveMicrophoneState({secureContext: true, hasGetUserMedia: false, queriedState: null}),
    'unsupported'
  );
  assert.equal(
    resolveMicrophoneState({secureContext: true, hasGetUserMedia: true, queriedState: 'granted'}),
    'granted'
  );
  assert.equal(resolveMicrophoneState({secureContext: true, hasGetUserMedia: true, queriedState: 'denied'}), 'denied');
  // iOS Safari where Permissions API throws (queriedState=null), but user already granted in-session
  assert.equal(
    resolveMicrophoneState({
      secureContext: true,
      hasGetUserMedia: true,
      queriedState: null,
      lastKnownState: 'granted',
    }),
    'granted'
  );
  assert.equal(
    resolveMicrophoneState({secureContext: true, hasGetUserMedia: true, queriedState: null, lastKnownState: null}),
    'prompt'
  );
});

test('resolveAudioPlaybackState reflects tap-to-unlock requirement', () => {
  assert.equal(resolveAudioPlaybackState({hasAudioOutput: false, audioUnlocked: false}), 'unsupported');
  assert.equal(resolveAudioPlaybackState({hasAudioOutput: true, audioUnlocked: false}), 'prompt');
  assert.equal(resolveAudioPlaybackState({hasAudioOutput: true, audioUnlocked: true}), 'granted');
});

test('resolveSpeechRecognitionState accounts for iOS Home Screen caveats and mic state', () => {
  assert.equal(
    resolveSpeechRecognitionState({
      hasSpeechRecognition: false,
      microphoneState: 'granted',
      platform: 'ios',
      standalone: false,
    }),
    'unsupported'
  );
  assert.equal(
    resolveSpeechRecognitionState({
      hasSpeechRecognition: true,
      microphoneState: 'denied',
      platform: 'ios',
      standalone: false,
    }),
    'denied'
  );
  assert.equal(
    resolveSpeechRecognitionState({
      hasSpeechRecognition: true,
      microphoneState: 'granted',
      platform: 'ios',
      standalone: true,
    }),
    'prompt',
    'iOS standalone keeps speech recognition in prompt/caution state until verified'
  );
  assert.equal(
    resolveSpeechRecognitionState({
      hasSpeechRecognition: true,
      microphoneState: 'granted',
      platform: 'ios',
      standalone: false,
    }),
    'granted'
  );
  assert.equal(
    resolveSpeechRecognitionState({
      hasSpeechRecognition: true,
      microphoneState: 'granted',
      platform: 'ios',
      standalone: true,
      lastErrorCode: 'service-not-allowed',
    }),
    'denied'
  );
});

test('resolveNotificationPermissionState, storage, and wake lock resolvers', () => {
  assert.equal(
    resolveNotificationPermissionState({support: 'ios_install_required', permission: 'unsupported'}),
    'ios_install_required'
  );
  assert.equal(resolveNotificationPermissionState({support: 'supported', permission: 'granted'}), 'granted');
  assert.equal(resolveNotificationPermissionState({support: 'supported', permission: 'denied'}), 'denied');
  assert.equal(resolveNotificationPermissionState({support: 'supported', permission: 'default'}), 'prompt');

  assert.equal(resolveStorageState({hasStoragePersist: false, isPersisted: null}), 'unsupported');
  assert.equal(resolveStorageState({hasStoragePersist: true, isPersisted: false}), 'prompt');
  assert.equal(resolveStorageState({hasStoragePersist: true, isPersisted: true}), 'granted');

  assert.equal(resolveWakeLockState({hasWakeLock: false}), 'unsupported');
  assert.equal(resolveWakeLockState({hasWakeLock: true, testedGranted: false}), 'prompt');
  assert.equal(resolveWakeLockState({hasWakeLock: true, testedGranted: true}), 'granted');
});

test('summarizePermissionReadiness reports accurate counts and iOS-specific guidance', () => {
  const base: DevicePermissionsSnapshot = {
    env: {platform: 'ios', standalone: false, secureContext: true},
    isIOS: true,
    platformLabel: 'iPhone / iPad · Safari',
    microphone: 'prompt',
    audioPlayback: 'prompt',
    speechRecognition: 'prompt',
    notifications: 'ios_install_required',
    notificationSupport: 'ios_install_required',
    persistentStorage: 'prompt',
    wakeLock: 'prompt',
  };

  const initial = summarizePermissionReadiness(base);
  assert.equal(initial.readyCount, 0);
  assert.equal(initial.totalCoreCount, 2);
  assert.match(initial.headline, /iPhone & iPad/i);

  const ready = summarizePermissionReadiness({
    ...base,
    microphone: 'granted',
    audioPlayback: 'granted',
  });
  assert.equal(ready.readyCount, 2);
  assert.match(ready.headline, /ready/i);
  assert.match(ready.subline, /Home Screen/i);

  const denied = summarizePermissionReadiness({
    ...base,
    microphone: 'denied',
  });
  assert.equal(denied.blockedCount, 1);
  assert.match(denied.headline, /blocked/i);
  assert.match(denied.subline, /iPhone \/ iPad/i);

  const insecure = summarizePermissionReadiness({
    ...base,
    microphone: 'insecure_context',
  });
  assert.match(insecure.headline, /HTTPS/i);
});

test('getIosTroubleshootingSteps tailors instructions for Safari vs Home Screen PWA and covers iOS 18 + iOS 17', () => {
  const safariSteps = getIosTroubleshootingSteps({platform: 'ios', standalone: false});
  assert.equal(safariSteps.length, 4);
  const safariMic = safariSteps.find((s) => s.id === 'ios-mic');
  assert.ok(safariMic);
  assert.match(safariMic.steps.join(' '), /aA/);
  assert.match(safariMic.steps.join(' '), /Apps › Safari › Microphone/);
  assert.match(safariMic.steps.join(' '), /Settings › Safari › Microphone/);

  const pwaSteps = getIosTroubleshootingSteps({platform: 'ios', standalone: true});
  const pwaMic = pwaSteps.find((s) => s.id === 'ios-mic');
  assert.ok(pwaMic);
  assert.match(pwaMic.title, /Home Screen App/);
  assert.match(pwaMic.steps.join(' '), /Privacy & Security › Microphone/);
  assert.match(pwaMic.steps.join(' '), /Add to Home Screen/);

  const dictation = safariSteps.find((s) => s.id === 'ios-dictation');
  assert.ok(dictation);
  assert.match(dictation.steps.join(' '), /Enable Dictation/);
});
