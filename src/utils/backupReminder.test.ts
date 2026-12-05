import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatLastBackup,
  oldestOwnRecordAt,
  recordBackupDownloaded,
  sanitizeBackupStatus,
  shouldShowBackupReminder,
  snoozeBackupReminder,
} from './backupReminder.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-05T12:00:00.000Z');
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();
const none = {vocabItems: [], sessions: [], history: [], dlptResults: [], chatThreads: []};

test('only the learner’s own records count, and the oldest one is used', () => {
  assert.equal(oldestOwnRecordAt(none), null);
  assert.equal(oldestOwnRecordAt({...none, vocabItems: [{id: 'sample-v1', createdAt: ago(90)}]}), null);
  assert.equal(
    oldestOwnRecordAt({
      ...none,
      vocabItems: [
        {id: 'sample-v1', createdAt: ago(90)},
        {id: 'v-1', createdAt: ago(3)},
      ],
      sessions: [{id: 'opi-1', startedAt: ago(20)}],
      chatThreads: [{id: 'talk-1', updatedAt: 'not a date'}],
    }),
    NOW - 20 * DAY
  );
});

test('the reminder waits for a week of real data, then shows when there is no backup', () => {
  assert.equal(shouldShowBackupReminder({nowMs: NOW, status: {}, oldestOwnDataAt: null}), false, 'no data');
  assert.equal(shouldShowBackupReminder({nowMs: NOW, status: {}, oldestOwnDataAt: NOW - 2 * DAY}), false, 'too new');
  assert.equal(shouldShowBackupReminder({nowMs: NOW, status: {}, oldestOwnDataAt: NOW - 8 * DAY}), true);
});

test('a backup in the last 30 days keeps it away; an older one brings it back', () => {
  const oldestOwnDataAt = NOW - 200 * DAY;
  assert.equal(shouldShowBackupReminder({nowMs: NOW, status: {lastBackupAt: ago(29)}, oldestOwnDataAt}), false);
  assert.equal(shouldShowBackupReminder({nowMs: NOW, status: {lastBackupAt: ago(31)}, oldestOwnDataAt}), true);
  const fresh = recordBackupDownloaded({lastBackupAt: ago(90)}, NOW);
  assert.equal(shouldShowBackupReminder({nowMs: NOW, status: fresh, oldestOwnDataAt}), false);
});

test('closing it hides it for about a month', () => {
  const oldestOwnDataAt = NOW - 200 * DAY;
  const snoozed = snoozeBackupReminder({}, NOW);
  assert.equal(shouldShowBackupReminder({nowMs: NOW + 29 * DAY, status: snoozed, oldestOwnDataAt}), false);
  assert.equal(shouldShowBackupReminder({nowMs: NOW + 31 * DAY, status: snoozed, oldestOwnDataAt}), true);
});

test('the last backup date reads plainly', () => {
  assert.equal(formatLastBackup(undefined, NOW), null);
  assert.equal(formatLastBackup('garbage', NOW), null);
  assert.equal(formatLastBackup(new Date(NOW - 60_000).toISOString(), NOW), 'today');
  assert.equal(formatLastBackup(ago(1), NOW), 'yesterday');
  assert.equal(formatLastBackup(ago(5), NOW), '5 days ago');
  assert.equal(formatLastBackup('2026-11-03T12:00:00.000Z', NOW), '3 Nov 2026');
});

test('stored status is validated', () => {
  assert.equal(sanitizeBackupStatus('x'), undefined);
  assert.deepEqual(sanitizeBackupStatus({lastBackupAt: 'nope', reminderSnoozedUntil: 5}), {});
  const ok = {lastBackupAt: ago(1), reminderSnoozedUntil: ago(-30)};
  assert.deepEqual(sanitizeBackupStatus(ok), ok);
});
