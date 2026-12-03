import {checkScreen, expect, gotoTab, isWebKit, openSettings, test} from '../support';

test('Talk: tutor + scene, live and typed turns, save a dotted word, wrap up into Vocab', async ({page}, testInfo) => {
  await page.goto('/');
  await gotoTab(page, 'Talk');

  // Pick a partner and a scene.
  await page.getByRole('button', {name: /^Mateo · Buenos Aires/}).click();
  await page.getByRole('button', {name: /^Sofía · Mexico City/}).click();
  await expect(page.getByRole('button', {name: /^Sofía · Mexico City/})).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', {name: 'Street tacos'}).click();
  await expect(page.getByRole('button', {name: 'Street tacos'})).toHaveAttribute('aria-pressed', 'true');
  await checkScreen(page, testInfo, '10-talk-setup');
  await page
    .getByRole('button', {name: /Start talking with Sofía/})
    .filter({visible: true})
    .first()
    .click();
  await expect(page.getByRole('heading', {name: 'Sofía · Mexico City'})).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Street tacos');

  const transcript = page.getByTestId('talk-transcript-panel');

  // Verify Mic sensitivity selector defaults to Balanced and switches cleanly to Outdoors.
  await expect(page.getByTestId('talk-mic-sensitivity')).toBeVisible();
  await expect(page.getByTestId('talk-mic-sensitivity-balanced')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('talk-mic-sensitivity-noisy').click();
  await expect(page.getByTestId('talk-mic-sensitivity-noisy')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('talk-mic-sensitivity-balanced').click();
  await expect(page.getByTestId('talk-mic-sensitivity-balanced')).toHaveAttribute('aria-pressed', 'true');

  // Live voice over /ws/live (canned exchange) with Chromium's fake microphone.
  if (!isWebKit(testInfo)) {
    await page.getByRole('button', {name: 'Start Live Voice'}).filter({visible: true}).first().click();
    await expect(transcript).toContainText('Hola Sofía, hoy fui al mercado con mi hermana.', {timeout: 20_000});
    await expect(transcript).toContainText('¿Y qué compraron en el mercado?');
    await checkScreen(page, testInfo, '11-talk-live');
    await page.getByRole('button', {name: 'End live voice conversation'}).click();
    await expect(page.getByRole('button', {name: 'Start Live Voice'}).filter({visible: true})).toHaveCount(1);
  }

  // Typed turns over REST.
  await page
    .getByRole('button', {name: /^(Toggle text input|Type instead)$/})
    .filter({visible: true})
    .first()
    .click();
  await page.locator('#live-chat-text-input').fill('Hola, ¿cómo estás? Hoy comí tacos.');
  await page.getByRole('button', {name: 'Send message'}).click();
  await expect(transcript).toContainText('¡Qué chido que me escribas!');
  await expect(page.getByTestId('talk-recast-note')).toContainText('chido');
  await page.locator('#live-chat-text-input').fill('Muy bien, gracias.');
  await page.getByRole('button', {name: 'Send message'}).click();
  await expect(transcript).toContainText('tacos al pastor');
  await checkScreen(page, testInfo, '12-talk-chat');

  // Tappable words sit in the running text: no 44 px touch-target box per word (WCAG 2.5.8 inline exception).
  const word = transcript.getByRole('button', {name: 'Mañana', exact: true});
  const box = await word.boundingBox();
  expect(box?.height ?? 0).toBeLessThan(32);

  // Tap the dotted local expression -> save to Vocab.
  await transcript
    .getByRole('button', {name: /^Local expression chido/})
    .last()
    .click();
  const card = page.getByRole('region', {name: 'Local expression: chido'});
  await expect(card).toContainText('cool, great');
  await card.getByRole('button', {name: 'Save to Vocab'}).click();
  await expect(card.getByRole('button', {name: 'Already in Vocab'})).toBeDisabled();

  // Wrap up -> add the items -> Vocab shows them with the sentence from the conversation.
  await page.getByTestId('talk-wrap-up-btn').click();
  await expect(page.getByRole('main')).toContainText('You talked with Sofía about your day and weekend plans.');
  await checkScreen(page, testInfo, '13-talk-wrap-up');
  await page
    .getByRole('button', {name: /^Add \d+ to Vocab$/})
    .first()
    .click();
  await expect(page.getByRole('main')).toContainText(/Already in Vocab|Added/);

  await gotoTab(page, 'Vocab');
  const main = page.getByRole('main');
  for (const [term, sentence] of [
    ['chido', '¡Qué chido que me escribas!'],
    ['ándale', '¡Qué chido que me escribas! Yo ando bien, aquí en la colonia.'],
    ['al pastor', 'Mañana vamos por unos tacos al pastor, ¿te late?'],
  ]) {
    const entry = main
      .getByRole('heading', {name: term, exact: true})
      .locator('xpath=ancestor::*[descendant::p[contains(@class, "italic")]][1]');
    await expect(entry).toContainText(sentence);
  }
  await checkScreen(page, testInfo, '14-vocab');
});

test('How do locals say… never answers from the military repo with Work focus off (the default)', async ({page}) => {
  await page.goto('/');
  await gotoTab(page, 'Talk');
  await page
    .getByRole('button', {name: /Start talking with/})
    .filter({visible: true})
    .first()
    .click();
  await page
    .getByRole('button', {name: /How do locals say/})
    .filter({visible: true})
    .first()
    .click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).not.toContainText(/military repo/i);
  // "hydraulic leak" is in the offline military repo; with Work focus off it must go to the tutor instead.
  await sheet.locator('#how-locals-say-input').fill('hydraulic leak');
  await sheet.getByRole('button', {name: /Look up phrase|^Ask /}).click();
  await expect(sheet.getByTestId('how-locals-say-results')).toBeVisible();
  await expect(sheet.getByTestId('how-locals-say-source')).not.toContainText('Offline Military Repo');
  await expect(sheet).not.toContainText(/fuga hidráulica/i);
});

test('Talk: Push-to-Talk mode toggle, persistence, tap-to-lock, hold-to-talk, and Settings sync', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await gotoTab(page, 'Talk');
  await page
    .getByRole('button', {name: /Start talking with/})
    .filter({visible: true})
    .first()
    .click();

  // Hands-Free is default and shows Mic sensitivity.
  await expect(page.getByTestId('talk-input-mode-hands_free')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('talk-mic-sensitivity')).toBeVisible();

  // Switch to Push-to-Talk -> hides Mic sensitivity.
  await page.getByTestId('talk-input-mode-push_to_talk').click();
  await expect(page.getByTestId('talk-input-mode-push_to_talk')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('talk-mic-sensitivity')).toHaveCount(0);

  // Persists across reload and stays in sync with Settings.
  await page.reload();
  await gotoTab(page, 'Talk');
  await page
    .getByRole('button', {name: /Start talking with/})
    .filter({visible: true})
    .first()
    .click();
  await expect(page.getByTestId('talk-input-mode-push_to_talk')).toHaveAttribute('aria-pressed', 'true');

  await openSettings(page);
  await expect(page.getByTestId('settings-live-input-mode')).toHaveValue('push_to_talk');
  await expect(page.getByTestId('settings-live-mic-sensitivity')).toHaveCount(0);
  await page.getByRole('button', {name: 'Close settings'}).click();

  if (!isWebKit(testInfo)) {
    const transcript = page.getByTestId('talk-transcript-panel');
    await page.getByRole('button', {name: 'Start Live Voice'}).filter({visible: true}).first().click();

    const pttBtn = page.locator('[data-ptt-button="true"]').filter({visible: true}).first();
    await expect(pttBtn).toBeEnabled({timeout: 15_000});

    // While idle in Push-to-Talk, fake microphone audio must NOT trigger an unprompted turn.
    await page.waitForTimeout(900);
    await expect(transcript).not.toContainText('Hola Sofía, hoy fui al mercado con mi hermana.');

    // 1. Quick tap -> locks mic open ("Mic locked · Tap to send") + reveals Cancel button.
    await pttBtn.dispatchEvent('pointerdown', {pointerId: 1, pointerType: 'touch', isPrimary: true});
    await page.waitForTimeout(60);
    await pttBtn.dispatchEvent('pointerup', {pointerId: 1, pointerType: 'touch', isPrimary: true});
    await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'locked');
    await expect(pttBtn).toContainText('Mic locked');
    await expect(page.locator('[data-testid^="talk-ptt-cancel"]').filter({visible: true}).first()).toBeVisible();

    // Tap again while locked -> sends turn and receives partner reply.
    await page.waitForTimeout(150);
    await pttBtn.dispatchEvent('pointerdown', {pointerId: 2, pointerType: 'touch', isPrimary: true});
    await pttBtn.dispatchEvent('pointerup', {pointerId: 2, pointerType: 'touch', isPrimary: true});
    await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'idle');
    await expect(transcript).toContainText('Hola Sofía, hoy fui al mercado con mi hermana.', {timeout: 15_000});
    await expect(transcript).toContainText('¿Y qué compraron en el mercado?');

    // 2. Hold to talk (>= 280 ms) -> enters holding ("Release to send"), releasing sends turn 2.
    await pttBtn.dispatchEvent('pointerdown', {pointerId: 3, pointerType: 'touch', isPrimary: true});
    await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'holding', {timeout: 2000});
    await expect(pttBtn).toContainText('Release to send');
    await pttBtn.dispatchEvent('pointerup', {pointerId: 3, pointerType: 'touch', isPrimary: true});
    await expect(pttBtn).toHaveAttribute('data-ptt-phase', 'idle');

    // End call cleanly.
    await page
      .getByRole('button', {name: /End live voice/})
      .filter({visible: true})
      .first()
      .click();
    await expect(page.getByRole('button', {name: 'Start Live Voice'}).filter({visible: true})).toHaveCount(1);
  }
});
