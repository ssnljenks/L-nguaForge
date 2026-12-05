import {expect, gotoTab, openSettings, test} from '../support';

/**
 * REVIEW-2026-12-05 M-1/M-2: the old Brief tab is now DLPT, and Settings has one name. No screen should still
 * say "Brief" or send the learner to a tab that no longer exists.
 */

const BRIEF_WORD = /\bBrief\b/;

test('Today says DLPT, not Brief, and its DLPT links open the DLPT tab', async ({page}) => {
  await page.goto('/');
  await gotoTab(page, 'Today');
  const step = page.getByTestId('plan-item-brief');
  await expect(step).toContainText('DLPT');
  await expect(page.getByRole('main')).not.toContainText(BRIEF_WORD);

  await page.getByRole('button', {name: 'Open DLPT practice'}).click();
  await expect(page.getByRole('heading', {level: 1})).toContainText(/DLPT/);
});

test('Recurring errors, when empty, points to DLPT practice', async ({page}) => {
  await page.goto('/');
  await gotoTab(page, 'Today');
  await page
    .getByRole('button', {name: /Recurring errors/})
    .first()
    .click();
  const view = page.getByTestId('recurring-errors-view');
  await expect(view).toContainText('DLPT drill');
  await expect(view).not.toContainText(BRIEF_WORD);
  await expect(view).not.toContainText('Gist');
  await view.getByRole('button', {name: 'Open DLPT practice'}).click();
  await expect(page.getByRole('heading', {level: 1})).toContainText(/DLPT/);
});

test('Settings is called Settings everywhere', async ({page}) => {
  await page.goto('/');
  await expect(page.getByRole('button', {name: /mission settings/i})).toHaveCount(0);
  await openSettings(page);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', {level: 2}).first()).toHaveText('Settings');
  await expect(dialog).not.toContainText(/Mission (Settings|&)/);
});
