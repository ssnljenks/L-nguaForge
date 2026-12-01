import {expect, gotoTab, openSettings, test} from '../support';

test('Settings: load sample data, which never counts toward the ILR profile, then remove it', async ({page}) => {
  await page.goto('/');
  await gotoTab(page, 'Vocab');
  await expect(page.getByRole('main')).toContainText('0 saved');

  await openSettings(page);
  const section = page.getByTestId('settings-sample-data');
  await section.getByTestId('load-sample-data-btn').click();
  await expect(section.getByTestId('sample-data-confirm')).toContainText('8 example words');
  await section.getByTestId('confirm-sample-data-btn').click();
  await expect(page.getByText(/Sample data loaded/)).toBeVisible();

  // Sample words show in Vocab; the sample session is listed in Test prep.
  await gotoTab(page, 'Vocab');
  await expect(page.getByRole('main')).not.toContainText('0 saved');
  await expect(page.getByRole('main')).toContainText('en la medida en que');
  await page.getByTestId('vocab-tab-all').click();
  await expect(page.getByRole('main')).toContainText('no obstante');
  await gotoTab(page, 'Test prep');
  await expect(page.getByRole('button', {name: /Past sessions/})).toContainText('1 debrief available');

  // The ILR profile still has no estimates: samples are not the learner's progress.
  await gotoTab(page, 'Today');
  const profile = page.getByText('ILR profile').locator('xpath=ancestor::section[1]');
  await expect(profile.getByText('Do 1 drill to estimate')).toHaveCount(3);

  // Remove: confirm first, then only samples go.
  await openSettings(page);
  await section.getByTestId('remove-sample-data-btn').click();
  await expect(section.getByTestId('sample-data-confirm')).toContainText('Your own words');
  await section.getByTestId('confirm-sample-data-btn').click();
  await expect(page.getByText(/Sample data removed/)).toBeVisible();
  await gotoTab(page, 'Vocab');
  await expect(page.getByRole('main')).toContainText('0 saved');
});
