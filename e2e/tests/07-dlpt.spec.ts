import type {Page} from '@playwright/test';
import {checkScreen, expect, gotoTab, setLanguage, test} from '../support';

/**
 * DLPT tab, in GEMINI_FAKE=1 mode: passages are the test-feed items in server/fixtures/brief-items.json (levels 1 to
 * 3, Spanish and Portuguese), questions come from server/fixtures/dlpt-questions.json, where "Alpha N" is always the
 * correct choice, and the answer check from dlpt-verify.json.
 */

interface Choices {
  skill: 'Listening' | 'Reading';
  level: '1' | '1+' | '2' | '2+' | '3';
  length?: 'Short' | 'Mini test' | 'Full length';
  mode: 'Practice' | 'Test-like';
}

async function setUp(page: Page, c: Choices) {
  const start = page.getByTestId('dlpt-start');
  await start.locator('label', {has: page.getByRole('radio', {name: c.skill, exact: true})}).click();
  await start.locator('label', {has: page.getByRole('radio', {name: c.level, exact: true})}).click();
  await start.locator('label', {has: page.getByRole('radio', {name: new RegExp(`^${c.length ?? 'Short'}`)})}).click();
  await start.locator('label', {has: page.getByRole('radio', {name: new RegExp(`^${c.mode}`)})}).click();
}

const questions = (page: Page) => page.getByTestId('dlpt-question');

/** Picks choice `letter` (0 = A, the key in the fixtures) for every question on the passage. */
async function answerAll(page: Page, letter = 0) {
  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  const n = await questions(page).count();
  for (let i = 0; i < n; i++) await questions(page).nth(i).getByRole('radio').nth(letter).check();
  return n;
}

async function playTwice(page: Page) {
  const play = page.getByTestId('dlpt-play-btn');
  await expect(play).toContainText('plays twice');
  await play.click();
  await expect(play).toHaveText(/Played twice · no more replays/, {timeout: 20_000});
  await expect(play).toBeDisabled();
}

test('start screen: choices are remembered, Work focus stays off, and the rules note names the test', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  const start = page.getByTestId('dlpt-start');
  await expect(start.getByRole('heading', {name: 'DLPT practice'})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Work focus'})).toHaveCount(0);
  await setUp(page, {skill: 'Listening', level: '2+', length: 'Mini test', mode: 'Test-like'});
  const note = page.getByTestId('dlpt-rules-note');
  await expect(note).toContainText('Spanish DLPT5-CA rules');
  await expect(note).toContainText('Each passage plays twice');
  await expect(note).toContainText('some passages play only once');
  await checkScreen(page, testInfo, '15-dlpt-start');

  await page.reload();
  await gotoTab(page, 'DLPT');
  await expect(start.getByRole('radio', {name: 'Listening', exact: true})).toBeChecked();
  await expect(start.getByRole('radio', {name: '2+', exact: true})).toBeChecked();
  await expect(start.getByRole('radio', {name: /^Mini test/})).toBeChecked();
  await expect(start.getByRole('radio', {name: /^Test-like/})).toBeChecked();
  await expect(page.getByTestId('dlpt-start-btn')).toHaveText(/Start listening · Level 2\+/);
});

test('Spanish Practice reading: feedback and evidence after each question, then results, estimate and Vocab', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Reading', level: '2', mode: 'Practice'});
  await page.getByTestId('dlpt-start-btn').click();

  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 1 of 3');
  const source = page.getByTestId('dlpt-source');
  await expect(source.getByRole('link', {name: /Source: LinguaForge test feed/})).toHaveAttribute(
    'href',
    /example\.invalid/
  );
  await expect(source).toContainText('feed text, unedited');
  // A wrong first answer: the verdict, the key's explanation and the trap named, and the evidence highlighted.
  await questions(page).first().getByRole('radio').nth(1).check();
  const explanation = page.getByTestId('dlpt-explanation').first();
  await expect(explanation).toContainText('(A) is correct.');
  await expect(explanation).toContainText('Your pick (B)');
  await expect(questions(page).first().getByTestId('dlpt-feedback-verdict')).toHaveText('Not quite');
  await expect(page.getByTestId('dlpt-passage-text').locator('mark')).toBeVisible();
  await expect(questions(page).first().getByRole('radio').first()).toBeDisabled();
  await checkScreen(page, testInfo, '16-dlpt-practice-feedback');

  for (let p = 0; p < 3; p++) {
    if (p > 0) await answerAll(page);
    else
      for (let i = 1; i < (await questions(page).count()); i++)
        await questions(page).nth(i).getByRole('radio').first().check();
    if (p === 1) await expect(page.getByTestId('dlpt-back')).toBeVisible();
    await page.getByTestId('dlpt-next').click();
  }

  const results = page.getByTestId('dlpt-results');
  await expect(results.getByTestId('dlpt-score')).toHaveText(/\d+ of \d+ correct \(\d+%\)/);
  await expect(results.getByTestId('dlpt-by-type')).toContainText('Main idea');
  await expect(results.getByTestId('dlpt-estimate-reading')).toContainText(/ILR (1\+?|2\+?|3)/);
  await expect(results.getByTestId('dlpt-estimate-reading')).toContainText('from Practice mode only');
  await expect(results.getByTestId('dlpt-errors-logged')).toContainText('1 miss was added to your error log');
  await results.getByTestId('dlpt-save-missed').click();
  await expect(results.getByTestId('dlpt-save-missed')).toHaveText(/Added to Vocab/);
  await checkScreen(page, testInfo, '17-dlpt-results');

  // Back on the start screen, the progress panel shows the set.
  await results.getByRole('button', {name: 'Change setup'}).click();
  await expect(page.getByTestId('dlpt-estimate-reading')).toContainText('1 set');
});

