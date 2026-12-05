import type {Page} from '@playwright/test';
import type {VocabItem} from '../../src/types';
import {expect, gotoTab, test} from '../support';

/**
 * Data safety (REVIEW-2026-12-05): a change is never lost because another tab wrote stale data over it, and a write
 * that fails because storage is full is never ignored.
 */

const SEED: VocabItem[] = [
  {
    id: 'v-seed-1',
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
  {
    id: 'v-seed-2',
    term: 'ir al grano',
    englishConcept: 'to get straight to the point',
    contextSentence: 'Para ir al grano, necesitamos confirmar la agenda.',
    registerTag: 'Natural Idiomatic',
    category: 'Regional Idioms',
    language: 'es',
    dialect: 'neutral_latam',
    createdAt: '2026-11-21T09:15:00.000Z',
    mastery: 'new',
    reviewCount: 0,
  },
];

async function seedVocab(page: Page) {
  await page.addInitScript((items) => {
    if (!localStorage.getItem('linguaforge_vocab_v2')) {
      localStorage.setItem('linguaforge_vocab_v2', JSON.stringify(items));
    }
  }, SEED);
}

async function openAllVocab(page: Page) {
  await gotoTab(page, 'Vocab');
  await page.getByTestId('vocab-tab-all').click();
}

async function addWord(page: Page, term: string, english: string) {
  await page
    .getByRole('button', {name: /^(Add Entry|Add vocab entry)$/})
    .filter({visible: true})
    .first()
    .click();
  await page.locator('#vocab-term').fill(term);
  await page.locator('#vocab-english').fill(english);
  await page.getByRole('button', {name: 'Save to Vocab'}).click();
}

const storedTerms = (page: Page) =>
  page.evaluate(() =>
    (JSON.parse(localStorage.getItem('linguaforge_vocab_v2') ?? '[]') as {term: string}[]).map((v) => v.term).sort()
  );

/** Fills localStorage until the browser refuses more, like a phone whose storage is full. */
async function fillStorage(page: Page) {
  await page.evaluate(() => {
    let i = 0;
    for (const size of [1 << 20, 1 << 18, 1 << 16, 1 << 12, 1 << 8, 16, 1]) {
      for (;;) {
        try {
          localStorage.setItem(`e2e_filler_${i++}`, 'x'.repeat(size));
        } catch {
          break;
        }
      }
    }
  });
}

const clearFiller = (page: Page) =>
  page.evaluate(() => {
    for (const key of Object.keys(localStorage)) if (key.startsWith('e2e_filler_')) localStorage.removeItem(key);
  });

test('two tabs: a word added in one tab survives a change made in the other', async ({page, context}) => {
  await seedVocab(page);
  await page.goto('/');
  await openAllVocab(page);
  await expect(page.getByRole('main')).toContainText('ir al grano');

  // A second tab (or the installed app) open on the same deck.
  const other = await context.newPage();
  await other.goto('/');
  await openAllVocab(other);
  await expect(other.getByRole('main')).toContainText('ir al grano');

  // Tab 1 saves a new word; tab 2 then deletes an unrelated one from its own copy of the deck.
  await addWord(page, 'cabe destacar que', 'it should be highlighted that');
  await expect(page.getByRole('main')).toContainText('cabe destacar que');
  await expect(other.getByRole('main')).toContainText('cabe destacar que');
  await other.getByRole('button', {name: 'Delete ir al grano'}).click();

  // Before the fix, tab 2 wrote its stale deck back and the new word was gone.
  await expect.poll(() => storedTerms(page)).toEqual(['cabe destacar que', 'no obstante']);
  await page.reload();
  await openAllVocab(page);
  await expect(page.getByRole('main')).toContainText('cabe destacar que');
  await expect(page.getByRole('main')).not.toContainText('ir al grano');
  await other.close();
});

test('storage full: caches are dropped to make room and the new word is saved', async ({page}) => {
  await seedVocab(page);
  await page.goto('/');
  await openAllVocab(page);
  // A large lookup cache (rebuildable) is what fills most phones.
  await page.evaluate(() =>
    localStorage.setItem('linguaforge_word_cache_v2', JSON.stringify({filler: 'x'.repeat(1 << 20)}))
  );
  await fillStorage(page);

  await addWord(page, 'a raíz de', 'as a result of');
  await expect(page.getByRole('main')).toContainText('a raíz de');
  await expect.poll(() => storedTerms(page)).toContain('a raíz de');
  await expect(page.getByTestId('storage-write-failed-banner')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('linguaforge_word_cache_v2'))).toBeNull();

  await clearFiller(page);
  await page.reload();
  await openAllVocab(page);
  await expect(page.getByRole('main')).toContainText('a raíz de');
});

