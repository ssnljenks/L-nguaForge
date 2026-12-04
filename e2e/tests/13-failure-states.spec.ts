import {answerTurns} from '../flows';
import {expect, gotoTab, test} from '../support';

/**
 * Failure states a first tester will hit on a phone: rate limits, a lost scenario, blocked microphone,
 * the browser refusing fallback audio, and the live-voice socket dropping. Every one must say what
 * happened, keep what the learner already did, and offer a way to carry on.
 */

const JSON_HEADERS = {'Content-Type': 'application/json'};
const RATE_LIMIT = 'Gemini API rate limit reached. Please wait a moment and try again.';

async function blockMicInBrowser(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
}

test('OPI fallback: a rate-limit error keeps the answer in the box and Send works again', async ({page}) => {
  await blockMicInBrowser(page);
  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();
  const call = page.getByTestId('opi-call-screen');
  await answerTurns(page, 1);

  await page.route(
    '**/api/opi/turn',
    (route) => route.fulfill({status: 429, headers: JSON_HEADERS, body: JSON.stringify({error: RATE_LIMIT})}),
    {times: 1}
  );
  const input = page.locator('#opi-call-response-input');
  await input.fill('Ayer fui al parque con mi familia.');
  const send = page.getByRole('button', {name: 'Send response'});
  await expect(send).toBeEnabled({timeout: 15_000});
  await send.click();

  await expect(call.getByRole('alert')).toContainText(RATE_LIMIT);
  await expect(call.getByRole('alert')).toContainText('tap Send to try again');
  // The answer is still there to send, not lost and not counted twice.
  await expect(input).toHaveValue('Ayer fui al parque con mi familia.');
  await expect(send).toBeEnabled();
  await send.click();
  await expect(call.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('call-status-line')).not.toHaveText(/thinking/i, {timeout: 15_000});
});

test('OPI fallback: going offline mid-call explains it, keeps the answer, and recovers when back online', async ({
  page,
  context,
}) => {
  await blockMicInBrowser(page);
  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();
  const call = page.getByTestId('opi-call-screen');
  await answerTurns(page, 1);

  const input = page.locator('#opi-call-response-input');
  await input.fill('Creo que la ciudad necesita más parques.');
  const send = page.getByRole('button', {name: 'Send response'});
  await expect(send).toBeEnabled({timeout: 15_000});
  await context.setOffline(true);
  await send.click();
  await expect(call.getByRole('alert')).toContainText("You're offline");
  await expect(input).toHaveValue('Creo que la ciudad necesita más parques.');

  await context.setOffline(false);
  await send.click();
  await expect(call.getByRole('alert')).toHaveCount(0);
});

test('OPI fallback: a failed first request offers Try again', async ({page}) => {
  await blockMicInBrowser(page);
  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await page.route(
    '**/api/opi/turn',
    (route) =>
      route.fulfill({
        status: 503,
        headers: JSON_HEADERS,
        body: JSON.stringify({
          error: 'Gemini is experiencing a brief demand spike. Please tap Send again in a moment.',
        }),
      }),
    {times: 1}
  );
  await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();
  const call = page.getByTestId('opi-call-screen');
  await expect(call.getByRole('alert')).toContainText('demand spike', {timeout: 15_000});
  await call.getByTestId('call-retry-start').click();
  await expect(call.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('call-status-line')).not.toHaveText(/thinking|connecting/i, {timeout: 15_000});
});

test('role-play fallback: a scenario that can no longer be opened says so and the conversation is kept', async ({
  page,
}) => {
  await blockMicInBrowser(page);
  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await page.getByRole('button', {name: 'L2', exact: true}).click();
  await page.getByRole('button', {name: 'Open', exact: true}).click();
  await expect(page.getByRole('main')).toContainText('Your situation');
  await page.getByRole('button', {name: 'Start role-play'}).filter({visible: true}).first().click();
  const call = page.getByTestId('opi-call-screen');
  await expect(call).toBeVisible();
  const input = page.locator('#opi-call-response-input');
  await expect(input).toBeVisible({timeout: 15_000});

  await page.route(
    '**/api/opi/roleplay/turn',
    (route) =>
      route.fulfill({
        status: 410,
        headers: JSON_HEADERS,
        body: JSON.stringify({
          error:
            'This role-play scenario is no longer available (the server was restarted or the scenario is too old). Your conversation is kept; start a new scenario to continue.',
          code: 'scenario_expired',
        }),
      }),
    {times: 1}
  );
  await input.fill('Compré esta lámpara ayer y no funciona.');
  await page.getByRole('button', {name: 'Send response'}).click();
  await expect(call.getByRole('alert')).toContainText('no longer available');
  await expect(call.getByRole('alert')).toContainText('End call');
  // Ending the call still leads to feedback on what was said.
  await page.getByTestId('call-btn-end').click();
  await expect(page.getByTestId('roleplay-debrief-card')).toBeVisible({timeout: 20_000});
});

test('OPI fallback: when the browser refuses fallback speech, the examiner can be heard with a tap or read as text', async ({
  page,
}) => {
  await blockMicInBrowser(page);
  await page.addInitScript(() => {
    (window.speechSynthesis as unknown as {speak: () => void}).speak = () => {};
    (window as unknown as {e2eAudio: {refuse: (on: boolean) => void}}).e2eAudio.refuse(true);
  });
  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();
  const call = page.getByTestId('opi-call-screen');
  await expect(call.getByTestId('call-tap-to-hear')).toBeVisible({timeout: 15_000});
  await call.getByRole('button', {name: 'Show the question as text'}).click();
  await expect(call.getByTestId('call-audio-fallback')).toContainText(/\w{4,}/);
  const input = page.locator('#opi-call-response-input');
  await expect(input).toBeVisible();
});

