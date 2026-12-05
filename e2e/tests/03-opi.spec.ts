import {answerTurns} from '../flows';
import {checkScreen, expect, gotoTab, openSettings, test} from '../support';

test('OPI Exam mode: phone-call screen, debrief auto-opens, redo, past sessions', async ({page}, testInfo) => {
  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await expect(page.getByTestId('opi-mode-description')).toContainText('No hints, no level badge, no live transcript');
  await checkScreen(page, testInfo, '05-test-prep-opi-setup');
  // The app keeps no call audio, and says so honestly (REVIEW-2026-12-05 M-3).
  await expect(page.getByRole('main')).not.toContainText(/Mic audio stays|clip playback/);
  if (testInfo.project.name.endsWith('desktop')) {
    await expect(page.getByRole('main')).toContainText('The app doesn’t save your voice.');
  }

  await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();
  const call = page.getByTestId('opi-call-screen');
  await expect(call).toContainText('OPI Exam Call');
  await answerTurns(page, 4);

  // Exam conditions: no transcript, no hint, no phase/level shown.
  await expect(page.getByTestId('opi-practice-transcript')).toHaveCount(0);
  await expect(page.getByTestId('opi-hint-toggle')).toHaveCount(0);
  await expect(page.getByTestId('opi-practice-phase')).toHaveCount(0);
  await expect(call).not.toContainText('día típico');
  await expect(call).not.toContainText(/ILR [0-3]|Level [0-3]/);
  await checkScreen(page, testInfo, '06-opi-exam-call');

  await page.getByTestId('call-btn-end').click();

  // Debrief opens on its own.
  await expect(page.getByTestId('debrief-level-card')).toBeVisible({timeout: 20_000});
  await expect(page.getByTestId('debrief-level-card')).toContainText(/ILR (0\+|1\+?|2\+?|3)/);
  await expect(page.getByTestId('debrief-estimate-disclaimer')).toHaveText('Practice estimate, not an official rating');
  const ceiling = page.getByTestId('debrief-ceiling-card');
  await expect(ceiling).toContainText('Where it broke down');
  await expect(page.getByTestId('ceiling-problem-span')).toHaveText('Si las oficinas cierran');
  // No replay button for audio the app never saved.
  await expect(ceiling.getByRole('button', {name: /clip/i})).toHaveCount(0);
  await expect(ceiling).not.toContainText(/stored locally|Mic audio/);
  await expect(page.getByTestId('debrief-functions-grid')).toContainText(/Level [123] functions/);
  await expect(page.getByTestId('debrief-functions-grid').locator('[data-testid^="fn-card-"]')).toHaveCount(6);
  await checkScreen(page, testInfo, '07-debrief');

  // Redo this answer
  await page.getByTestId('debrief-redo-answer-btn').click();
  await page.locator('#redo-answer-textarea').fill('Si las oficinas cerraran, la gente usaría menos el metro.');
  await page.getByRole('button', {name: 'Grade Redo vs Original'}).click();
  await expect(ceiling).toContainText('Stronger answer');

  // Past sessions lists this call (today).
  await page.getByRole('button', {name: 'Back to OPI prep'}).click();
  await expect(page.getByRole('button', {name: /Past sessions/})).toContainText('1 debrief available');
  await page.getByRole('button', {name: /Past sessions/}).click();
  const today = new Date().toLocaleDateString('en-US', {month: 'short', day: 'numeric', timeZone: 'America/New_York'});
  await expect(page.locator('#debrief-session-select option')).toHaveCount(1);
  await expect(page.locator('#debrief-session-select option').first()).toContainText(`OPI · ${today}`);
  await expect(page.getByTestId('debrief-redo-answer-btn')).toHaveText(/View \/ Redo this answer/);
});

for (const level of ['1', '3'] as const) {
  test(`OPI Practice mode, focus level ${level}: transcript and hint visible`, async ({page}) => {
    await page.goto('/');
    await gotoTab(page, 'OPI prep');
    await page.getByRole('tab', {name: /Practice mode/}).click();
    await page.getByTestId(`focus-level-${level}`).click();
    await expect(page.getByTestId(`focus-level-${level}`)).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();

    await expect(page.getByTestId('opi-call-screen')).toContainText('Practice');
    const transcript = page.getByTestId('opi-practice-transcript');
    await expect(transcript).toContainText('día típico', {timeout: 15_000});
    await answerTurns(page, 1);
    await expect(transcript).toContainText(/Trabajo en una oficina/);
    await expect(page.getByTestId('opi-practice-phase')).toBeVisible();

    await page.getByTestId('opi-hint-toggle').click();
    await expect(page.getByTestId('opi-practice-hint-drawer')).toBeVisible();
    await page.getByTestId('call-btn-end').click();
  });
}

