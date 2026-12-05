import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import {expect, type Page, type Request, test as base, type TestInfo} from '@playwright/test';

/**
 * Shared fixtures for the e2e suite.
 * - Browser speech APIs are stubbed: SpeechRecognition "hears" the next queued utterance shortly after
 *   start() (window.e2eSpeech.say(...) queues more), and speechSynthesis finishes each utterance at
 *   once, so OPI and role-play calls move on without real audio. Natural-voice (Gemini TTS) clips are
 *   stubbed the same way (window.e2eAudio.refuse(true) simulates an autoplay refusal).
 * - The data-safety notice is pre-acknowledged, and the first-visit install prompt, the iPhone Home Screen tip and the
 *   backup reminder pre-dismissed, unless a test opts out with `freshInstall` (01-first-launch, 18-backup-restore and
 *   19-storage-persistence check them).
 * - `api` records every /api request and response body, for assertions on real network payloads.
 */

export const DEFAULT_UTTERANCES = [
  'Trabajo en una oficina en el centro y tomo el autobús todos los días.',
  'El fin de semana pasado fui al mercado con mi familia y compramos fruta.',
  'Para las vacaciones voy a viajar a la playa con mis amigos.',
  'Si las oficinas cierran, la gente va a usar menos el metro.',
  'Muchas gracias a usted.',
];

