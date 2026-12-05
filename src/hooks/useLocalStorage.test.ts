import test from 'node:test';
import assert from 'node:assert/strict';
import {sanitizeVocabItems} from '../utils/storageSchemas.ts';
import {parseSyncedValue} from './useLocalStorage.ts';

test('a value written by another tab is read through the same sanitizer', () => {
  const raw = JSON.stringify([
    {id: 'v1', term: 'chamba', language: 'es', createdAt: '2026-01-01T00:00:00.000Z'},
    {id: '', term: 'dropped: no id'},
  ]);
  const value = parseSyncedValue(raw, sanitizeVocabItems);
  assert.ok(Array.isArray(value));
  assert.equal(value.length, 1);
  assert.equal(value[0].term, 'chamba');
});

test('a damaged write from another tab never replaces good data in this one', () => {
  const notJson = parseSyncedValue('{"half', sanitizeVocabItems);
  const wrongShape = parseSyncedValue('{"not":"a list"}', sanitizeVocabItems);
  assert.equal(typeof notJson, 'symbol');
  assert.equal(typeof wrongShape, 'symbol');
});
