import {expect, gotoTab, isWebKit, test, useSyntheticMicrophone} from '../support';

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
  expect(
    await page.evaluate(() => typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)),
    'this browser offers MediaRecorder and getUserMedia'
  ).toBe(true);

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
