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

test('Vocab: focus study dialog flips cleanly without scrolling, hides graded cards from Due Now, keeps them in All Vocabulary, and Custom Study is schedule-safe', async ({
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

  // Launch Active Recall -> opens full-screen focus study dialog.
  await page.getByTestId('vocab-tab-recall').click();
  const dialog = page.getByTestId('vocab-study-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('recall-queue-meta')).toContainText('2 due cards left');

  // Front defaults to classic Anki flip (Type/Speak collapsed, Show Answer pinned).
  const cardSurface = dialog.getByTestId('recall-card-surface');
  await expect(cardSurface).toHaveAttribute('data-flipped', 'false');
  await expect(dialog.getByTestId('recall-toggle-type')).toHaveAttribute('aria-expanded', 'false');

  // Tapping directly on the card rotates it smoothly to the answer side.
  await dialog.getByTestId('recall-english-prompt').click();
  await expect(cardSurface).toHaveAttribute('data-flipped', 'true');

  // Back shows target term without noisy 0% recall match, and sentence Coach Check starts collapsed.
  await expect(dialog.getByTestId('recall-revealed-term')).toContainText('no obstante');
  await expect(dialog.getByTestId('recall-match-score')).toHaveCount(0);
  await expect(dialog.getByTestId('recall-toggle-sentence')).toHaveAttribute('aria-expanded', 'false');

  // Tapping the revealed card flips back to front while keeping FSRS rating buttons pinned, then flips back to answer.
  await dialog.getByTestId('recall-revealed-term').click();
  await expect(cardSurface).toHaveAttribute('data-flipped', 'false');
  await expect(dialog.getByTestId('recall-rate-easy')).toBeVisible();
  await dialog.getByTestId('recall-english-prompt').click();
  await expect(cardSurface).toHaveAttribute('data-flipped', 'true');

  // Verify revealed card + pinned rating dock fit cleanly in viewport with zero overflow.
  const layoutCheck = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="recall-card-surface"]');
    const dock = document.querySelector('[data-testid="recall-action-dock"]');
    if (!card || !dock) return null;
    const cardRect = card.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();
    return {
      cardFitsAboveDock: cardRect.bottom <= dockRect.top + 2,
      dockInsideViewport: dockRect.bottom <= window.innerHeight + 2,
      noHorizontalOverflow: document.documentElement.scrollWidth <= window.innerWidth + 1,
    };
  });
  expect(layoutCheck).toEqual({
    cardFitsAboveDock: true,
    dockInsideViewport: true,
    noHorizontalOverflow: true,
  });

  // Expanding optional "Practice in a sentence" does NOT flip the card and stays inside the card width with no clipping.
  await dialog.getByTestId('recall-toggle-sentence').click();
  await expect(cardSurface).toHaveAttribute('data-flipped', 'true');
  await expect(dialog.getByTestId('recall-coach-check-btn')).toBeVisible();
  const coachOverflow = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="recall-card-surface"]');
    const btn = document.querySelector('[data-testid="recall-coach-check-btn"]');
    if (!card || !btn) return true;
    return btn.getBoundingClientRect().right > card.getBoundingClientRect().right + 1;
  });
  expect(coachOverflow).toBe(false);

  // Rate Easy -> card disappears immediately; only 1 due card remains.
  await dialog.getByTestId('recall-rate-easy').click();
  await expect(dialog.getByTestId('recall-queue-meta')).toContainText('1 due card left');
  await expect(cardSurface).toHaveAttribute('data-flipped', 'false');

  // On card 2, toggling Type/Speak does NOT flip the card; Show Answer / Check Recall button also flips cleanly.
  await dialog.getByTestId('recall-toggle-type').click();
  await expect(cardSurface).toHaveAttribute('data-flipped', 'false');
  await dialog.locator('#recall-attempt-input').fill('ir al grano');
  await dialog.getByTestId('recall-show-answer').click();
  await expect(cardSurface).toHaveAttribute('data-flipped', 'true');
  await expect(dialog.getByTestId('recall-match-score')).toContainText('100% match');
  await dialog.getByTestId('recall-rate-easy').click();

  // All Caught Up screen appears inside the focus dialog with next scheduled review countdown.
  const caughtUp = dialog.getByTestId('vocab-caught-up');
  await expect(caughtUp).toBeVisible();
  await expect(caughtUp).toContainText('All caught up for today');
  await expect(caughtUp).toContainText(/due (tomorrow|in \d+ days)/);

  // Closing the dialog returns cleanly to Due Now (which also shows All Caught Up).
  await dialog.getByTestId('vocab-study-close').click();
  await expect(dialog).toBeHidden();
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

  // Open Custom Study, pick "Regional Idioms" (1 card), verify schedule-safe default, and complete it in the focus dialog.
  await page.getByTestId('vocab-custom-study-btn').click();
  const modal = page.getByTestId('custom-study-modal');
  await expect(modal).toBeVisible();
  await expect(modal.getByTestId('custom-study-update-fsrs')).not.toBeChecked();
  await modal.getByRole('checkbox', {name: /Regional Idioms/}).click();
  await expect(modal.getByTestId('custom-study-start-btn')).toContainText('1 card');
  await modal.getByTestId('custom-study-start-btn').click();

  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('recall-queue-meta')).toContainText('Custom Study');
  await expect(dialog.getByTestId('recall-queue-meta')).toContainText('Practice only (schedule unchanged)');
  await expect(dialog.getByTestId('recall-english-prompt')).toContainText('to get straight to the point');

  await dialog.getByTestId('recall-show-answer').click();
  await dialog.getByTestId('recall-rate-good').click();

  await expect(dialog.getByTestId('vocab-custom-complete')).toBeVisible();
  await expect(dialog.getByTestId('vocab-custom-complete')).toContainText('FSRS due dates were left unchanged');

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
