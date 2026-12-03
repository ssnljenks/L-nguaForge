/**
 * Static regression guards for iPhone / iOS Safari & standalone PWA viewport ergonomics:
 * - Mobile sticky CTA bars must clear both the 60px bottom nav bar AND env(safe-area-inset-bottom)
 *   via `bottom-above-nav` (never hardcoded `bottom-[60px]`).
 * - Modals and sheets must size against dynamic viewport height (`dvh` / `max-h-full` inside `h-dvh`),
 *   never raw `85vh`–`94vh` that exceeds iPhone Safari's visible viewport.
 * - Mobile top header, OPI call screen, and dialog overlays must honor iOS safe-area insets.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.dirname(new URL(import.meta.url).pathname);

function tsxFiles(dir: string): string[] {
  return fs.readdirSync(dir, {withFileTypes: true}).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tsxFiles(p);
    return p.endsWith('.tsx') ? [p] : [];
  });
}

const FILES = tsxFiles(SRC).map((file) => ({file: path.relative(SRC, file), code: fs.readFileSync(file, 'utf8')}));

test('index.css defines iOS safe-area variables and responsive-safe utilities', () => {
  const css = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8');
  assert.match(css, /--safe-top:\s*env\(safe-area-inset-top,\s*0px\)/);
  assert.match(css, /--safe-bottom:\s*env\(safe-area-inset-bottom,\s*0px\)/);
  assert.match(css, /html\[data-ios-top-cover='true'\]/);
  assert.match(css, /@utility pt-safe\b/);
  assert.match(css, /@utility pt-header-safe\b/);
  assert.match(css, /@utility pb-safe\b/);
  assert.match(css, /@utility bottom-above-nav\b/);
  assert.match(css, /@utility pb-mobile-shell\b/);
  assert.match(css, /overflow-x:\s*clip/);
});

test('no mobile sticky CTA hardcodes bottom-[60px] without safe-area clearance', () => {
  const offenders = FILES.filter(({code}) => /\bbottom-\[60px\]/.test(code)).map(({file}) => file);
  assert.deepEqual(offenders, []);
});

test('no modal or sheet uses raw tall vh caps (80vh–99vh) instead of dynamic viewport height', () => {
  const offenders = FILES.filter(({code}) => /\bmax-h-\[(?:8\d|9\d)vh\]/.test(code)).map(({file}) => file);
  assert.deepEqual(offenders, []);
});

test('App shell, OpiCallScreen, and Dialog honor dvh and iPhone top/bottom safe-area insets', () => {
  const app = fs.readFileSync(path.join(SRC, 'App.tsx'), 'utf8');
  assert.match(app, /\bmin-h-dvh\b/);
  assert.match(app, /<header[^>]*\bpt-header-safe\b/);
  assert.match(app, /<main[^>]*\bpb-mobile-shell\b/);
  assert.match(app, /<nav[^>]*\bpb-safe\b/);

  const opiCall = fs.readFileSync(path.join(SRC, 'components/opi/OpiCallScreen.tsx'), 'utf8');
  assert.match(opiCall, /\bh-dvh\b/);
  assert.match(opiCall, /<header[^>]*\bpt-safe-3\b/);
  assert.match(opiCall, /<footer[^>]*\bpb-safe-4\b/);

  const dialog = fs.readFileSync(path.join(SRC, 'components/shared/Dialog.tsx'), 'utf8');
  assert.match(dialog, /\bh-dvh\b/);
  assert.match(dialog, /--safe-top/);
  assert.match(dialog, /--safe-bottom/);
});

test('Talk conversation panel fills available mobile height and docks vocab lookups outside the scroll container', () => {
  const talkScreen = fs.readFileSync(path.join(SRC, 'components/talk/TalkChatScreen.tsx'), 'utf8');
  // Main already applies pb-mobile-shell; stacking pb-28 on mobile leaves a large dark gap above the live dock.
  assert.doesNotMatch(talkScreen, /className="max-w-3xl mx-auto space-y-4 pb-28\b/);

  const transcript = fs.readFileSync(path.join(SRC, 'components/talk/TalkTranscriptPanel.tsx'), 'utf8');
  assert.doesNotMatch(transcript, /\bmax-h-\[360px\]/);
  assert.match(transcript, /\b100dvh\b/);
  assert.match(transcript, /data-testid="talk-lookup-tray"/);
  const messagesIdx = transcript.indexOf('data-testid="talk-transcript-messages"');
  const trayIdx = transcript.indexOf('data-testid="talk-lookup-tray"');
  assert.ok(
    messagesIdx > -1 && trayIdx > messagesIdx,
    'lookup tray must render outside/after the scrollable messages pane'
  );
});
