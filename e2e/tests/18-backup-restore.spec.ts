import fs from 'node:fs';
import type {Page} from '@playwright/test';
import {expect, gotoTab, openSettings, test} from '../support';

/**
 * Backup and restore through the real Settings screen (REVIEW-2026-12-05): a backup holds everything the learner
 * made, Replace asks before it erases anything, and Merge adds what is missing without duplicates.
 */

const now = Date.now();
const iso = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();

const DATA: Record<string, unknown> = {
  linguaforge_vocab_v2: [
    {
      id: 'v-1',
      term: 'no obstante',
      englishConcept: 'nevertheless',
      contextSentence: 'El informe fue favorable; no obstante, persisten retos.',
      registerTag: 'Formal / Diplomatic',
      category: 'High-Register Connectors',
      language: 'es',
      dialect: 'neutral_latam',
      createdAt: iso(10),
      mastery: 'new',
      reviewCount: 0,
    },
    {
      id: 'v-2',
      term: 'ir al grano',
      englishConcept: 'to get straight to the point',
      contextSentence: 'Para ir al grano, necesitamos confirmar la agenda.',
      registerTag: 'Natural Idiomatic',
      category: 'Regional Idioms',
      language: 'es',
      dialect: 'neutral_latam',
      createdAt: iso(9),
      mastery: 'new',
      reviewCount: 0,
    },
  ],
  linguaforge_chat_threads_v2: [
    {
      id: 'talk-1',
      title: 'Café with Mateo',
      language: 'es',
      dialect: 'rioplatense',
      registerMode: 'professional',
      updatedAt: iso(3),
      messages: [{id: 'm1', role: 'assistant', text: '¿Cómo estuvo el laburo hoy?', timestamp: iso(3)}],
      savedTerms: [],
    },
  ],
  linguaforge_history_v1: [
    {
      id: 'hist-1',
      module: 'vocab_recall',
      language: 'es',
      dialect: 'neutral_latam',
      domain: 'general_policy',
      completedAt: iso(2),
      summary: 'Recall session',
      scoreLabel: '8/10',
    },
  ],
  linguaforge_error_events_v1: [
    {
      id: 'ev-1',
      key: 'ser_estar',
      source: 'opi',
      sessionId: 'sess-1',
      wrong: 'es cansado',
      fix: 'está cansado',
      language: 'es',
      at: iso(2),
    },
  ],
};

const stored = (page: Page, key: string) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), key);

async function downloadBackup(page: Page, path: string) {
  await openSettings(page);
  const download = page.waitForEvent('download');
  await page.getByTestId('backup-export-btn').click();
  await (await download).saveAs(path);
  await page.getByRole('button', {name: 'Close settings'}).click();
}

async function chooseBackupFile(page: Page, path: string) {
  await openSettings(page);
  await page.getByTestId('backup-file-input').setInputFiles(path);
  await expect(page.getByTestId('backup-restore-preview')).toBeVisible();
}

test.beforeEach(async ({page}) => {
  await page.addInitScript((data) => {
    if (localStorage.getItem('__e2e_seeded')) return;
    localStorage.setItem('__e2e_seeded', '1');
    for (const [key, value] of Object.entries(data)) localStorage.setItem(key, JSON.stringify(value));
  }, DATA);
});

test('Replace asks before erasing, then restores every section of the backup', async ({page}, testInfo) => {
  const file = testInfo.outputPath('backup.json');
  await page.goto('/');
  await downloadBackup(page, file);
  const backup = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(backup.format).toBe('linguaforge-ilr-backup');
  expect(backup.data.vocabItems).toHaveLength(2);
  expect(backup.data.chatThreads).toHaveLength(1);
  expect(backup.data.history).toHaveLength(1);
  expect(backup.data.errorEvents).toHaveLength(1);

  // Lose a word after the backup was made.
  await gotoTab(page, 'Vocab');
  await page.getByTestId('vocab-tab-all').click();
  await page.getByRole('button', {name: 'Delete ir al grano'}).click();
  await expect.poll(async () => (await stored(page, 'linguaforge_vocab_v2')).length).toBe(1);

  await chooseBackupFile(page, file);
  await expect(page.getByTestId('backup-restore-preview')).toContainText('2 words');

  // One tap on Replace only asks; nothing is erased yet.
  await page.getByTestId('confirm-restore-replace-btn').click();
  const confirm = page.getByTestId('restore-replace-confirm-box');
  await expect(confirm).toContainText("can't be undone");
  await expect(confirm).toContainText('(1 word, 0 sessions, 1 chat, 1 drill)');
  expect((await stored(page, 'linguaforge_vocab_v2')).length).toBe(1);

  // Back keeps everything as it was.
  await confirm.getByRole('button', {name: 'Back'}).click();
  await expect(page.getByTestId('confirm-restore-replace-btn')).toBeVisible();
  expect((await stored(page, 'linguaforge_vocab_v2')).length).toBe(1);

  await page.getByTestId('confirm-restore-replace-btn').click();
  await page.getByTestId('confirm-restore-replace-final-btn').click();
  await expect(page.getByTestId('memory-wiped-banner')).toContainText('Backup restored');

  await expect.poll(async () => (await stored(page, 'linguaforge_vocab_v2')).length).toBe(2);
  expect(await stored(page, 'linguaforge_chat_threads_v2')).toHaveLength(1);
  expect(await stored(page, 'linguaforge_history_v1')).toHaveLength(1);
  expect(await stored(page, 'linguaforge_error_events_v1')).toHaveLength(1);

  await page.reload();
  await gotoTab(page, 'Vocab');
  await page.getByTestId('vocab-tab-all').click();
  await expect(page.getByRole('main')).toContainText('ir al grano');
  await expect(page.getByRole('main')).toContainText('no obstante');
});

test('Merge adds what is missing and never duplicates', async ({page}, testInfo) => {
  const file = testInfo.outputPath('backup.json');
  await page.goto('/');
  await downloadBackup(page, file);

  await gotoTab(page, 'Vocab');
  await page.getByTestId('vocab-tab-all').click();
  await page.getByRole('button', {name: 'Delete ir al grano'}).click();
  await expect.poll(async () => (await stored(page, 'linguaforge_vocab_v2')).length).toBe(1);

  for (let i = 0; i < 2; i += 1) {
    await chooseBackupFile(page, file);
    await page.getByTestId('confirm-restore-merge-btn').click();
    await expect(page.getByTestId('memory-wiped-banner')).toContainText('Backup merged');
  }

  const vocab = (await stored(page, 'linguaforge_vocab_v2')) as {term: string}[];
  expect(vocab.map((v) => v.term).sort()).toEqual(['ir al grano', 'no obstante']);
  expect(await stored(page, 'linguaforge_chat_threads_v2')).toHaveLength(1);
  expect(await stored(page, 'linguaforge_history_v1')).toHaveLength(1);
  expect(await stored(page, 'linguaforge_error_events_v1')).toHaveLength(1);
});
