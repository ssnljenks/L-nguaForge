import {DEFAULT_UTTERANCES, expect, gotoTab, isWebKit, test, useSyntheticMicrophone} from '../support';

test('Lab: plain-English flow, direct voice transcription, and step-advancing CTA work on mobile & desktop', async ({
  page,
}, testInfo) => {
  const isMobile = testInfo.project.name.includes('mobile');
  const prepPrimaryTestId = isMobile ? 'prep-primary-mobile' : 'prep-primary-desktop';
  const interpPrimaryTestId = isMobile ? 'interp-primary-mobile' : 'interp-primary-desktop';
  if (isWebKit(testInfo)) await useSyntheticMicrophone(page);

  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await page.getByRole('button', {name: /PREP & Interp Lab/}).click();

  // Plain-English header and mode tabs
  await expect(page.getByRole('heading', {name: 'Speaking & Translation Drills'})).toBeVisible();
  await expect(page.getByRole('tab', {name: '90s Speaking (PREP)'})).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('navigation', {name: '90-second speaking steps'})).toBeVisible();

  // 1. 90s Speaking: Start -> Stop & Transcribe -> Check My 90s Answer -> Feedback
  const prepBtn = page.getByTestId(prepPrimaryTestId);
  await expect(prepBtn).toContainText('Start 90s Recording');
  // Chromium records the fake mic.wav. Playwright's WebKit gets a synthetic microphone; when its build has no
  // MediaRecorder at all, the app cannot record there, so the test follows what a user of such a browser does:
  // the app says recording is not available and the answer is typed instead.
  const caps = await page.evaluate(() => ({
    mediaRecorder: typeof MediaRecorder !== 'undefined',
    getUserMedia: Boolean(navigator.mediaDevices?.getUserMedia),
  }));
  console.log(`[${testInfo.project.name}] recording capabilities: ${JSON.stringify(caps)}`);
  const canRecord = caps.mediaRecorder && caps.getUserMedia;
  if (!isWebKit(testInfo)) expect(canRecord, 'Chromium offers MediaRecorder and getUserMedia').toBe(true);

  if (!canRecord) {
    await prepBtn.click();
    await expect(
      page.getByRole('alert').filter({hasText: 'Microphone recording is not available in this browser'})
    ).toBeVisible();
    await page.locator('#prep-transcript-area').fill(DEFAULT_UTTERANCES[0]);
    await expect(prepBtn).toContainText('Check My 90s Answer');
    await prepBtn.click();
    await expect(page.getByRole('heading', {name: '90-Second Structure Feedback'})).toBeVisible();
    await expect(prepBtn).toContainText('Practice New Prompt');

    await page.getByRole('tab', {name: 'Translate a Briefing'}).click();
    const interp = page.getByTestId(interpPrimaryTestId);
    await expect(interp).toContainText('Play Briefing Audio');
    await interp.click();
    await expect(interp).toContainText(/Stop Audio|Speak Your Translation/);
    if ((await interp.textContent())?.includes('Stop Audio')) await interp.click();
    await expect(interp).toContainText('Speak Your Translation');
    await interp.click();
    await expect(
      page.getByRole('alert').filter({hasText: 'Microphone recording is not available in this browser'})
    ).toBeVisible();
    await page.locator('#interp-rendition').fill(DEFAULT_UTTERANCES[0]);
    await expect(interp).toContainText('Check Translation');
    await interp.click();
    await expect(page.getByRole('heading', {name: 'Translation Accuracy Review'})).toBeVisible();
    await expect(interp).toContainText('Next Briefing Clip');
    return;
  }

  await prepBtn.click();

  await expect(prepBtn).toContainText('Stop Recording');
  await expect(page.getByTestId('prep-timer-display')).toBeVisible();
  // Let MediaRecorder gather >400ms of fake mic audio before stopping.
  await page.waitForTimeout(850);
  await prepBtn.click();

  // Direct Gemini transcription populates the transcript and advances primary CTA
  await expect(page.locator('#prep-transcript-area')).toHaveValue(/Trabajo en una oficina/i, {timeout: 15_000});
  await expect(page.getByLabel('Your recorded 90-second response')).toBeVisible();
  await expect(prepBtn).toContainText('Check My 90s Answer');

  await prepBtn.click();
  await expect(page.getByRole('heading', {name: '90-Second Structure Feedback'})).toBeVisible();
  await expect(prepBtn).toContainText('Practice New Prompt');

  // 2. Translate a Briefing: Play Audio -> Speak Translation -> Stop & Transcribe -> Check Translation -> Review
  await page.getByRole('tab', {name: 'Translate a Briefing'}).click();
  await expect(page.getByRole('navigation', {name: 'Briefing translation steps'})).toBeVisible();

  const interpBtn = page.getByTestId(interpPrimaryTestId);
  await expect(interpBtn).toContainText('Play Briefing Audio');
  await interpBtn.click();

  // Wait for audio playback to finish (or stop if still playing) so Step 2 lights up cleanly.
  await expect(interpBtn).toContainText(/Stop Audio|Speak Your Translation/);
  if ((await interpBtn.textContent())?.includes('Stop Audio')) {
    await interpBtn.click();
  }

  await expect(interpBtn).toContainText('Speak Your Translation');
  await interpBtn.click();
  await expect(interpBtn).toContainText('Stop & Transcribe');

  await page.waitForTimeout(850);
  await interpBtn.click();

  await expect(page.locator('#interp-rendition')).toHaveValue(/Trabajo en una oficina/i, {timeout: 15_000});
  await expect(interpBtn).toContainText('Check Translation');

  await interpBtn.click();
  await expect(page.getByRole('heading', {name: 'Translation Accuracy Review'})).toBeVisible();
  await expect(interpBtn).toContainText('Next Briefing Clip');
});
