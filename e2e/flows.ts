import type {Page} from '@playwright/test';
import {expect, gotoTab} from './support';

/** Answers examiner turns: the speech stub "hears" the next utterance, then the learner taps Send. */
export async function answerTurns(page: Page, turns: number) {
  for (let i = 0; i < turns; i++) {
    const send = page.getByRole('button', {name: 'Send response'});
    await expect(send).toBeEnabled({timeout: 15_000});
    await send.click();
    await expect(page.getByTestId('call-status-line')).not.toHaveText(/Thinking|Examiner is speaking/i, {
      timeout: 15_000,
    });
  }
}

/** A short Exam-mode OPI call through to its debrief (which logs the debrief's errors). */
export async function runOpiExamCall(page: Page) {
  await gotoTab(page, 'Test prep');
  await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();
  await answerTurns(page, 4);
  await page.getByTestId('call-btn-end').click();
  await expect(page.getByTestId('debrief-level-card')).toBeVisible({timeout: 20_000});
}

/**
 * A short Spanish Test-like reading set on the DLPT tab where every answer is wrong: choice B, C and D are the
 * fixture's wrong_detail, not_in_passage and over_inference traps, so the misses reach the error log and Patterns.
 */
export async function runDlptMisses(page: Page) {
  await gotoTab(page, 'DLPT');
  const start = page.getByTestId('dlpt-start');
  await start.locator('label', {has: page.getByRole('radio', {name: 'Reading', exact: true})}).click();
  await start.locator('label', {has: page.getByRole('radio', {name: '2', exact: true})}).click();
  await start.locator('label', {has: page.getByRole('radio', {name: /^Short/})}).click();
  await start.locator('label', {has: page.getByRole('radio', {name: /^Test-like/})}).click();
  await page.getByTestId('dlpt-start-btn').click();
  for (let p = 0; p < 3; p++) {
    const questions = page.getByTestId('dlpt-question');
    await expect(questions.first()).toBeVisible({timeout: 15_000});
    const n = await questions.count();
    for (let i = 0; i < n; i++)
      await questions
        .nth(i)
        .getByRole('radio')
        .nth(1 + ((p + i) % 3))
        .check();
    await page.getByTestId('dlpt-next').click();
  }
  await expect(page.getByTestId('dlpt-results')).toBeVisible();
}