test('storage full with nothing left to free: the learner is told and offered a backup', async ({page}) => {
  await seedVocab(page);
  await page.goto('/');
  await openAllVocab(page);
  await fillStorage(page);

  await addWord(page, 'a raíz de', 'as a result of');
  const banner = page.getByTestId('storage-write-failed-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('role', 'alert');
  await expect(banner).toContainText('could not be saved');

  const download = page.waitForEvent('download');
  await banner.getByRole('button', {name: 'Download backup'}).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^linguaforge-ilr-backup-\d{4}-\d{2}-\d{2}\.json$/);
  // The backup holds the word that could not be stored.
  const text = await (await file.createReadStream()).toArray();
  expect(Buffer.concat(text).toString('utf8')).toContain('a raíz de');
  await clearFiller(page);
});

const storedWord = (page: Page, term: string) =>
  page.evaluate(
    (t) =>
      (JSON.parse(localStorage.getItem('linguaforge_vocab_v2') ?? '[]') as {term: string}[]).find(
        (v) => v.term === t
      ) ?? null,
    term
  );

test('deleting a word offers Undo, which brings back the word and its whole review history', async ({page}) => {
  await seedVocab(page);
  await page.goto('/');
  await openAllVocab(page);
  // Give the word some review history first.
  await page.evaluate(() => {
    const items = JSON.parse(localStorage.getItem('linguaforge_vocab_v2') ?? '[]');
    items[1] = {...items[1], reviewCount: 6, mastery: 'mastered', lastReviewedAt: '2026-11-30T08:00:00.000Z'};
    localStorage.setItem('linguaforge_vocab_v2', JSON.stringify(items));
  });
  await page.reload();
  await openAllVocab(page);
  const before = await storedWord(page, 'ir al grano');
  expect(before).toMatchObject({reviewCount: 6, mastery: 'mastered'});
  const orderBefore = await page.evaluate(() =>
    (JSON.parse(localStorage.getItem('linguaforge_vocab_v2') ?? '[]') as {id: string}[]).map((v) => v.id)
  );

  await page.getByRole('button', {name: 'Delete ir al grano'}).click();
  const toast = page.getByTestId('vocab-undo-toast');
  await expect(toast).toContainText('Deleted “ir al grano”');
  await expect.poll(() => storedWord(page, 'ir al grano')).toBeNull();

  await toast.getByRole('button', {name: 'Undo'}).click();
  await expect(toast).toHaveCount(0);
  await expect.poll(() => storedWord(page, 'ir al grano')).toEqual(before);
  expect(
    await page.evaluate(() =>
      (JSON.parse(localStorage.getItem('linguaforge_vocab_v2') ?? '[]') as {id: string}[]).map((v) => v.id)
    )
  ).toEqual(orderBefore);

  await page.reload();
  await openAllVocab(page);
  await expect(page.getByRole('main')).toContainText('ir al grano');
});

test('a delete that is not undone stays deleted, and the Undo bar closes by itself', async ({page}) => {
  await page.clock.install();
  await seedVocab(page);
  await page.goto('/');
  await openAllVocab(page);
  await page.getByRole('button', {name: 'Delete ir al grano'}).click();
  const toast = page.getByTestId('vocab-undo-toast');
  await expect(toast).toBeVisible();
  await page.clock.runFor(8_500);
  await expect(toast).toHaveCount(0);
  await page.reload();
  await openAllVocab(page);
  await expect(page.getByRole('main')).toContainText('no obstante');
  await expect(page.getByRole('main')).not.toContainText('ir al grano');
});