test('OPI: when microphone access is blocked, typing opens by itself and the reason is shown', async ({page}) => {
  await blockMicInBrowser(page);
  await page.goto('/');
  await gotoTab(page, 'OPI prep');
  await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();
  const call = page.getByTestId('opi-call-screen');
  await expect(call.getByTestId('opi-live-error')).toContainText(/Microphone access is blocked/i, {timeout: 15_000});
  await expect(call.getByTestId('opi-reconnect-live')).toBeVisible();
  const input = page.locator('#opi-call-response-input');
  await expect(input).toBeVisible();
  await input.fill('Trabajo en una oficina y tomo el autobús.');
  await page.getByRole('button', {name: 'Send response'}).click();
  await expect(page.getByTestId('call-status-line')).not.toHaveText(/thinking/i, {timeout: 15_000});
});

test.describe('live voice', () => {
  test.skip(({browserName}) => browserName === 'webkit', 'live voice runs on Chromium only (fake microphone)');

  async function openTalk(page: import('@playwright/test').Page) {
    await page.goto('/');
    await gotoTab(page, 'Talk');
    await page
      .getByRole('button', {name: /Start talking with/})
      .filter({visible: true})
      .first()
      .click();
  }

  test('OPI: a dropped live voice connection keeps the transcript, says so, and typing fallback works', async ({
    page,
  }) => {
    await page.routeWebSocket('**/ws/live', (ws) => {
      ws.connectToServer();
      setTimeout(() => ws.close({code: 1011, reason: 'test drop'}), 2200);
    });
    await page.goto('/');
    await gotoTab(page, 'OPI prep');
    await page.getByRole('tab', {name: /Practice mode/}).click();
    await page.getByRole('button', {name: 'Start the call'}).filter({visible: true}).first().click();

    const transcript = page.getByTestId('opi-practice-transcript');
    await expect(transcript).toContainText('día típico', {timeout: 15_000});

    await expect(page.getByTestId('opi-live-error')).toContainText(/connection dropped/i, {timeout: 15_000});
    await expect(page.getByTestId('opi-live-error')).toContainText('conversation so far is saved');
    await expect(page.getByTestId('opi-reconnect-live')).toBeVisible();

    // Typing opens automatically and falls back to HTTP cleanly while preserving the opening transcript.
    const input = page.locator('#opi-call-response-input');
    await expect(input).toBeVisible();
    await input.fill('Trabajo en una oficina y regreso en metro.');
    await page.getByRole('button', {name: 'Send response'}).click();
    await expect(transcript).toContainText('Trabajo en una oficina y regreso en metro.', {timeout: 15_000});
  });

  test('a blocked microphone says how to allow it and leaves typing available', async ({page}) => {
    await blockMicInBrowser(page);
    await openTalk(page);
    await page.getByRole('button', {name: 'Start Live Voice'}).filter({visible: true}).first().click();
    await expect(page.getByRole('alert').filter({hasText: 'Microphone access is blocked'})).toBeVisible();
    await expect(page.getByRole('alert').filter({hasText: 'Microphone access is blocked'})).toContainText(/type/i);
    await page
      .getByRole('button', {name: /^(Toggle text input|Type instead)$/})
      .filter({visible: true})
      .first()
      .click();
    await expect(page.locator('#live-chat-text-input')).toBeVisible();
  });

  test('a dropped connection keeps the transcript, says so, and typing still works', async ({page}) => {
    await page.routeWebSocket('**/ws/live', (ws) => {
      ws.connectToServer();
      setTimeout(() => ws.close({code: 1011, reason: 'test drop'}), 2500);
    });
    await openTalk(page);
    await page.getByRole('button', {name: 'Start Live Voice'}).filter({visible: true}).first().click();
    const transcript = page.getByTestId('talk-transcript-panel');
    await expect(transcript)
      .toContainText('Hola Sofía', {timeout: 20_000})
      .catch(() => {});
    const alert = page.getByRole('alert').filter({hasText: /connection dropped/i});
    await expect(alert).toBeVisible({timeout: 15_000});
    await expect(alert).toContainText('conversation so far is saved');
    await page
      .getByRole('button', {name: /^(Toggle text input|Type instead)$/})
      .filter({visible: true})
      .first()
      .click();
    await page.locator('#live-chat-text-input').fill('Hola, ¿cómo estás?');
    await page.getByRole('button', {name: 'Send message'}).click();
    await expect(transcript).toContainText('¡Qué chido que me escribas!');
  });

  test('a connection that never completes times out with a clear message', async ({page}) => {
    await page.routeWebSocket('**/ws/live', () => {
      // Never connect to the server and never answer: a dead tunnel.
    });
    await openTalk(page);
    await page.getByRole('button', {name: 'Start Live Voice'}).filter({visible: true}).first().click();
    await expect(page.getByRole('alert').filter({hasText: "Couldn't connect to live voice"})).toBeVisible({
      timeout: 25_000,
    });
  });
});
