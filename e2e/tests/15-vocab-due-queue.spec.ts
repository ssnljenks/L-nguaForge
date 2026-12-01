import type {VocabItem} from '../../src/types';
import {expect, gotoTab, test} from '../support';

const TWO_DUE_ITEMS: VocabItem[] = [
  {
    id: 'v-due-1',
    term: 'no obstante',
    englishConcept: 'nevertheless / notwithstanding',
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
    id: 'v-due-2',
    term: 'ir al grano',
    englishConcept: 'to get straight to the point',
    contextSentence: 'Para ir al grano, necesitamos confirmar la agenda.',
    registerTag: 'Natural Idiomatic',
    category: 'Regional Idioms',
    language: 'es',
    dialect: 'rioplatense',
    createdAt: '2026-11-21T09:15:00.000Z',
    mastery: 'new',
    reviewCount: 0,
  },
];

test('Vocab: rated cards disappear from Due Now, show All Caught Up, remain in All Vocabulary, and Custom Study is schedule-safe', async ({
  page,
}) => {
  await page.addInitScript((items) => {
    if (!localStorage.getItem('linguaforge_vocab_v2')) {
      localStorage.setItem('linguaforge_vocab_v2', JSON.stringify(items));
    }
  }, TWO_DUE_ITEMS);

  await page.goto('/');
  await gotoTab(page, 'Vocab');

  // Defaults to Due Now with both due cards visible.
  await expect(page.getByTestId('vocab-tab-due')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('main')).toContainText('no obstante');
  await expect(page.getByRole('main')).toContainText('ir al grano');

  // Launch Active Recall and grade both cards Easy so FSRS schedules them days ahead.
  await page.getByTestId('vocab-tab-recall').click();
  await expect(page.getByTestId('recall-queue-meta')).toContainText('2 due cards left');

  await page.getByRole('button', {name: 'Reveal Answer'}).click();
  await page.getByRole('button', {name: /Easy/}).click();

  // First card disappeared immediately; only 1 due card remains.
  await expect(page.getByTestId('recall-queue-meta')).toContainText('1 due card left');
  await page.getByRole('button', {name: 'Reveal Answer'}).click();
  await page.getByRole('button', {name: /Easy/}).click();

  // All Caught Up screen appears with next scheduled review countdown instead of looping.
  const caughtUp = page.getByTestId('vocab-caught-up');
  await expect(caughtUp).toBeVisible();
  await expect(caughtUp).toContainText('All caught up for today');
  await expect(caughtUp).toContainText(/due (tomorrow|in \d+ days)/);

  // Due Now tab also shows 0 due and the All Caught Up card (no scheduled words cluttering it).
  await page.getByTestId('vocab-tab-due').click();
  await expect(page.getByTestId('vocab-caught-up')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('no obstante');

  // Snapshot FSRS due dates before Custom Study.
  const beforeDueDates = await page.evaluate(() =>
    (JSON.parse(localStorage.getItem('linguaforge_vocab_v2') ?? '[]') as VocabItem[]).map((v) => ({
      id: v.id,
      dueAt: v.fsrs?.dueAt,
      reviewCount: v.reviewCount,
    }))
  );

  // All Vocabulary repository still holds both words with their future due labels.
  await page.getByTestId('vocab-open-all-repo').click();
  await expect(page.getByTestId('vocab-tab-all')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('main')).toContainText('no obstante');
  await expect(page.getByRole('main')).toContainText('ir al grano');
  await expect(page.getByRole('main')).toContainText(/Due in \d+d|Due tomorrow/);

  // Open Custom Study, pick "Regional Idioms" (1 card), verify schedule-safe default, and complete it.
  await page.getByTestId('vocab-custom-study-btn').click();
  const modal = page.getByTestId('custom-study-modal');
  await expect(modal).toBeVisible();
  await expect(modal.getByTestId('custom-study-update-fsrs')).not.toBeChecked();
  await modal.getByRole('checkbox', {name: /Regional Idioms/}).click();
  await expect(modal.getByTestId('custom-study-start-btn')).toContainText('1 card');
  await modal.getByTestId('custom-study-start-btn').click();

  await expect(page.getByTestId('recall-queue-meta')).toContainText('Custom Study');
  await expect(page.getByTestId('recall-queue-meta')).toContainText('Practice only (schedule unchanged)');
  await expect(page.getByTestId('recall-english-prompt')).toContainText('to get straight to the point');

  await page.getByRole('button', {name: 'Reveal Answer'}).click();
  await page.getByRole('button', {name: /Good/}).click();

  await expect(page.getByTestId('vocab-custom-complete')).toBeVisible();
  await expect(page.getByTestId('vocab-custom-complete')).toContainText('FSRS due dates were left unchanged');

  // Verify FSRS due dates and review counts were completely untouched by schedule-safe Custom Study.
  const afterDueDates = await page.evaluate(() =>
    (JSON.parse(localStorage.getItem('linguaforge_vocab_v2') ?? '[]') as VocabItem[]).map((v) => ({
      id: v.id,
      dueAt: v.fsrs?.dueAt,
      reviewCount: v.reviewCount,
    }))
  );
  expect(afterDueDates).toEqual(beforeDueDates);
});