test('Spanish Test-like listening: two plays with Next only after the audio and every answer, no Back, adaptive', async ({
  page,
  api,
}, testInfo) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Listening', level: '2', mode: 'Test-like'});
  await page.getByTestId('dlpt-start-btn').click();

  for (let p = 0; p < 3; p++) {
    await expect(questions(page).first()).toBeVisible({timeout: 15_000});
    await expect(page.getByTestId('dlpt-audio-label')).toContainText('Fallback: Audio generated from a real article');
    await expect(page.getByTestId('dlpt-passage-text')).toHaveCount(0);
    await expect(page.getByTestId('dlpt-next')).toHaveCount(0);
    await expect(page.getByTestId('dlpt-next-hint')).toContainText('Next appears when the audio has played');
    await playTwice(page);
    // CA: Next stays hidden until every question is answered.
    await questions(page).first().getByRole('radio').first().check();
    if ((await questions(page).count()) > 1) await expect(page.getByTestId('dlpt-next')).toHaveCount(0);
    await answerAll(page);
    await expect(page.getByTestId('dlpt-back')).toHaveCount(0);
    if (p === 0) await checkScreen(page, testInfo, '18-dlpt-es-listening-test');
    await page.getByTestId('dlpt-next').click();
  }
  const results = page.getByTestId('dlpt-results');
  await expect(results).toContainText('Listening · Level 2 · Test-like');
  await expect(results.getByTestId('dlpt-score')).toHaveText(/(\d+) of \1 correct \(100%\)/);
  // All correct: the passages stepped up (2 → 2+ → 3).
  await expect(results.getByText('Passage 3 · Level 3')).toBeVisible();
  await expect(results.getByTestId('dlpt-estimate-listening')).toContainText('from Test-like sets');
  expect(api.filter((c) => c.path === '/api/tts/speak').length).toBeGreaterThan(0);
  expect(api.some((c) => c.path.includes('search-headlines'))).toBe(false);
});

test('Portuguese Test-like reading: mark, Back, review with blanks warning, jump back, submit anyway', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await setLanguage(page, 'pt');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Reading', level: '2', mode: 'Test-like'});
  await expect(page.getByTestId('dlpt-rules-note')).toContainText('Portuguese DLPT5 Lower-Range rules');
  await expect(page.getByTestId('dlpt-rules-note')).toContainText('no penalty for guessing');
  await page.getByTestId('dlpt-start-btn').click();

  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  await questions(page).first().getByRole('radio').first().check();
  await page.getByTestId('dlpt-flag').check();
  // Lower-Range: Next with blanks is allowed.
  await page.getByTestId('dlpt-next').click();
  await expect(page.getByTestId('dlpt-back')).toBeVisible();
  await page.getByTestId('dlpt-back').click();
  await expect(page.getByTestId('dlpt-flag')).toBeChecked();
  await page.getByTestId('dlpt-next').click();
  await answerAll(page);
  await page.getByTestId('dlpt-next').click();
  await answerAll(page);
  await expect(page.getByTestId('dlpt-next')).toHaveText(/Review answers/);
  await page.getByTestId('dlpt-next').click();

  const review = page.getByTestId('dlpt-review');
  await expect(review.getByTestId('dlpt-blank-warning')).toContainText('no penalty for guessing');
  const first = review.getByRole('button', {name: /^Passage 1/});
  await expect(first).toContainText('Marked');
  await expect(first).toContainText('blank');
  await checkScreen(page, testInfo, '19-dlpt-pt-review');

  await first.click();
  await expect(page.getByTestId('dlpt-next')).toHaveText(/Back to review/);
  await page.getByTestId('dlpt-next').click();
  await review.getByTestId('dlpt-submit').click();
  await review.getByTestId('dlpt-submit-anyway').click();
  await expect(page.getByTestId('dlpt-results')).toContainText('Reading · Level 2 · Test-like');
});

