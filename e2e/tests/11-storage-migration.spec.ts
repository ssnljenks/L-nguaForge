import fs from 'node:fs';
import {expect, gotoTab, openSettings, test} from '../support';

// The same pre-883e95d snapshot the unit test uses (src/utils/storageMigration.test.ts).
const snapshot = JSON.parse(
  fs.readFileSync(new URL('../../src/utils/__fixtures__/pre-883e95d-storage.json', import.meta.url), 'utf8')
) as Record<string, unknown>;
type Vocab = {term: string; language: string; contextSentence: string};
const vocab = snapshot.linguaforge_vocab_v1 as Vocab[];

test.describe('storage migration', () => {
  test.use({freshInstall: true});

  test('a pre-883e95d user loads with config, vocab, sessions and threads intact', async ({page}, testInfo) => {
    await page.addInitScript((data) => {
      if (localStorage.getItem('__e2e_seeded')) return;
      localStorage.setItem('__e2e_seeded', '1');
      for (const [key, value] of Object.entries(data)) localStorage.setItem(key, JSON.stringify(value));
    }, snapshot);
    await page.goto('/');

    // The data-safety notice is new since that version, so it is shown once.
    await page.getByRole('button', {name: 'I Understand — Continue'}).click();
    // Phones then get the one-time install prompt (01-first-launch covers it).
    if (testInfo.project.name.includes('mobile')) await page.getByTestId('pwa-install-dismiss-btn').click();

    // Config: Spanish, Rioplatense, Work focus off by default after migration.
    await expect(page.getByRole('button', {name: /change mission context/i})).toHaveAccessibleName(/^ES Rioplatense/);
    await openSettings(page);
    await expect(page.locator('#settings-work-focus')).toHaveAttribute('aria-checked', 'false');
    await page.getByRole('button', {name: 'Close settings'}).click();

    // Vocab: every Spanish item with its sentence lives in All Vocabulary (Portuguese ones are in the PT deck).
    await gotoTab(page, 'Vocab');
    await page.getByTestId('vocab-tab-all').click();
    for (const item of vocab.filter((v) => v.language === 'es')) {
      await expect(page.getByRole('main')).toContainText(item.term);
      await expect(page.getByRole('main')).toContainText(item.contextSentence);
    }

    // Sessions: both past OPI calls are listed with their debriefs.
    await gotoTab(page, 'OPI prep');
    await expect(page.getByRole('button', {name: /Past sessions/})).toContainText('2 debriefs available');

    // Talk: the old chat thread can be resumed.
    await gotoTab(page, 'Talk');
    await expect(page.getByRole('main')).toContainText('2 messages saved locally');

    // Storage was migrated in place: every vocab item kept, now with an FSRS schedule.
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('linguaforge_vocab_v2') ?? '[]'));
    expect(stored).toHaveLength(vocab.length);
    expect(stored.every((v: {fsrs?: {dueAt?: string}}) => Boolean(v.fsrs?.dueAt))).toBe(true);
    expect(stored.map((v: Vocab) => v.term).sort()).toEqual(vocab.map((v) => v.term).sort());

    await page.reload();
    await expect(page.getByRole('button', {name: 'I Understand — Continue'})).toHaveCount(0);
    await gotoTab(page, 'Vocab');
    await page.getByTestId('vocab-tab-all').click();
    await expect(page.getByRole('main')).toContainText(vocab[0].term);
  });
});

test('a saved speaking goal of 3+ shows as 3, which is now the top speaking goal, and nothing else changes', async ({
  page,
}) => {
  await page.addInitScript(() => {
    if (localStorage.getItem('__e2e_goal_seeded')) return;
    localStorage.setItem('__e2e_goal_seeded', '1');
    const cfg = JSON.parse(localStorage.getItem('linguaforge_config_v1') ?? '{}');
    localStorage.setItem(
      'linguaforge_config_v1',
      JSON.stringify({
        ...cfg,
        language: 'es',
        dialect: 'rioplatense',
        testDate: '2027-03-15',
        ilrGoals: {listening: '3+', reading: '2+', speaking: '3+'},
      })
    );
  });
  await page.goto('/');
  await openSettings(page);
  const speaking = page.getByTestId('settings-goal-speaking');
  await expect(speaking).toHaveValue('3');
  await expect(speaking.locator('option')).toHaveText(['ILR 1', 'ILR 1+', 'ILR 2', 'ILR 2+', 'ILR 3']);
  await expect(page.getByTestId('settings-goal-listening')).toHaveValue('3+');
  await expect(page.getByTestId('settings-goal-reading')).toHaveValue('2+');
  await expect(page.getByTestId('settings-goal-listening').locator('option')).toHaveCount(6);

  // Any settings change saves the migrated goal; the rest of the settings are untouched.
  await page.getByTestId('settings-goal-reading').selectOption('3');
  await expect
    .poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('linguaforge_config_v1') ?? '{}')))
    .toMatchObject({
      dialect: 'rioplatense',
      testDate: '2027-03-15',
      ilrGoals: {listening: '3+', reading: '3', speaking: '3'},
    });
  await page.reload();
  await openSettings(page);
  await expect(page.getByTestId('settings-goal-speaking')).toHaveValue('3');
});
