import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {BriefService} from './briefService.ts';
import {DlptService} from './dlptService.ts';
import {buildFakeWavBuffer, createFakeGenerator} from './fakeGemini.ts';
import {loadUnitBank, resolveUnitBankAudioPath} from './unitBank.ts';

function makeTempUnitBank(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linguaforge-unit-bank-'));
  fs.mkdirSync(path.join(dir, 'audio'), {recursive: true});
  return dir;
}

test('resolveUnitBankAudioPath blocks traversal, absolute paths, unsupported extensions, and escaping symlinks', () => {
  const dir = makeTempUnitBank();
  try {
    const validFile = path.join(dir, 'audio', 'dialogue.wav');
    fs.writeFileSync(validFile, buildFakeWavBuffer(0.2));

    const outsideSecret = path.join(dir, 'secret.wav');
    fs.writeFileSync(outsideSecret, buildFakeWavBuffer(0.2));

    const badExt = path.join(dir, 'audio', 'script.sh');
    fs.writeFileSync(badExt, '#!/bin/sh\necho hi\n'.repeat(10));

    const escapingLink = path.join(dir, 'audio', 'link.wav');
    fs.symlinkSync(outsideSecret, escapingLink);

    const ok = resolveUnitBankAudioPath(dir, 'dialogue.wav');
    assert.ok(ok);
    assert.equal(ok.mimeType, 'audio/wav');

    assert.equal(resolveUnitBankAudioPath(dir, '../secret.wav'), null);
    assert.equal(resolveUnitBankAudioPath(dir, outsideSecret), null);
    assert.equal(resolveUnitBankAudioPath(dir, 'script.sh'), null);
    assert.equal(resolveUnitBankAudioPath(dir, 'link.wav'), null);
    assert.equal(resolveUnitBankAudioPath(dir, 'missing.mp3'), null);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});

test('loadUnitBank validates entries, skips unsafe ones, and BriefService + DlptService serve unit bank audio', async () => {
  const dir = makeTempUnitBank();
  try {
    fs.writeFileSync(path.join(dir, 'audio', 'prof-student.wav'), buildFakeWavBuffer(0.3));
    const manifest = {
      version: 1,
      entries: [
        {
          id: 'es-unit-dialogue-2p',
          title: 'Debate sobre redes sociales en la universidad',
          language: 'es',
          dialectId: 'mexican',
          ilrLevel: '2+',
          topic: 'society',
          genre: 'dialogue',
          mediaType: 'audio',
          sourceName: 'Unit Audio Bank — COERLL',
          licenseName: 'CC BY 3.0',
          orientationLine: 'This passage is from a conversation between a professor and a student about social media.',
          audioFile: 'prof-student.wav',
          startSec: 0,
          endSec: 0.3,
          transcript:
            'Profesora, yo creo que las redes sociales ayudan a los estudiantes a informarse, aunque a veces también difunden rumores que nadie verifica antes de compartirlos con sus amigos.',
        },
        {
          id: 'es-unit-unprepared',
          title: 'Clip without a verified transcript',
          language: 'es',
          dialectId: 'mexican',
          ilrLevel: '2+',
          topic: 'society',
          mediaType: 'audio',
          sourceName: 'Unit Audio Bank',
          orientationLine: 'This passage is from a recording that has not been prepared yet.',
          audioFile: 'prof-student.wav',
        },
        {
          id: 'bad-traversal',
          title: 'Should be skipped',
          language: 'es',
          dialectId: 'mexican',
          ilrLevel: '2',
          topic: 'society',
          mediaType: 'audio',
          sourceName: 'Bad',
          orientationLine: 'Bad path.',
          audioFile: '../manifest.json',
        },
      ],
    };
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));

    const loaded = loadUnitBank(dir);
    assert.equal(loaded.entries.length, 2);
    assert.equal(loaded.entries[0].id, 'es-unit-dialogue-2p');
    assert.equal(loaded.skipped.length, 1);
    assert.equal(loaded.skipped[0].id, 'bad-traversal');

    const briefs = new BriefService({unitBankDir: dir});
    const realOnly = briefs.getDlptPool({
      language: 'es',
      skill: 'listening',
      level: '2+',
      audioPreference: 'real_only',
    });
    // A recording without a verified transcript is never served: it would have to be transcribed while a learner waits.
    assert.equal(realOnly.items.length, 1);
    assert.equal(realOnly.items[0].id, 'es-unit-dialogue-2p');
    assert.equal(briefs.isRealAudioCandidate(briefs.getItemById('es-unit-unprepared')), false);
    assert.equal(realOnly.realAudioCount, 1);

    const poolItem = briefs.toDlptPoolItem(realOnly.items[0]);
    assert.equal(poolItem.hasRealAudio, true);
    assert.equal(poolItem.audioOrigin, 'unit_bank_audio');
    assert.equal(poolItem.sourceKind, 'unit_bank');
    // Server path must never leak onto public metadata
    assert.equal('unitBankAudioPath' in poolItem, false);

    const dlpt = new DlptService(briefs);
    const generate = createFakeGenerator();
    const payload = await dlpt.buildPassage(realOnly.items[0], 'listening', '2+', generate);

    assert.equal(payload.passage.passageSource, 'transcript');
    assert.equal(payload.passage.sourceKind, 'unit_bank');
    assert.equal(payload.passage.audioClip?.url, '/api/dlpt/audio/es-unit-dialogue-2p');
    assert.equal(payload.passage.audioClip?.origin, 'unit_bank_audio');
    assert.ok(payload.questions.length > 0);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