test('Portuguese Test-like listening: no Back during the set; the review does not replay the audio', async ({page}) => {
  await page.goto('/');
  await setLanguage(page, 'pt');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Listening', level: '1+', mode: 'Test-like'});
  await page.getByTestId('dlpt-start-btn').click();
  for (let p = 0; p < 3; p++) {
    await expect(questions(page).first()).toBeVisible({timeout: 15_000});
    await expect(page.getByTestId('dlpt-back')).toHaveCount(0);
    // Lower-Range listening: up to 2 questions per passage.
    if (p === 0) await expect(questions(page)).toHaveCount(2);
    await playTwice(page);
    await page.getByTestId('dlpt-next').click();
  }
  const review = page.getByTestId('dlpt-review');
  await expect(review).toContainText('The audio does not play again');
  await review.getByRole('button', {name: /^Passage 1/}).click();
  await expect(page.getByTestId('dlpt-play-btn')).toBeDisabled();
  await answerAll(page);
  await page.getByTestId('dlpt-next').click();
  await review.getByTestId('dlpt-submit').click();
  await review.getByTestId('dlpt-submit-anyway').click();
  await expect(page.getByTestId('dlpt-results')).toContainText('Listening · Level 1+ · Test-like');
});

test('Portuguese Practice listening: replay as often as you like, text after answering, quitting saves nothing', async ({
  page,
}) => {
  await page.goto('/');
  await setLanguage(page, 'pt');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Listening', level: '2', mode: 'Practice'});
  await page.getByTestId('dlpt-start-btn').click();
  const play = page.getByTestId('dlpt-play-btn');
  await expect(play).toHaveText('Play audio', {timeout: 15_000});
  await play.click();
  await expect(play).toHaveText('Replay', {timeout: 20_000});
  await play.click();
  await expect(play).toHaveText('Replay', {timeout: 20_000});
  await expect(play).toBeEnabled();
  await expect(page.getByTestId('dlpt-passage-text')).toHaveCount(0);
  await answerAll(page);
  await expect(page.getByTestId('dlpt-passage-text')).toBeVisible();

  await page.getByRole('button', {name: 'Quit this set'}).click();
  await page.getByTestId('dlpt-quit-confirm').click();
  await expect(page.getByTestId('dlpt-start')).toBeVisible();
  await expect(page.getByTestId('dlpt-estimate-listening')).toContainText('0 sets');
});

test('DLPT: a server outage says so with Try again; offline, saved passages still make a set', async ({page}) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Reading', level: '1', mode: 'Practice'});
  // One passage online, so it is saved on the device.
  await page.getByTestId('dlpt-start-btn').click();
  await answerAll(page);
  await page.getByRole('button', {name: 'Quit this set'}).click();
  await page.getByTestId('dlpt-quit-confirm').click();

  await page.route('**/api/dlpt/pool*', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({error: 'Something went wrong on the server. Please try again.'}),
    })
  );
  await page.getByTestId('dlpt-start-btn').click();
  // The saved passage is used instead of failing.
  await expect(page.getByTestId('dlpt-offline-note')).toContainText('passages saved on this device');
  await expect(questions(page).first()).toBeVisible();
  await page.getByRole('button', {name: 'Quit this set'}).click();
  await page.getByTestId('dlpt-quit-confirm').click();

  // Nothing saved for listening: the outage is reported, and Try again recovers once the server is back.
  await setUp(page, {skill: 'Listening', level: '1', mode: 'Practice'});
  await page.getByTestId('dlpt-start-btn').click();
  const error = page.getByTestId('dlpt-pool-error');
  await expect(error).toContainText('Something went wrong on the server');
  await page.unroute('**/api/dlpt/pool*');
  await error.getByRole('button', {name: 'Try again'}).click();
  await expect(page.getByTestId('dlpt-play-btn')).toBeVisible({timeout: 15_000});
});

