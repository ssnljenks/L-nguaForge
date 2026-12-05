import assert from 'node:assert/strict';
import test from 'node:test';
import {
  combineChunkRenditions,
  countCompletedChunks,
  DEFAULT_INTERP_DEVICE_PREFS,
  sanitizeInterpDevicePrefs,
  SHORTHAND_SYMBOLS,
  splitBriefingIntoChunks,
  splitIntoSentences,
} from './interpChunking.ts';

test('splitIntoSentences preserves abbreviations and splits standard punctuation cleanly', () => {
  const text =
    'El Dr. Morales informó sobre el acuerdo con EE. UU. ayer. La fecha límite será el viernes a las 5 p.m. sin prórroga. ¿Se aprobará el presupuesto?';
  const sentences = splitIntoSentences(text);
  assert.equal(sentences.length, 3);
  assert.match(sentences[0], /^El Dr\. Morales.*EE\. UU\. ayer\.$/);
  assert.match(sentences[1], /^La fecha límite.*5 p\.m\. sin prórroga\.$/);
  assert.equal(sentences[2], '¿Se aprobará el presupuesto?');
});

test('splitBriefingIntoChunks divides a multi-sentence briefing into natural 1–2 sentence warm-up chunks', () => {
  const briefing =
    'El ministerio anunció hoy nuevas reglas para los puertos del sur. Las tarifas subirán un ocho por ciento desde junio. Sin embargo, los envíos médicos quedarán exentos durante todo el año fiscal para evitar retrasos hospitalarios. Además, las autoridades revisarán el impacto económico en noviembre.';
  const chunks = splitBriefingIntoChunks(briefing);

  assert.ok(chunks.length >= 2 && chunks.length <= 4, `expected 2–4 chunks, got ${chunks.length}`);
  assert.equal(
    chunks.map((c) => c.text).join(' '),
    briefing,
    'rejoining chunks should preserve the exact original briefing text'
  );
  for (const chunk of chunks) {
    assert.ok(chunk.sentenceCount >= 1 && chunk.sentenceCount <= 2);
    assert.ok(chunk.wordCount > 0);
  }
});

test('splitBriefingIntoChunks does not collapse a 2-sentence briefing into 1 chunk', () => {
  const twoSentences = 'El acuerdo entra en vigor mañana. Todos los equipos deben confirmar su asistencia.';
  const chunks = splitBriefingIntoChunks(twoSentences);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].index, 0);
  assert.equal(chunks[1].index, 1);
});

test('combineChunkRenditions and countCompletedChunks stitch chunk translations in order', () => {
  const renditions: Record<number, string> = {
    0: '  The ministry announced new port rules. ',
    1: '',
    2: 'Medical shipments remain exempt.',
  };
  assert.equal(countCompletedChunks(renditions, 3), 2);
  assert.equal(
    combineChunkRenditions(renditions, 3),
    'The ministry announced new port rules. Medical shipments remain exempt.'
  );
});

test('sanitizeInterpDevicePrefs validates scratchpad mode and playback speed safely', () => {
  assert.equal(sanitizeInterpDevicePrefs(null), undefined);
  assert.deepEqual(sanitizeInterpDevicePrefs({scratchpadMode: 'paper', playbackRate: 0.85}), {
    scratchpadMode: 'paper',
    playbackRate: 0.85,
  });
  assert.deepEqual(sanitizeInterpDevicePrefs({scratchpadMode: 'invalid', playbackRate: 2.5}), {
    scratchpadMode: DEFAULT_INTERP_DEVICE_PREFS.scratchpadMode,
    playbackRate: 1,
  });
});

test('SHORTHAND_SYMBOLS exposes concise plain-English labels for every shorthand glyph', () => {
  assert.ok(SHORTHAND_SYMBOLS.length >= 6);
  for (const item of SHORTHAND_SYMBOLS) {
    assert.ok(item.symbol.length > 0);
    assert.ok(item.shortLabel.length > 0);
  }
  assert.equal(SHORTHAND_SYMBOLS.find((s) => s.symbol === '→')?.shortLabel, 'Cause');
  assert.equal(SHORTHAND_SYMBOLS.find((s) => s.symbol === '≠')?.shortLabel, 'But');
  assert.equal(SHORTHAND_SYMBOLS.find((s) => s.symbol === '⚖')?.shortLabel, 'Compare');
});
