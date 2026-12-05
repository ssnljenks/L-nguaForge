import assert from 'node:assert/strict';
import test from 'node:test';
import type {VocabItem} from '../types';
import {createInitialVocabFsrs} from './vocabFsrsCore.ts';
import {deleteVocabWithUndo, restoreDeletedVocab} from './vocabUndo.ts';

const word = (id: string, term: string, reviewCount = 0): VocabItem => ({
  id,
  term,
  englishConcept: `${term} (en)`,
  contextSentence: `Frase con ${term}.`,
  registerTag: 'Natural Idiomatic',
  category: 'Regional Idioms',
  language: 'es',
  dialect: 'rioplatense',
  createdAt: '2026-11-01T10:00:00.000Z',
  mastery: 'practicing',
  reviewCount,
  fsrs: {...createInitialVocabFsrs(Date.parse('2026-11-01T10:00:00.000Z')), reps: reviewCount},
});

test('delete then undo gives back the exact word, review history included, in the same place', () => {
  const list = [word('a', 'laburo'), word('b', 'che', 7), word('c', 'bondi')];
  const {items, removed} = deleteVocabWithUndo(list, 'b');
  assert.deepEqual(
    items.map((v) => v.id),
    ['a', 'c']
  );
  assert.ok(removed);
  assert.deepEqual(restoreDeletedVocab(items, removed), list);
});

test('undo still works after other words were added or removed meanwhile', () => {
  const list = [word('a', 'laburo'), word('b', 'che', 3), word('c', 'bondi')];
  const {items, removed} = deleteVocabWithUndo(list, 'c');
  assert.ok(removed);
  const shorter = items.filter((v) => v.id !== 'a');
  assert.deepEqual(
    restoreDeletedVocab(shorter, removed).map((v) => v.id),
    ['b', 'c']
  );
  const longer = [word('n', 'mina'), ...items];
  assert.deepEqual(
    restoreDeletedVocab(longer, removed).map((v) => v.id),
    ['n', 'a', 'c', 'b']
  );
});

test('undo never duplicates a word that came back another way', () => {
  const list = [word('a', 'laburo'), word('b', 'che', 3)];
  const {items, removed} = deleteVocabWithUndo(list, 'b');
  assert.ok(removed);
  const savedAgain = [word('b2', 'Che'), ...items];
  assert.equal(restoreDeletedVocab(savedAgain, removed), savedAgain);
  const restoredFromBackup = [...items, list[1]];
  assert.equal(restoreDeletedVocab(restoredFromBackup, removed), restoredFromBackup);
});

test('deleting an unknown id changes nothing and offers no undo', () => {
  const list = [word('a', 'laburo')];
  const result = deleteVocabWithUndo(list, 'zzz');
  assert.equal(result.items, list);
  assert.equal(result.removed, null);
});
