import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveIosSafeAreaAttributes} from './iosSafeArea';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Safari/605.1.15';
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 15; Pixel 9 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

test('iPhone Pro Max standalone PWA covering full screen enables iosTopCover fallback', () => {
  const res = resolveIosSafeAreaAttributes({
    userAgent: IPHONE_UA,
    maxTouchPoints: 5,
    isStandalone: true,
    innerWidth: 440,
    innerHeight: 956,
    screenWidth: 440,
    screenHeight: 956,
  });
  assert.deepEqual(res, {isIos: true, isIosTopCover: true});
});

test('iPhone Pro Max standalone PWA with solid status bar reserved by iOS avoids double padding', () => {
  const res = resolveIosSafeAreaAttributes({
    userAgent: IPHONE_UA,
    maxTouchPoints: 5,
    isStandalone: true,
    innerWidth: 440,
    innerHeight: 894,
    screenWidth: 440,
    screenHeight: 956,
  });
  assert.deepEqual(res, {isIos: true, isIosTopCover: false});
});

test('iPhone Pro Max in Safari browser marks isIos without forcing standalone 64px top cover', () => {
  const res = resolveIosSafeAreaAttributes({
    userAgent: IPHONE_UA,
    maxTouchPoints: 5,
    isStandalone: false,
    innerWidth: 440,
    innerHeight: 770,
    screenWidth: 440,
    screenHeight: 956,
  });
  assert.deepEqual(res, {isIos: true, isIosTopCover: false});
});

test('iPhone Pro Max in landscape disables portrait top cover floor', () => {
  const res = resolveIosSafeAreaAttributes({
    userAgent: IPHONE_UA,
    maxTouchPoints: 5,
    isStandalone: true,
    innerWidth: 956,
    innerHeight: 440,
    screenWidth: 440,
    screenHeight: 956,
  });
  assert.deepEqual(res, {isIos: true, isIosTopCover: false});
});

test('iPadOS and Android/Desktop are classified accurately', () => {
  assert.deepEqual(
    resolveIosSafeAreaAttributes({
      userAgent: IPAD_DESKTOP_UA,
      maxTouchPoints: 5,
      isStandalone: true,
      innerWidth: 834,
      innerHeight: 1194,
      screenWidth: 834,
      screenHeight: 1194,
    }),
    {isIos: true, isIosTopCover: false}
  );

  assert.deepEqual(
    resolveIosSafeAreaAttributes({
      userAgent: ANDROID_UA,
      maxTouchPoints: 5,
      isStandalone: true,
      innerWidth: 412,
      innerHeight: 915,
      screenWidth: 412,
      screenHeight: 915,
    }),
    {isIos: false, isIosTopCover: false}
  );
});
