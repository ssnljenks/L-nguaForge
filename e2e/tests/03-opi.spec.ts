import {answerTurns} from '../flows';
import {checkScreen, expect, gotoTab, openSettings, test} from '../support';

test('OPI Exam mode: phone-call screen, debrief auto-opens, redo, past sessions', async ({page}, testInfo) => {
  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await expect(page.getByTestId('opi-mode-description')).toContainText('No hints, no level badge, no live transcript');
  await checkScreen(page, testInfo, '05-test-prep-opi-setup');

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
  await expect(page.getByTestId('debrief-functions-grid')).toContainText(/Level [123] functions/);
  await expect(page.getByTestId('debrief-functions-grid').locator('[data-testid^="fn-card-"]')).toHaveCount(6);
  await checkScreen(page, testInfo, '07-debrief');

  // Redo this answer
  await page.getByTestId('debrief-redo-answer-btn').click();
  await page.locator('#redo-answer-textarea').fill('Si las oficinas cerraran, la gente usaría menos el metro.');
  await page.getByRole('button', {name: 'Grade Redo vs Original'}).click();
  await expect(ceiling).toContainText('Stronger answer');

  // Past sessions lists this call (today). New installs start with no sample session (cd381ce), so it is the only one.
  await page.getByRole('button', {name: 'Back to OPI prep'}).click();
  await expect(page.getByRole('button', {name: /Past sessions/})).toContainText('1 debrief available');
  await page.getByRole('button', {name: /Past sessions/}).click();
  // The browser context runs in America/New_York (playwright.config.ts), so "today" must be computed there, not in the host's timezone.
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
    await expect(transcript).toContainText('día típico');
    await answerTurns(page, 1);
    await expect(transcript).toContainText(/Trabajo en una oficina/);
    await expect(page.getByTestId('opi-practice-phase')).toBeVisible();

    await page.getByTestId('opi-hint-toggle').click();
    await expect(page.getByTestId('opi-practice-hint-drawer')).toBeVisible();
    await page.getByTestId('call-btn-end').click();
  });
}

test('OPI Push-to-Talk: blocks idle noise, hold-to-talk, tap-to-lock + cancel discard, and mid-call toggle', async ({
  page,
}, testInfo) => {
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
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk');

  // While idle in Push-to-Talk, SpeechRecognition must NOT auto-start or capture ambient noise.
  await page.waitForTimeout(600);
  await expect(page.locator('#opi-call-response-input')).toHaveCount(0);
  await checkScreen(page, testInfo, '06b-opi-ptt-call');

  // 1. Hold to talk (>= 280ms) -> captures speech while held, stops mic on release, keeps draft ready to send.
  await pttBtn.dispatchEvent('pointerdown', {pointerId: 1, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'holding', {timeout: 2000});
  await expect(pttBtn).toContainText('Release to stop mic');
  await page.waitForTimeout(200);
  await pttBtn.dispatchEvent('pointerup', {pointerId: 1, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'idle');

  const input = page.locator('#opi-call-response-input');
  await expect(input).toBeVisible({timeout: 5_000});
  await expect(input).toHaveValue(/Trabajo en una oficina/);
  await page.getByRole('button', {name: 'Send response'}).click();
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk', {timeout: 15_000});

  // 2. Quick tap -> locks mic open; tapping Cancel aborts & discards any captured noise burst.
  await pttBtn.dispatchEvent('pointerdown', {pointerId: 2, pointerType: 'touch', isPrimary: true});
  await page.waitForTimeout(60);
  await pttBtn.dispatchEvent('pointerup', {pointerId: 2, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'locked');
  await expect(pttBtn).toContainText('Mic locked · Tap to stop');
  const cancelBtn = page.getByTestId('opi-ptt-cancel-mobile');
  await expect(cancelBtn).toBeVisible();
  await page.waitForTimeout(360);
  await cancelBtn.click();
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'idle');
  await expect(page.locator('#opi-call-response-input')).toHaveCount(0);

  // 3. Quick tap -> locks mic open; tapping PTT button again stops mic & keeps draft to send.
  await pttBtn.dispatchEvent('pointerdown', {pointerId: 3, pointerType: 'touch', isPrimary: true});
  await page.waitForTimeout(60);
  await pttBtn.dispatchEvent('pointerup', {pointerId: 3, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'locked');
  await expect(input).toBeVisible({timeout: 5_000});
  await pttBtn.dispatchEvent('pointerdown', {pointerId: 4, pointerType: 'touch', isPrimary: true});
  await pttBtn.dispatchEvent('pointerup', {pointerId: 4, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'idle');
  await expect(input).not.toHaveValue('');
  await page.getByRole('button', {name: 'Send response'}).click();
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk', {timeout: 15_000});

  // 4. Mid-call toggle switches seamlessly between Push-to-Talk and Hands-Free.
  await page.getByTestId('opi-ptt-mode-toggle').click();
  await expect(page.getByTestId('call-btn-mute')).toBeVisible();
  await page.getByTestId('opi-ptt-mode-toggle').click();
  await expect(pttBtn).toBeVisible();

  await page.getByTestId('call-btn-end').click();
  await expect(page.getByTestId('debrief-level-card')).toBeVisible({timeout: 20_000});
});

test('OPI Push-to-Talk direct-mic recording works when browser SpeechRecognition is absent', async ({
  page,
  api,
}, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'SpeechRecognition', {value: undefined, configurable: true});
    Object.defineProperty(window, 'webkitSpeechRecognition', {value: undefined, configurable: true});
  });

  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await page.getByTestId('opi-input-push-to-talk').click();
  await expect(page.getByTestId('opi-input-push-to-talk')).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();
  const call = page.getByTestId('opi-call-screen');
  await expect(call).toContainText('OPI Exam Call');

  const pttBtn = page.getByTestId('opi-ptt-btn-mobile');
  await expect(pttBtn).toBeEnabled({timeout: 15_000});
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk');

  // Hold Push-to-Talk so real MediaRecorder captures the fake mic stream and drives the live mic meter.
  await pttBtn.dispatchEvent('pointerdown', {pointerId: 10, pointerType: 'touch', isPrimary: true});
  await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'holding', {timeout: 2000});
  await expect(page.getByTestId('opi-live-mic-meter')).toBeVisible({timeout: 3000});
  await page.waitForTimeout(450);
  await checkScreen(page, testInfo, '06d-opi-ptt-recording');
  await page.waitForTimeout(200);
  await pttBtn.dispatchEvent('pointerup', {pointerId: 10, pointerType: 'touch', isPrimary: true});

  // Audio clip is posted to /api/opi/transcribe and fills the editable answer box.
  const input = page.locator('#opi-call-response-input');
  await expect(input).toBeVisible({timeout: 10_000});
  await expect(input).toHaveValue(/Trabajo en una oficina/, {timeout: 10_000});
  await expect
    .poll(() => api.filter((c) => c.path === '/api/opi/transcribe' && c.status === 200).length)
    .toBeGreaterThanOrEqual(1);
  await checkScreen(page, testInfo, '06c-opi-ptt-direct-mic');

  await page.getByRole('button', {name: 'Send response'}).click();
  await expect(page.getByTestId('call-status-line')).toHaveText('Mic off · Hold or tap to talk', {timeout: 15_000});

  await page.getByTestId('call-btn-end').click();
  await expect(page.getByTestId('debrief-level-card')).toBeVisible({timeout: 20_000});
});


