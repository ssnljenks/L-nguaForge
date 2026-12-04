import type {Page} from '@playwright/test';
import {expect, gotoTab} from './support';

const SAMPLE_OPI_ANSWERS = [
  'Trabajo en una oficina cerca del centro y tomo el autobús todos los días.',
  'Ayer tuve una reunión larga y después fui al mercado con mi familia.',
  'Creo que el transporte público mejorará si la ciudad invierte en más rutas.',
  'Si las oficinas cerraran, la gente trabajaría desde casa con horarios flexibles.',
];

/**
 * Answers examiner or role-play turns deterministically via the call keyboard input
 * (which flows over live WebSocket when connected, or HTTP turn fallback when voice is off).
 */
export async function answerTurns(page: Page, turns: number) {
  const status = page.getByTestId('call-status-line');
  await expect(status).not.toHaveText(/Connecting|thinking/i, {timeout: 15_000});

  const input = page.locator('#opi-call-response-input');
  if (!(await input.isVisible())) {
    const toggle = page.getByTestId('opi-keyboard-toggle');
    if (await toggle.isVisible()) {
      await toggle.click();
    }
  }
  await expect(input).toBeVisible({timeout: 10_000});

  for (let i = 0; i < turns; i++) {
    await input.fill(SAMPLE_OPI_ANSWERS[i % SAMPLE_OPI_ANSWERS.length]);
    const send = page.getByRole('button', {name: 'Send response'});
    await expect(send).toBeEnabled({timeout: 15_000});
    await send.click();
    await expect(input).toHaveValue('', {timeout: 15_000});
    await expect(status).not.toHaveText(/Connecting|thinking/i, {timeout: 15_000});
  }
}

/** A short Exam-mode OPI call through to its debrief (which logs the debrief's errors). */
export async function runOpiExamCall(page: Page) {
  await gotoTab(page, 'OPI prep');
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
