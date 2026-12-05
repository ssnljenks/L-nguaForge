import type {Page} from '@playwright/test';
import {expect, gotoTab, test} from '../support';

/**
 * REVIEW-2026-12-05 H-2: the app asks the browser to keep its data once, when there is first something worth keeping,
 * takes a "no" quietly, and in Safari on iPhone shows a one-time tip about the Home Screen.
 */

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

/** Replaces navigator.storage.persist with one that says no and counts calls (kept across reloads). */
async function stubPersist(page: Page, answer: boolean) {
  await page.addInitScript((granted) => {
    // On the prototype: WebKit can hand the page a different navigator.storage object than the one seen here.
    const proto = StorageManager.prototype as unknown as Record<string, unknown>;
    Object.defineProperty(proto, 'persisted', {configurable: true, value: async () => false});
    Object.defineProperty(proto, 'persist', {
      configurable: true,
      value: async () => {
        localStorage.setItem('e2e_persist_calls', String(Number(localStorage.getItem('e2e_persist_calls') ?? 0) + 1));
        return granted;
      },
    });
  }, answer);
}

const persistCalls = (page: Page) => page.evaluate(() => Number(localStorage.getItem('e2e_persist_calls') ?? 0));
const persistState = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('linguaforge_storage_persist_v1') ?? 'null'));

async function addWord(page: Page, term: string) {
  await gotoTab(page, 'Vocab');
  await page
    .getByRole('button', {name: /^(Add Entry|Add vocab entry)$/i})
    .filter({visible: true})
    .first()
    .click();
  await page.locator('#vocab-term').fill(term);
  await page.locator('#vocab-english').fill('meaning');
  await page.getByRole('button', {name: 'Save to Vocab'}).click();
}

test('the browser is asked once, after the first saved word, and a "no" changes nothing', async ({page}) => {
  await stubPersist(page, false);
  await page.goto('/');
  await gotoTab(page, 'Vocab');
  // Nothing to keep yet: not asked on first launch.
  await page.waitForTimeout(500);
  expect(await persistCalls(page)).toBe(0);

  await addWord(page, 'a raíz de');
  await expect.poll(() => persistCalls(page)).toBe(1);
  await expect.poll(async () => (await persistState(page))?.result).toBe('denied');
  // The refusal is not an error for the learner.
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('a raíz de');

  await page.reload();
  await addWord(page, 'cabe destacar');
  await expect(page.getByRole('main')).toContainText('cabe destacar');
  await page.waitForTimeout(500);
  expect(await persistCalls(page)).toBe(1);
});

test('sample data alone does not count as something to keep', async ({page}) => {
  await stubPersist(page, true);
  await page.addInitScript(() => {
    localStorage.setItem(
      'linguaforge_vocab_v2',
      JSON.stringify([
        {
          id: 'sample-v-1',
          term: 'no obstante',
          englishConcept: 'nevertheless',
          contextSentence: 'El informe fue favorable; no obstante, persisten retos.',
          registerTag: 'Formal / Diplomatic',
          category: 'High-Register Connectors',
          language: 'es',
          dialect: 'neutral_latam',
          createdAt: '2026-11-20T14:00:00.000Z',
          mastery: 'new',
          reviewCount: 0,
        },
      ])
    );
  });
  await page.goto('/');
  await gotoTab(page, 'Vocab');
  await page.waitForTimeout(500);
  expect(await persistCalls(page)).toBe(0);
});

test.describe('in Safari on iPhone', () => {
  test.use({userAgent: IPHONE_SAFARI});

  test.beforeEach(async ({page}) => {
    await stubPersist(page, false);
    // Undo the suite-wide pre-dismissal once, so this test sees the tip as a new user would.
    await page.addInitScript(() => {
      if (localStorage.getItem('__e2e_tip_reset')) return;
      localStorage.setItem('__e2e_tip_reset', '1');
      localStorage.removeItem('linguaforge_storage_persist_v1');
    });
  });

  test('a one-time tip explains the Home Screen once there is data, and stays closed', async ({page}) => {
    await page.goto('/');
    await gotoTab(page, 'Today');
    await expect(page.getByTestId('ios-home-screen-tip')).toHaveCount(0);

    await addWord(page, 'a raíz de');
    const tip = page.getByTestId('ios-home-screen-tip');
    await expect(tip).toBeVisible();
    await expect(tip).toContainText('Safari may erase them');
    await expect(tip).toContainText('Home Screen');

    await tip.getByRole('button', {name: 'Not now'}).click();
    await expect(tip).toHaveCount(0);
    await page.reload();
    await gotoTab(page, 'Vocab');
    await expect(page.getByRole('main')).toContainText('a raíz de');
    await expect(page.getByTestId('ios-home-screen-tip')).toHaveCount(0);
  });

  test('"Show me how" opens the Add to Home Screen steps', async ({page}) => {
    await page.goto('/');
    await addWord(page, 'a raíz de');
    await page.getByTestId('ios-home-screen-tip-how').click();
    await expect(page.getByRole('dialog')).toContainText(/Home Screen/i);
    await expect(page.getByTestId('ios-home-screen-tip')).toHaveCount(0);
  });
});