test('DLPT: a short passage is replaced silently without a dead-end button', async ({page}) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Reading', level: '2', mode: 'Practice'});

  let rejectedFirst = false;
  await page.route('**/api/dlpt/passage', async (route) => {
    if (!rejectedFirst) {
      rejectedFirst = true;
      await route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'This story’s feed text is too short for a passage at this level. Another passage will be used.',
          code: 'passage_too_short',
        }),
      });
      return;
    }
    await route.continue();
  });

  await page.getByTestId('dlpt-start-btn').click();
  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  await expect(page.getByRole('button', {name: /Use another passage/i})).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 1 of 3');

  for (let p = 0; p < 3; p++) {
    await answerAll(page);
    await page.getByTestId('dlpt-next').click();
  }
  await expect(page.getByTestId('dlpt-results')).toBeVisible();
  await expect(page.getByTestId('dlpt-score')).toHaveText(/\d+ of \d+ correct/);
});

test('DLPT: a slow generation or timeout shows a calm preparing state and recovers automatically', async ({page}) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Reading', level: '2', mode: 'Practice'});

  let passageAttempts = 0;
  await page.route('**/api/dlpt/passage', async (route) => {
    passageAttempts += 1;
    if (passageAttempts === 1) {
      await new Promise((r) => setTimeout(r, 450));
      await route.fulfill({
        status: 504,
        contentType: 'application/json',
        body: JSON.stringify({error: 'The AI took too long to respond. Please try again.'}),
      });
      return;
    }
    await route.continue();
  });

  await page.getByTestId('dlpt-start-btn').click();
  await expect(page.getByTestId('dlpt-loading-passage')).toContainText('Preparing passage 1 of 3');
  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(passageAttempts).toBeGreaterThanOrEqual(2);

  for (let p = 0; p < 3; p++) {
    await answerAll(page);
    await page.getByTestId('dlpt-next').click();
  }
  await expect(page.getByTestId('dlpt-results')).toBeVisible();
});

test('DLPT: when fewer usable passages exist, a smaller set finishes gracefully and says so', async ({page}) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Reading', level: '2', mode: 'Practice'});

  // Return only 2 usable passages for a 3-passage Short set.
  await page.route('**/api/dlpt/pool*', async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {items: unknown[]; lastRefreshedAt: string; practiceFallback: boolean};
    await route.fulfill({
      response,
      json: {...body, items: body.items.slice(0, 2)},
    });
  });

  await page.getByTestId('dlpt-start-btn').click();
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 1 of 2');
  await expect(page.getByTestId('dlpt-shortened-banner')).toContainText('Only 2 passages were available');

  for (let p = 0; p < 2; p++) {
    await answerAll(page);
    await page.getByTestId('dlpt-next').click();
  }

  const results = page.getByTestId('dlpt-results');
  await expect(results).toBeVisible();
  await expect(results.getByTestId('dlpt-shortened-note')).toContainText('Only 2 passages were available');
});

test('DLPT Level 3 reading: multi-paragraph passage, at most 3 questions, inline CC BY 3.0 attribution, and paragraph breaks preserved', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Reading', level: '3', mode: 'Practice'});
  await page.getByTestId('dlpt-start-btn').click();

  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  const qCount = await questions(page).count();
  expect(qCount).toBeGreaterThanOrEqual(1);
  expect(qCount).toBeLessThanOrEqual(3);

  // Passage 1 has author + CC BY 3.0 license metadata rendered inline on the source line.
  const source = page.getByTestId('dlpt-source');
  await expect(source.getByTestId('dlpt-source-author')).toContainText('By Laura Vidal');
  await expect(source.getByTestId('dlpt-source-license')).toContainText('CC BY 3.0');
  await expect(source.getByTestId('dlpt-source-license')).toHaveAttribute(
    'href',
    'https://creativecommons.org/licenses/by/3.0/'
  );
  await checkScreen(page, testInfo, '20-dlpt-level3-attribution');

  const passageEl = page.getByTestId('dlpt-passage-text');
  const rawText = (await passageEl.textContent()) ?? '';
  expect(rawText.split(/\n\s*\n/).filter(Boolean).length).toBeGreaterThanOrEqual(2);
  expect(rawText.split(/\s+/).filter(Boolean).length).toBeGreaterThanOrEqual(190);

  // Answering highlights evidence while keeping the paragraph breaks intact.
  await questions(page).first().getByRole('radio').first().check();
  await expect(passageEl.locator('mark')).toBeVisible();
  const afterHighlight = (await passageEl.textContent()) ?? '';
  expect(afterHighlight.split(/\n\s*\n/).filter(Boolean).length).toBeGreaterThanOrEqual(2);

  // Passage 2 has CC BY 3.0 license metadata without an author tag: falls back cleanly to publisher + license.
  await page.getByTestId('dlpt-next').click();
  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  await expect(source.getByTestId('dlpt-source-author')).toHaveCount(0);
  await expect(source.getByTestId('dlpt-source-license')).toContainText('CC BY 3.0');
});