test('OPI Live Push-to-Talk: blocks idle noise, hold-to-talk auto-sends on release, tap-lock + cancel discard, and mid-call toggle', async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(browserName === 'webkit', 'live voice runs on Chromium only (fake microphone)');

  await page.goto('/');
  await gotoTab(page, 'OPI prep');

  // Default is Hands-Free; switch to Push-to-Talk and confirm it syncs with Settings.
  await expect(page.getByTestId('opi-input-hands-free')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('opi-input-push-to-talk').click();
  await expect(page.getByTestId('opi-input-push-to-talk')).toHaveAttribute('aria-checked', 'true');

  await openSettings(page);
  await expect(page.getByTestId('settings-live-input-mode')).toHaveValue('push_to_talk');
  await page.getByRole('button', {name: 'Close settings'}).click();

  // Start Exam call in Push-to-Talk mode.
  await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();
  const call = page.getByTestId('opi-call-screen');
  await expect(call).toContainText('OPI Exam Call');

  const pttBtn = page.getByTestId('opi-ptt-btn-mobile');
  await expect(pttBtn).toBeEnabled({timeout: 15_000});
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk', {timeout: 15_000});

  // While idle in Push-to-Talk, ambient audio must NOT open a turn or trigger keyboard.
  await page.waitForTimeout(500);
  await expect(page.locator('#opi-call-response-input')).toHaveCount(0);
  await checkScreen(page, testInfo, '06b-opi-ptt-call');

  // 1. Hold to talk (>= 280ms) -> streams live PCM mic audio, shows live mic meter, and auto-sends on release.
  await pttBtn.dispatchEvent('pointerdown', {pointerId: 1, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'holding', {timeout: 2000});
  await expect(pttBtn).toContainText('Release to send');
  await expect(page.getByTestId('call-status-line')).toHaveText('Listening · Release to send');
  await expect(page.getByTestId('opi-live-mic-meter')).toBeVisible({timeout: 3000});
  await page.waitForTimeout(300);
  await checkScreen(page, testInfo, '06d-opi-ptt-recording');
  await pttBtn.dispatchEvent('pointerup', {pointerId: 1, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'idle');

  // Auto-sent without clicking any Send button — examiner responds and returns to idle PTT.
  await expect(page.locator('#opi-call-response-input')).toHaveCount(0);
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk', {timeout: 15_000});

  // 2. Quick tap -> locks mic open; tapping Cancel discards without sending a turn.
  await pttBtn.dispatchEvent('pointerdown', {pointerId: 2, pointerType: 'touch', isPrimary: true});
  await page.waitForTimeout(60);
  await pttBtn.dispatchEvent('pointerup', {pointerId: 2, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'locked');
  await expect(pttBtn).toContainText('Mic locked · Tap to send');
  const cancelBtn = page.getByTestId('opi-ptt-cancel-mobile');
  await expect(cancelBtn).toBeVisible();
  await page.waitForTimeout(250);
  await cancelBtn.click();
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'idle');
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk');

  // 3. Quick tap -> locks mic open; tapping PTT button again auto-sends turn cleanly.
  await pttBtn.dispatchEvent('pointerdown', {pointerId: 3, pointerType: 'touch', isPrimary: true});
  await page.waitForTimeout(60);
  await pttBtn.dispatchEvent('pointerup', {pointerId: 3, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'locked');
  await page.waitForTimeout(300);
  await pttBtn.dispatchEvent('pointerdown', {pointerId: 4, pointerType: 'touch', isPrimary: true});
  await pttBtn.dispatchEvent('pointerup', {pointerId: 4, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'idle');
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk', {timeout: 15_000});

  // 4. Mid-call toggle switches seamlessly between Push-to-Talk and Hands-Free.
  await page.getByTestId('opi-ptt-mode-toggle').click();
  await expect(page.getByTestId('call-btn-mute')).toBeVisible({timeout: 10_000});
  await page.getByTestId('opi-ptt-mode-toggle').click();
  await expect(pttBtn).toBeVisible({timeout: 10_000});

  await page.getByTestId('call-btn-end').click();
  await expect(page.getByTestId('debrief-level-card')).toBeVisible({timeout: 20_000});
});

test('OPI Live Push-to-Talk streams voice and transcripts with browser SpeechRecognition absent', async ({
  page,
  browserName,
}, testInfo) => {
  test.skip(browserName === 'webkit', 'live voice runs on Chromium only (fake microphone)');

  // Completely remove browser SpeechRecognition to prove OPI uses Gemini Live PCM audio directly.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'SpeechRecognition', {value: undefined, configurable: true});
    Object.defineProperty(window, 'webkitSpeechRecognition', {value: undefined, configurable: true});
  });

  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await page.getByRole('tab', {name: /Practice mode/}).click();
  await page.getByTestId('opi-input-push-to-talk').click();
  await expect(page.getByTestId('opi-input-push-to-talk')).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();
  const transcript = page.getByTestId('opi-practice-transcript');
  await expect(transcript).toContainText('día típico', {timeout: 15_000});

  const pttBtn = page.getByTestId('opi-ptt-btn-mobile');
  await expect(pttBtn).toBeEnabled({timeout: 15_000});
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk', {timeout: 15_000});

  // Hold PTT -> stream real 16 kHz PCM audio -> release -> auto-sends and streams user + examiner transcripts.
  await pttBtn.dispatchEvent('pointerdown', {pointerId: 10, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'holding', {timeout: 2000});
  await expect(page.getByTestId('opi-live-mic-meter')).toBeVisible({timeout: 3000});
  await page.waitForTimeout(450);
  await pttBtn.dispatchEvent('pointerup', {pointerId: 10, pointerType: 'touch', isPrimary: true});

  await expect(transcript).toContainText(/Trabajo en una oficina/, {timeout: 15_000});
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk', {timeout: 15_000});
  await checkScreen(page, testInfo, '06c-opi-ptt-practice-live');

  await page.getByTestId('call-btn-end').click();
  await expect(page.getByTestId('debrief-level-card')).toBeVisible({timeout: 20_000});
});
