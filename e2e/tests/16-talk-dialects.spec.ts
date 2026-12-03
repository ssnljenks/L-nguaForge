import type {Page} from '@playwright/test';
import {expect, gotoTab, isWebKit, setLanguage, test} from '../support';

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