test('DLPT: persistent AI/server outage stops after 2 passages with Try again instead of burning the pool', async ({
  page,
}) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Reading', level: '2', mode: 'Practice'});

  let passageRequests = 0;
  await page.route('**/api/dlpt/passage', async (route) => {
    passageRequests += 1;
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({error: 'The AI service is temporarily unavailable.'}),
    });
  });

  await page.getByTestId('dlpt-start-btn').click();
  const errorBox = page.getByTestId('dlpt-passage-error');
  await expect(errorBox).toBeVisible({timeout: 15_000});
  await expect(errorBox).toContainText('temporarily unavailable');
  // At most 2 passages attempted (up to 2 attempts each = 4 HTTP calls), never the whole pool.
  expect(passageRequests).toBeLessThanOrEqual(4);
  expect(passageRequests).toBeGreaterThanOrEqual(2);

  await page.unroute('**/api/dlpt/passage');
  await errorBox.getByRole('button', {name: 'Try again'}).click();
  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 1 of 3');
});

test('DLPT Test-like listening: mid-passage audio failure recovers via Try audio again, Continue without audio, or Skip after answering', async ({
  page,
}, testInfo) => {
  type E2EAudioWin = {
    e2eAudio: {
      setPlan: (plan: Array<'ok' | 'fail'>) => void;
      plays: () => number;
      resetPlays: () => void;
    };
  };

  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Listening', level: '2', mode: 'Test-like'});
  await page.getByTestId('dlpt-start-btn').click();
  await expect(questions(page).first()).toBeVisible({timeout: 15_000});

  // 1) Failure before any play finishes: only Try audio again and Skip this passage appear (no Continue without audio).
  await page.evaluate(() => (window as unknown as E2EAudioWin).e2eAudio.setPlan(['fail']));
  await page.getByTestId('dlpt-play-btn').click();
  const errorAlert = page.getByTestId('dlpt-audio-error');
  await expect(errorAlert).toBeVisible({timeout: 10_000});
  await expect(errorAlert.getByTestId('dlpt-audio-error-details')).toContainText(/Details:/);
  await expect(errorAlert.getByTestId('dlpt-audio-retry')).toBeVisible();
  await expect(errorAlert.getByTestId('dlpt-audio-skip')).toBeVisible();
  await expect(errorAlert.getByTestId('dlpt-audio-continue')).toHaveCount(0);

  // 2) Retry -> Play 1 succeeds, Play 2 fails -> answer Q1 -> all three recovery buttons appear.
  await page.evaluate(() => (window as unknown as E2EAudioWin).e2eAudio.setPlan(['ok', 'fail']));
  await errorAlert.getByTestId('dlpt-audio-retry').click();
  await expect(errorAlert).toBeVisible({timeout: 15_000});
  await questions(page).first().getByRole('radio').first().check();
  await expect(questions(page).first().getByRole('radio').first()).toBeChecked();
  await expect(errorAlert.getByTestId('dlpt-audio-retry')).toBeVisible();
  await expect(errorAlert.getByTestId('dlpt-audio-continue')).toBeVisible();
  await expect(errorAlert.getByTestId('dlpt-audio-skip')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await checkScreen(page, testInfo, '21-dlpt-audio-recovery');

  // 3) Skip this passage after answering clears partial answers and swaps in a fresh passage in slot 1.
  await errorAlert.getByTestId('dlpt-audio-skip').click();
  await expect(errorAlert).toHaveCount(0);
  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 1 of 3');
  await expect(questions(page).first().getByRole('radio').first()).not.toBeChecked();

  // 4) On the fresh Passage 1: Play 1 succeeds, Play 2 fails, then Try audio again plays ONLY the remaining 1 play.
  await page.evaluate(() => {
    const ctrl = (window as unknown as E2EAudioWin).e2eAudio;
    ctrl.resetPlays();
    ctrl.setPlan(['ok', 'fail', 'ok']);
  });
  await page.getByTestId('dlpt-play-btn').click();
  await expect(errorAlert).toBeVisible({timeout: 15_000});
  await errorAlert.getByTestId('dlpt-audio-retry').click();
  await expect(page.getByTestId('dlpt-play-btn')).toHaveText(/Played twice · no more replays/, {timeout: 15_000});
  await expect(page.getByTestId('dlpt-play-btn')).toBeDisabled();
  const totalPlays = await page.evaluate(() => (window as unknown as E2EAudioWin).e2eAudio.plays());
  expect(totalPlays).toBe(2);
  await answerAll(page);
  await page.getByTestId('dlpt-next').click();
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 2 of 3');

  // 5) On Passage 2: Play 1 succeeds, Play 2 fails, learner answers Q1 and chooses Continue without audio.
  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  await page.evaluate(() => (window as unknown as E2EAudioWin).e2eAudio.setPlan(['ok', 'fail']));
  await page.getByTestId('dlpt-play-btn').click();
  await expect(errorAlert).toBeVisible({timeout: 15_000});
  await questions(page).first().getByRole('radio').first().check();
  await errorAlert.getByTestId('dlpt-audio-continue').click();
  await expect(errorAlert).toHaveCount(0);
  await expect(page.getByTestId('dlpt-play-btn')).toBeDisabled();
  await expect(page.getByTestId('dlpt-play-btn')).toHaveText(/Continuing without audio/);
  await expect(page.getByTestId('dlpt-passage-text')).toHaveCount(0);
  await expect(questions(page).first().getByRole('radio').first()).toBeChecked();
  // Spanish CA still requires all questions on the passage to be answered before Next appears.
  await answerAll(page);
  await expect(page.getByTestId('dlpt-next')).toBeVisible();
  await page.getByTestId('dlpt-next').click();
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 3 of 3');
});

test('DLPT Practice listening: delayed /api/tts/speak plays cleanly after Play tap, and 503 falls back to device voice with calm note', async ({
  page,
  api,
}) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Listening', level: '2', mode: 'Practice'});

  // 1) Delay /api/tts/speak by 700ms after tapping Play (simulating slow LTE/VPN response).
  let ttsCalls = 0;
  await page.route('**/api/tts/speak', async (route) => {
    ttsCalls += 1;
    await new Promise((r) => setTimeout(r, 700));
    await route.continue();
  });

  await page.getByTestId('dlpt-start-btn').click();
  const play = page.getByTestId('dlpt-play-btn');
  await expect(play).toHaveText('Play audio', {timeout: 15_000});
  await play.click();
  await expect(play).toContainText('Preparing audio');
  await expect(play).toHaveText('Replay', {timeout: 15_000});
  await expect(page.getByTestId('dlpt-audio-error')).toHaveCount(0);
  expect(ttsCalls).toBeGreaterThanOrEqual(1);
  const firstTtsBody = api.find((c) => c.path === '/api/tts/speak')?.requestBody ?? '';
  expect(firstTtsBody).toContain('"lang":"es-MX"');

  // 2) Move to passage 2 where /api/tts/speak fails with 503 tts_unavailable -> immediate device voice fallback, no error alert.
  await answerAll(page);
  await page.getByTestId('dlpt-next').click();
  await expect(play).toHaveText('Play audio', {timeout: 15_000});
  await page.unroute('**/api/tts/speak');
  await page.route('**/api/tts/speak', async (route) => {
    await new Promise((r) => setTimeout(r, 250));
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({error: 'Natural voice is unavailable.', code: 'tts_unavailable'}),
    });
  });

  await play.click();
  await expect(page.getByTestId('dlpt-device-voice-note')).toHaveText("Using your phone's voice", {timeout: 15_000});
  await expect(play).toHaveText('Replay', {timeout: 15_000});
  await expect(page.getByTestId('dlpt-audio-error')).toHaveCount(0);
});

