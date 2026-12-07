import 'dotenv/config';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import express from 'express';
import {createApp, jsonErrorHandler} from './server/app.ts';
import {globalBriefService} from './server/briefService.ts';
import {loadConfig} from './server/config.ts';
import {describeError, log} from './server/logger.ts';
import {geminiBudget} from './server/quota.ts';
import fs from 'fs';
import {
  createFakeGenerator,
  createFakeLiveClient,
  createFakeSpeechSynthesizer,
  createFakeSpeechTranscriber,
  FIXTURES_DIR,
} from './server/fakeGemini.ts';
import {
  createGeminiGenerator,
  createGeminiSpeechSynthesizer,
  createGeminiSpeechTranscriber,
  getLiveAiClient,
} from './server/gemini.ts';
import {attachLiveBridge} from './server/live.ts';
import {createRoleplayTokenSealerFromEnv} from './server/roleplayToken.ts';
import {analyzeLiveTalkTurn} from './server/talkPrompt.ts';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const BRIEF_STARTUP_DELAY_MS = 15_000;
const BRIEF_REFRESH_INTERVAL_MS = 3 * 60 * 60 * 1000;

async function startServer() {
  const config = loadConfig(process.env, process.argv.slice(2));
  geminiBudget.configure(config.geminiDailyCallCap);
  const fakeGenerator = config.geminiFake ? createFakeGenerator() : null;
  const generate = fakeGenerator ?? createGeminiGenerator();
  const synthesizeSpeech = config.geminiFake ? createFakeSpeechSynthesizer() : createGeminiSpeechSynthesizer();
  const transcribeSpeech = config.geminiFake ? createFakeSpeechTranscriber() : createGeminiSpeechTranscriber();
  const roleplayTokens = createRoleplayTokenSealerFromEnv();
  const app = createApp({config, generate, synthesizeSpeech, transcribeSpeech, roleplayTokens});
  const httpServer = http.createServer(app);
  if (config.geminiFake) {
    // Test-only: canned Gemini answers, fixed Brief items and their audio (see server/fakeGemini.ts).
    log.warn('gemini_fake_mode', {hint: 'GEMINI_FAKE=1: answering every Gemini call from server/fixtures/.'});
    globalBriefService.useFixtureItems(
      JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'brief-items.json'), 'utf8')),
      path.join(FIXTURES_DIR, 'media')
    );
    // Test-only reviewed audio library: two approved clips plus three that must be refused (pending, excluded source,
    // music not removed). Production loads server/audio-library/.
    globalBriefService.useAudioLibrary(path.join(FIXTURES_DIR, 'audio-library'));
    app.use('/__fixtures', express.static(path.join(FIXTURES_DIR, 'media')));
    app.post('/__fixtures/reset', (_req, res) => {
      fakeGenerator?.reset();
      res.json({ok: true});
    });
    app.get('/__fixtures/calls', (_req, res) => {
      res.json(fakeGenerator?.callCounts() ?? {});
    });
    attachLiveBridge(httpServer, config, {
      getClient: createFakeLiveClient(),
      generate,
      roleplayTokens,
      analyzeTalkTurn: (ctx, userText, tutorText) => analyzeLiveTalkTurn({ctx, userText, tutorText, generate}),
    });
  } else {
    attachLiveBridge(httpServer, config, {
      getClient: getLiveAiClient,
      generate,
      roleplayTokens,
    });
  }

  let viteServer: {close: () => Promise<void>} | null = null;
  if (!config.serveDist) {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        // Vite's browser client always opens its HMR socket (and CSS modules import from it), so the
        // socket is always attached to this server on the same origin. When HMR is off, file watching
        // is disabled instead, so no updates/reloads are pushed (avoids flicker during agent edits).
        hmr: {server: httpServer},
        watch: config.hmrEnabled ? {} : null,
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(SERVER_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }
  app.use(jsonErrorHandler);

  let briefStartupTimer: ReturnType<typeof setTimeout> | null = null;
  let briefRefreshTimer: ReturnType<typeof setInterval> | null = null;

  httpServer.on('error', (err) => {
    log.error('server_listen_failed', {port: config.port, ...describeError(err)});
    process.exit(1);
  });

  httpServer.listen(config.port, '0.0.0.0', () => {
    log.info('server_listening', {port: config.port, geminiDailyCallCap: config.geminiDailyCallCap});

    // Defer initial background RSS + Gemini ingest briefly so startup health checks and first page load
    // stay fast and uncontended, then refresh periodically every 3 hours (only processes new URL hashes once).
    const runBriefIngest = () => {
      if (config.geminiFake) return;
      void globalBriefService.refreshFeeds(process.env.GEMINI_API_KEY?.trim() ? generate : undefined).catch((err) => {
        // Seed items remain available if remote RSS feeds are unreachable.
        log.warn('brief_refresh_failed', describeError(err));
      });
    };
    briefStartupTimer = setTimeout(runBriefIngest, BRIEF_STARTUP_DELAY_MS);
    briefStartupTimer.unref();
    briefRefreshTimer = setInterval(runBriefIngest, BRIEF_REFRESH_INTERVAL_MS);
    briefRefreshTimer.unref();
  });

  // Cloud Run sends SIGTERM before stopping an instance: stop accepting connections and drain.
  const shutdown = (signal: string) => {
    log.info('server_shutting_down', {signal});
    if (briefStartupTimer) clearTimeout(briefStartupTimer);
    if (briefRefreshTimer) clearInterval(briefRefreshTimer);
    void viteServer?.close().catch(() => {});
    httpServer.close(() => process.exit(0));
    httpServer.closeIdleConnections();
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  log.error('server_start_failed', describeError(err));
  process.exit(1);
});
