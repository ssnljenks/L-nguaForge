import type {Page} from '@playwright/test';
import {checkScreen, expect, gotoTab, isWebKit, setLanguage, test} from '../support';

async function setDialect(page: Page, dialectId: string) {
  await page.getByRole('button', {name: /change mission context/i}).click();
  await page.locator('#mission-sheet-dialect').selectOption(dialectId);
  await page.getByRole('button', {name: 'Apply Mission Context'}).click();
}

test('Talk: switching language during a Live call ends the call', async ({page}, testInfo) => {
  test.skip(isWebKit(testInfo), 'Live voice needs the Chromium fake microphone');
  await page.goto('/');
  await gotoTab(page, 'Talk');
  await page.getByRole('button', {name: /^Sofía · Mexico City/}).click();
  await page
    .getByRole('button', {name: /Start talking with Sofía/})
    .filter({visible: true})
    .first()
    .click();
  await page.getByRole('button', {name: 'Start Live Voice'}).filter({visible: true}).first().click();
  await expect(page.getByRole('button', {name: 'End live voice conversation'})).toBeVisible({timeout: 20_000});

  await setLanguage(page, 'pt');
  await page
    .getByRole('button', {name: /Start talking with/})
    .filter({visible: true})
    .first()
    .click();
  await expect(page.getByRole('button', {name: 'Start Live Voice'}).filter({visible: true})).toHaveCount(1);
  await expect(page.getByRole('button', {name: 'End live voice conversation'})).toHaveCount(0);
});

test('Talk: changing the dialect in the header during a Live call switches partner and ends the call', async ({
  page,
}, testInfo) => {
  test.skip(isWebKit(testInfo), 'Live voice needs the Chromium fake microphone');
  await page.goto('/');
  await gotoTab(page, 'Talk');
  await page.getByRole('button', {name: /^Mateo · Buenos Aires/}).click();
  await page
    .getByRole('button', {name: /Start talking with Mateo/})
    .filter({visible: true})
    .first()
    .click();
  await page.getByRole('button', {name: 'Start Live Voice'}).filter({visible: true}).first().click();
  await expect(page.getByRole('button', {name: 'End live voice conversation'})).toBeVisible({timeout: 20_000});

  await setDialect(page, 'colombian_andean');
  await expect(page.getByRole('button', {name: /^Valeria · Medellín/})).toHaveAttribute('aria-pressed', 'true');
  await page
    .getByRole('button', {name: /Start talking with Valeria/})
    .filter({visible: true})
    .first()
    .click();
  await expect(page.getByRole('button', {name: 'End live voice conversation'})).toHaveCount(0);
});

test('Mexico is selectable in the mission sheet and brings Sofía into Talk', async ({page}) => {
  await page.goto('/');
  await gotoTab(page, 'Talk');
  await page.getByRole('button', {name: /change mission context/i}).click();
  await page.locator('#mission-sheet-dialect').selectOption('mexican');
  await expect(page.getByTestId('mission-sheet-dialect-talk-hint')).toHaveText('Talk partner: Sofía (Mexico City).');
  await page.getByRole('button', {name: 'Apply Mission Context'}).click();
  await expect(page.getByRole('button', {name: /change mission context/i})).toHaveAccessibleName(/^ES Mexico/);
  await expect(page.getByRole('button', {name: /^Sofía · Mexico City/})).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('talk-dialect-note')).toHaveCount(0);
});

test('Brazilian Southern has no partner yet: Talk says so and uses Lucas (Rio)', async ({page}) => {
  await page.goto('/');
  await setLanguage(page, 'pt');
  await gotoTab(page, 'Talk');
  await setDialect(page, 'br_southern');
  await expect(page.getByRole('button', {name: /^Lucas · Rio de Janeiro/})).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('talk-dialect-note')).toContainText('no Talk partner from the South of Brazil');
  await expect(page.getByRole('button', {name: /change mission context/i})).toHaveAccessibleName(/^PT BR Sul/);
});

async function sendTyped(page: Page, text: string): Promise<Record<string, unknown>> {
  const input = page.locator('#live-chat-text-input');
  if (!(await input.isVisible())) {
    await page
      .getByRole('button', {name: /^(Toggle text input|Type instead)$/})
      .filter({visible: true})
      .first()
      .click();
  }
  await input.fill(text);
  const [request] = await Promise.all([
    page.waitForRequest((r) => r.url().endsWith('/api/chat/turn') && r.method() === 'POST'),
    page.getByRole('button', {name: 'Send message'}).click(),
  ]);
  return request.postDataJSON() as Record<string, unknown>;
}

test('Register slider: summary per position, label on each reply, and "Keep talking" keeps the new position', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await gotoTab(page, 'Talk');
  await page.getByRole('button', {name: /^Mateo · Buenos Aires/}).click();
  const slider = page.locator('#talk-slang-slider');
  await slider.fill('4');
  await expect(page.getByTestId('talk-register-summary')).toContainText('che, dale');
  await slider.fill('0');
  await expect(page.getByTestId('talk-register-summary')).toContainText('trabajo instead of laburo');
  await slider.fill('4');
  await checkScreen(page, testInfo, '16-talk-register-setup');

  await page
    .getByRole('button', {name: /Start talking with Mateo/})
    .filter({visible: true})
    .first()
    .click();
  const first = await sendTyped(page, 'Hola, ¿qué tal el finde?');
  expect(first.slangLevel).toBe(4);
  expect(first.dialect).toBe('rioplatense');
  const tags = page.getByTestId('talk-message-register');
  await expect(tags.first()).toHaveText('Street · Rioplatense');

  // Back to setup, move the slider, "Keep talking": the next reply is produced (and labelled) at the new position.
  await page.getByRole('button', {name: 'Back to partner & scene setup'}).click();
  await slider.fill('0');
  await page.getByRole('button', {name: 'Keep talking'}).click();
  const second = await sendTyped(page, 'Muy bien, gracias.');
  expect(second.slangLevel).toBe(0);
  await expect(tags).toHaveCount(2);
  await expect(tags.nth(0)).toHaveText('Street · Rioplatense');
  await expect(tags.nth(1)).toHaveText('Textbook · Rioplatense');
  await checkScreen(page, testInfo, '17-talk-register-labels');
});

test('Local expressions from the persona list are marked Unverified until a native speaker checks them', async ({
  page,
}) => {
  await page.goto('/');
  await gotoTab(page, 'Talk');
  await page.getByRole('button', {name: /^Sofía · Mexico City/}).click();
  await page
    .getByRole('button', {name: /Start talking with Sofía/})
    .filter({visible: true})
    .first()
    .click();
  await sendTyped(page, 'Hola, ¿cómo estás? Hoy comí tacos.');
  await page
    .getByTestId('talk-transcript-panel')
    .getByRole('button', {name: /^Local expression chido/})
    .last()
    .click();
  // "chido" is in both the reply's pickedUp (AI-spotted) and Sofía's curated list; the AI entry wins, so no badge.
  await expect(page.getByRole('region', {name: 'Local expression: chido'})).toBeVisible();
  await sendTyped(page, 'Muy bien, gracias.');
  const transcript = page.getByTestId('talk-transcript-panel');
  await transcript
    .getByRole('button', {name: /^Local expression órale/i})
    .last()
    .click();
  await expect(page.getByTestId('talk-local-unverified')).toBeVisible();
});