/** Picks "Real audio only" under Options on the start screen. */
async function realAudioOnly(page: Page) {
  await page.locator('details summary', {hasText: 'Options'}).click();
  await page.getByTestId('dlpt-audio-pref-real-only').click();
  await expect(page.getByTestId('dlpt-audio-pref-real-only')).toHaveAttribute('aria-pressed', 'true');
}

/** The reviewed library clip's provenance: label, source, license, attribution and the AI-questions note. */
async function expectLibraryProvenance(page: Page, scope = page.locator('body')) {
  await expect(scope.getByTestId('dlpt-audio-label').first()).toContainText('Real recording');
  await expect(scope.getByTestId('dlpt-source').first()).toContainText('Source: E2E fixture recordings');
  await expect(scope.getByTestId('dlpt-source-license').first()).toContainText('CC BY 4.0');
  await expect(scope.getByTestId('dlpt-source-attribution').first()).toContainText('Test audio, not a real broadcast');
  await expect(scope.getByTestId('dlpt-ai-questions-note').first()).toContainText(
    'Only the questions were written by AI'
  );
}

test('DLPT real clip, Spanish Test-like: the reviewed recording plays twice, with zero TTS and zero Gemini calls', async ({
  page,
  api,
}, testInfo) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Listening', level: '3', mode: 'Test-like'});
  await realAudioOnly(page);
  await checkScreen(page, testInfo, '22-dlpt-real-audio-options');

  await page.getByTestId('dlpt-start-btn').click();
  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  await expectLibraryProvenance(page);
  await expect(page.getByTestId('dlpt-passage-text')).toHaveCount(0);
  await expect(page.getByTestId('dlpt-next')).toHaveCount(0);
  await expect(questions(page)).toHaveCount(2);

  await playTwice(page);
  await expect(page.getByTestId('dlpt-real-audio-note')).toContainText('reviewed audio library');
  await answerAll(page);
  await page.getByTestId('dlpt-orientation').scrollIntoViewIfNeeded();
  await checkScreen(page, testInfo, '23-dlpt-real-audio-listening');

  await page.getByTestId('dlpt-next').click();
  const results = page.getByTestId('dlpt-results');
  await expect(results).toBeVisible({timeout: 15_000});
  await expect(results.getByTestId('dlpt-score')).toHaveText(/2 of 2 correct \(100%\)/);
  await expect(results.getByTestId('dlpt-audio-label')).toContainText('Real recording');
  const replayBtn = results.getByTestId('dlpt-results-replay-audio');
  await expect(replayBtn).toBeVisible();
  await replayBtn.click();
  await checkScreen(page, testInfo, '24-dlpt-real-audio-results');

  // The real-audio note above shows the clip played from /api/dlpt/audio/:id. Nothing is synthesized and no question
  // is written while the learner waits.
  expect(api.filter((c) => c.path === '/api/tts/speak').length).toBe(0);
  const calls = (await (await page.request.get('/__fixtures/calls')).json()) as Record<string, number>;
  expect(calls['dlpt-questions.json'] ?? 0).toBe(0);
  expect(calls['dlpt-verify.json'] ?? 0).toBe(0);
});