function installSpeechStubs(utterances: string[]) {
  type Listener = ((event?: unknown) => void) | null;
  const queue = [...utterances];
  (window as unknown as {e2eSpeech: unknown}).e2eSpeech = {
    say: (text: string) => queue.unshift(text),
    remaining: () => queue.length,
  };
  class FakeRecognition {
    continuous = false;
    interimResults = false;
    lang = 'es-ES';
    onresult: Listener = null;
    onerror: Listener = null;
    onend: Listener = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    start() {
      this.timer = setTimeout(() => {
        const text = queue.shift() ?? 'Sí, claro.';
        const result = Object.assign([{transcript: text, confidence: 0.95}], {isFinal: true});
        this.onresult?.({resultIndex: 0, results: [result]});
      }, 300);
    }
    stop() {
      if (this.timer) clearTimeout(this.timer);
      setTimeout(() => this.onend?.(), 0);
    }
    abort() {
      this.stop();
    }
  }
  Object.defineProperty(window, 'SpeechRecognition', {value: FakeRecognition, configurable: true});
  Object.defineProperty(window, 'webkitSpeechRecognition', {value: FakeRecognition, configurable: true});

  const audioControl = {
    refuse: false,
    plan: [] as Array<'ok' | 'fail'>,
    plays: 0,
    failDeviceVoice: false,
  };
  const synth = {
    speaking: false,
    pending: false,
    paused: false,
    onvoiceschanged: null as Listener,
    getVoices: () => [],
    cancel() {},
    pause() {},
    resume() {},
    speak(utterance: {onstart?: Listener; onend?: Listener; onerror?: Listener}) {
      if (audioControl.failDeviceVoice) {
        setTimeout(() => utterance.onerror?.({error: 'synthesis-failed'}), 0);
        return;
      }
      setTimeout(() => utterance.onstart?.(), 0);
      setTimeout(() => utterance.onend?.(), 50);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  Object.defineProperty(window, 'speechSynthesis', {value: synth, configurable: true});

  // Natural-voice (Gemini TTS) clips play through a detached `new Audio()` element (src/services/ttsService.ts).
  // Like browser speech, they are stubbed: the clip "plays" for ~60 ms and ends, without the media backend.
  // Playwright's WebKit on Linux stalls its media stack after many real clips in one browser (CI: the page froze
  // right after the TTS response, and the retry in a fresh browser passed). `window.e2eAudio.refuse(true)` makes
  // play() reject like an autoplay refusal, and `window.e2eAudio.setPlan(['ok', 'fail'])` scripts playback failures.
  // Audio created with a URL (OPI clip replay) and <audio> elements in the page (Brief) stay real.
  (window as unknown as {e2eAudio: unknown}).e2eAudio = {
    refuse: (on: boolean) => (audioControl.refuse = on),
    setPlan: (plan: Array<'ok' | 'fail'>) => {
      audioControl.plan = [...plan];
      audioControl.failDeviceVoice = false;
    },
    plays: () => audioControl.plays,
    resetPlays: () => {
      audioControl.plays = 0;
    },
  };
  const RealAudio = window.Audio;
  class StubAudio extends EventTarget {
    src = '';
    muted = false;
    volume = 1;
    playbackRate = 1;
    preload = '';
    currentTime = 0;
    ended = false;
    paused = true;
    onended: ((e: Event) => void) | null = null;
    onerror: ((e: Event) => void) | null = null;
    onplay: ((e: Event) => void) | null = null;
    play() {
      if (audioControl.refuse) {
        return Promise.reject(new DOMException('play() can only be initiated by a user gesture.', 'NotAllowedError'));
      }
      if (!this.muted) {
        const next = audioControl.plan.length > 0 ? audioControl.plan.shift() : 'ok';
        if (next === 'fail') {
          audioControl.failDeviceVoice = true;
          return Promise.reject(new DOMException('Simulated audio failure', 'EncodingError'));
        }
        audioControl.failDeviceVoice = false;
        audioControl.plays += 1;
      }
      this.paused = false;
      this.ended = false;
      this.currentTime = 0;
      const src = this.src;
      setTimeout(() => {
        if (this.src === src && !this.paused) this.currentTime = 0.05;
      }, 10);
      setTimeout(() => {
        if (this.src !== src || this.paused) return;
        this.ended = true;
        this.paused = true;
        this.onended?.(new Event('ended'));
      }, 60);
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
    load() {}
  }
  function E2EAudio(src?: string) {
    return src === undefined ? new StubAudio() : new RealAudio(src);
  }
  (window as unknown as {Audio: unknown}).Audio = E2EAudio;
  if (!('SpeechSynthesisUtterance' in window)) {
    (window as unknown as {SpeechSynthesisUtterance: unknown}).SpeechSynthesisUtterance = class {
      text: string;
      constructor(text: string) {
        this.text = text;
      }
    };
  }
}

export interface ApiCall {
  method: string;
  path: string;
  requestBody: string;
  status: number;
  responseBody: string;
}

type Fixtures = {
  freshInstall: boolean;
  utterances: string[];
  api: ApiCall[];
};

export const test = base.extend<Fixtures>({
  freshInstall: [false, {option: true}],
  utterances: [DEFAULT_UTTERANCES, {option: true}],
  api: async ({page}, provide) => {
    const calls: ApiCall[] = [];
    const pending: Promise<void>[] = [];
    page.on('requestfinished', (req: Request) => {
      const url = new URL(req.url());
      if (!url.pathname.startsWith('/api/')) return;
      pending.push(
        (async () => {
          const res = await req.response();
          calls.push({
            method: req.method(),
            path: url.pathname,
            requestBody: req.postData() ?? '',
            status: res?.status() ?? 0,
            responseBody: res ? await res.text().catch(() => '') : '',
          });
        })()
      );
    });
    await provide(calls);
    await Promise.all(pending);
  },
  page: async ({page, freshInstall, utterances, request}, provide, testInfo) => {
    // Every test starts each canned Gemini sequence from its first answer.
    await request.post('/__fixtures/reset');
    // Network timeline, printed only when a test fails: which requests were slow or never finished, and any
    // page errors. Needed to debug browsers we can't run locally (WebKit runs in CI only).
    const startedAt = Date.now();
    const timeline = new Map<Request, {start: number; end?: number; outcome?: string}>();
    const pageErrors: string[] = [];
    page.on('request', (req) => timeline.set(req, {start: Date.now()}));
    page.on('requestfinished', async (req) => {
      const entry = timeline.get(req);
      if (entry) Object.assign(entry, {end: Date.now(), outcome: String((await req.response())?.status() ?? '?')});
    });
    page.on('requestfailed', (req) => {
      const entry = timeline.get(req);
      if (entry) Object.assign(entry, {end: Date.now(), outcome: `failed: ${req.failure()?.errorText ?? ''}`});
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') pageErrors.push(`console: ${msg.text()}`);
    });
    await page.addInitScript(installSpeechStubs, utterances);
    if (!freshInstall) {
      await page.addInitScript(() => {
        if (!localStorage.getItem('linguaforge_data_safety_v1')) {
          localStorage.setItem('linguaforge_data_safety_v1', 'true');
          // Tab intros are covered by first launch; other tests start past them.
          localStorage.setItem(
            'linguaforge_seen_tabs_v2',
            JSON.stringify(['today', 'talk', 'test_prep', 'brief', 'vocab'])
          );
          // So is the first-visit "Add to Home Screen" prompt (phones only).
          localStorage.setItem('linguaforge_pwa_prompt_dismissed_v1', 'true');
          // And the one-time iPhone Safari "Home Screen keeps your data" tip (19-storage-persistence checks it).
          localStorage.setItem(
            'linguaforge_storage_persist_v1',
            JSON.stringify({iosTipDismissedAt: '2026-01-01T00:00:00.000Z'})
          );
          // And the monthly backup reminder on Today (18-backup-restore checks it).
          localStorage.setItem(
            'linguaforge_backup_status_v1',
            JSON.stringify({reminderSnoozedUntil: '2099-01-01T00:00:00.000Z'})
          );
        }
      });
    }
    await provide(page);
    if (testInfo.status !== testInfo.expectedStatus) {
      const now = Date.now();
      const lines = [...timeline.entries()]
        .filter(([req, e]) => !/\.(js|css|svg|png|woff2?)$/.test(new URL(req.url()).pathname) || !e.end)
        .map(([req, e]) => {
          const {pathname} = new URL(req.url());
          const took = (e.end ?? now) - e.start;
          return `  +${e.start - startedAt}ms ${req.method()} ${pathname} ${e.end ? `${e.outcome} in ${took}ms` : `UNFINISHED after ${took}ms`}`;
        });
      console.log(`[e2e network] ${testInfo.project.name} › ${testInfo.title}\n${lines.join('\n')}`);
      if (pageErrors.length) console.log(`[e2e page errors]\n  ${pageErrors.slice(0, 20).join('\n  ')}`);
    }
  },
});

export {expect};

/** Waits for every recorded /api response body to be readable. */
export async function settle(page: Page) {
  await page.waitForLoadState('networkidle');
}

export async function gotoTab(page: Page, tab: 'Today' | 'Talk' | 'OPI prep' | 'DLPT' | 'Vocab') {
  await page
    .getByRole('button', {name: new RegExp(`^${tab}(\\s*\\d+)?$`)})
    .filter({visible: true})
    .first()
    .click();
}

export async function openSettings(page: Page) {
  await page
    .getByRole('button', {name: /^(open )?settings$/i})
    .filter({visible: true})
    .first()
    .click();
  await expect(page.locator('#settings-work-focus')).toBeVisible();
}

/**
 * Saves what the user sees on a main screen (the viewport, like a device mockup) for design review;
 * uploaded as a CI artifact. Full-page captures would paint sticky headers mid-page.
 */
export async function screen(page: Page, testInfo: TestInfo, name: string) {
  const dir = path.join('e2e', 'screens', testInfo.project.name);
  fs.mkdirSync(dir, {recursive: true});
  await page.waitForTimeout(250);
  await page.screenshot({path: path.join(dir, `${name}.png`), animations: 'disabled'});
}

/** Runs axe on the current screen and fails on serious or critical violations. */
export async function expectAccessible(page: Page, testInfo: TestInfo, name: string) {
  const results = await new AxeBuilder({page}).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const blocking = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  await testInfo.attach(`axe-${name}.json`, {
    body: JSON.stringify(results.violations, null, 2),
    contentType: 'application/json',
  });
  expect(
    blocking.map(
      (v) =>
        `${v.id} (${v.impact}): ${v.help} — ${v.nodes
          .map((n) => n.target.join(' '))
          .slice(0, 3)
          .join(' | ')}`
    ),
    `axe on ${name}`
  ).toEqual([]);
}

/** Screenshot + axe for a main screen. */
export async function checkScreen(page: Page, testInfo: TestInfo, name: string) {
  await screen(page, testInfo, name);
  await expectAccessible(page, testInfo, name);
}

export const isWebKit = (testInfo: TestInfo) => testInfo.project.name.startsWith('webkit');

/**
 * Playwright's WebKit has no fake capture device (Chromium plays e2e/fixtures/mic.wav through its launch flags), so
 * this gives getUserMedia a synthetic microphone instead: a Web Audio tone, pulsed like speech, fed into a
 * MediaStreamAudioDestinationNode. The app's real MediaRecorder, level meter and upload path still run on it.
 */
export async function useSyntheticMicrophone(page: Page) {
  await page.addInitScript(() => {
    if (!navigator.mediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', {value: {} as MediaDevices, configurable: true});
    }
    navigator.mediaDevices.getUserMedia = async (constraints?: MediaStreamConstraints) => {
      if (!constraints?.audio) throw new DOMException('Only audio is faked', 'NotSupportedError');
      const Ctx =
        window.AudioContext ?? (window as unknown as {webkitAudioContext: typeof AudioContext}).webkitAudioContext;
      const ctx = new Ctx();
      await ctx.resume().catch(() => {});
      const tone = ctx.createOscillator();
      tone.frequency.value = 220;
      const pulse = ctx.createOscillator();
      pulse.frequency.value = 4;
      const pulseDepth = ctx.createGain();
      pulseDepth.gain.value = 0.3;
      const level = ctx.createGain();
      level.gain.value = 0.5;
      pulse.connect(pulseDepth).connect(level.gain);
      const dest = ctx.createMediaStreamDestination();
      tone.connect(level).connect(dest);
      tone.start();
      pulse.start();
      const stream = dest.stream;
      for (const track of stream.getAudioTracks()) {
        const stop = track.stop.bind(track);
        track.stop = () => {
          stop();
          void ctx.close().catch(() => {});
        };
      }
      return stream;
    };
  });
}
export const isMobile = (testInfo: TestInfo) => testInfo.project.name.endsWith('mobile');

/** Switches the target language through the mission chip sheet. */
export async function setLanguage(page: Page, language: 'es' | 'pt') {
  await page.getByRole('button', {name: /change mission context/i}).click();
  await page
    .getByRole('group', {name: 'Target language'})
    .getByRole('button')
    .nth(language === 'es' ? 0 : 1)
    .click();
  await page.getByRole('button', {name: 'Apply Mission Context'}).click();
  await expect(page.getByRole('button', {name: /change mission context/i})).toHaveAccessibleName(
    new RegExp(`^${language.toUpperCase()} `)
  );
}