test('DLPT real clip, Spanish Practice: replay freely, then the reviewed transcript appears after answering', async ({
  page,
}) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Listening', level: '3', mode: 'Practice'});
  await page.getByTestId('dlpt-start-btn').click();

  const play = page.getByTestId('dlpt-play-btn');
  await expect(play).toHaveText('Play audio', {timeout: 15_000});
  await expectLibraryProvenance(page);
  await play.click();
  await expect(play).toHaveText('Replay', {timeout: 20_000});
  await play.click();
  await expect(play).toHaveText('Replay', {timeout: 20_000});
  await expect(page.getByTestId('dlpt-passage-text')).toHaveCount(0);
  await answerAll(page);
  await expect(page.getByTestId('dlpt-passage-text')).toContainText('archivo sonoro');
});

test('DLPT real clip, Portuguese Test-like: the real recording comes first, then a clearly labelled fallback', async ({
  page,
}) => {
  await page.goto('/');
  await setLanguage(page, 'pt');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Listening', level: '2+', mode: 'Test-like'});
  await page.getByTestId('dlpt-start-btn').click();

  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  await expectLibraryProvenance(page);
  await playTwice(page);
  await answerAll(page);
  await page.getByTestId('dlpt-next').click();

  // No second reviewed clip exists in Portuguese, so the next passage is a labelled voice fallback.
  await expect(questions(page).first()).toBeVisible({timeout: 15_000});
  await expect(page.getByTestId('dlpt-audio-label')).toContainText('Fallback: Audio generated from a real article');
  await expect(page.getByTestId('dlpt-source-attribution')).toHaveCount(0);
});

test('DLPT real clip, Portuguese Practice with Real audio only: one reviewed clip, credited, then results', async ({
  page,
}) => {
  await page.goto('/');
  await setLanguage(page, 'pt');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Listening', level: '2+', mode: 'Practice'});
  await realAudioOnly(page);
  await page.getByTestId('dlpt-start-btn').click();

  const play = page.getByTestId('dlpt-play-btn');
  await expect(play).toHaveText('Play audio', {timeout: 15_000});
  await expectLibraryProvenance(page);
  await play.click();
  await expect(play).toHaveText('Replay', {timeout: 20_000});
  await answerAll(page);
  await expect(page.getByTestId('dlpt-passage-text')).toContainText('feira do bairro');
  await page.getByTestId('dlpt-next').click();
  const results = page.getByTestId('dlpt-results');
  await expect(results).toBeVisible({timeout: 15_000});
  await expectLibraryProvenance(page, results);
});

test('DLPT Real audio only empty state offers a one-tap Allow voice fallback button', async ({page}) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');
  await setUp(page, {skill: 'Listening', level: '2', mode: 'Practice'});

  await page.locator('details summary', {hasText: 'Options'}).click();
  await page.getByTestId('dlpt-audio-pref-real-only').click();
  await page.locator('#dlpt-topic').selectOption('security');
  await page.getByTestId('dlpt-start-btn').click();

  const empty = page.getByTestId('dlpt-empty');
  await expect(empty).toBeVisible({timeout: 15_000});
  await expect(empty).toContainText('No real audio recordings matched these choices right now');
  await empty.getByTestId('dlpt-allow-tts-fallback').click();

  // Switching to voice fallback clears topic mismatch or falls back to available passages cleanly.
  await expect(page.getByTestId('dlpt-empty').or(questions(page).first())).toBeVisible({timeout: 15_000});
});

test('DLPT practice sessions stay cached across accidental tab switches (Listening & Reading) and clear on finish or quit', async ({
  page,
}) => {
  await page.goto('/');
  await gotoTab(page, 'DLPT');

  // 1) Listening Practice: complete passages 1 & 2, reach passage 3, play audio, accidentally bump Vocab, return to DLPT.
  await setUp(page, {skill: 'Listening', level: '2', mode: 'Practice'});
  await page.getByTestId('dlpt-start-btn').click();

  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 1 of 3', {timeout: 15_000});
  await answerAll(page);
  await page.getByTestId('dlpt-next').click();

  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 2 of 3', {timeout: 15_000});
  await answerAll(page);
  await page.getByTestId('dlpt-next').click();

  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 3 of 3', {timeout: 15_000});
  const play = page.getByTestId('dlpt-play-btn');
  await expect(play).toHaveText('Play audio', {timeout: 15_000});
  await play.click();
  await expect(play).toHaveText('Replay', {timeout: 20_000});

  // Accidentally tap Vocab, then immediately return to DLPT.
  await gotoTab(page, 'Vocab');
  await gotoTab(page, 'DLPT');

  // Back on Passage 3 of 3 with resume notice and preserved Replay state.
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 3 of 3');
  await expect(page.getByTestId('dlpt-resumed-banner')).toContainText('Picked up where you left off · Passage 3 of 3');
  await expect(page.getByTestId('dlpt-play-btn')).toHaveText('Replay');

  // Finish passage 3 -> results include all 3 passages, and the active draft is cleared.
  await answerAll(page);
  await page.getByTestId('dlpt-next').click();
  const results = page.getByTestId('dlpt-results');
  await expect(results).toBeVisible({timeout: 15_000});
  await expect(results.getByTestId('dlpt-score')).toHaveText(/(\d+) of \1 correct \(100%\)/);

  await gotoTab(page, 'Vocab');
  await gotoTab(page, 'DLPT');
  await expect(page.getByTestId('dlpt-start')).toBeVisible();

  // 2) Reading Practice: answer passage 1, move to passage 2, switch to Vocab & return, verify Back shows saved answer, then Quit clears draft.
  await setUp(page, {skill: 'Reading', level: '2', mode: 'Practice'});
  await page.getByTestId('dlpt-start-btn').click();
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 1 of 3', {timeout: 15_000});
  await answerAll(page);
  await page.getByTestId('dlpt-next').click();
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 2 of 3', {timeout: 15_000});

  await gotoTab(page, 'Vocab');
  await gotoTab(page, 'DLPT');
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 2 of 3');
  await expect(page.getByTestId('dlpt-resumed-banner')).toContainText('Picked up where you left off · Passage 2 of 3');

  // Confirm Passage 1's answer is still intact via Back.
  await page.getByTestId('dlpt-back').click();
  await expect(page.getByTestId('dlpt-progress')).toHaveText('Passage 1 of 3');
  await expect(questions(page).first().getByRole('radio').first()).toBeChecked();

  // Explicit Quit clears the cached session so returning to DLPT opens the start screen.
  await page.getByRole('button', {name: 'Quit this set'}).click();
  await page.getByTestId('dlpt-quit-confirm').click();
  await expect(page.getByTestId('dlpt-start')).toBeVisible();
  await gotoTab(page, 'Vocab');
  await gotoTab(page, 'DLPT');
  await expect(page.getByTestId('dlpt-start')).toBeVisible();
});

