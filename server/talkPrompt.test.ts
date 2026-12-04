import test from 'node:test';
import assert from 'node:assert/strict';
import {DIALECTS_BY_LANGUAGE} from '../src/utils/ilrLogic.ts';
import {buildTalkSystemPrompt, resolveTalkSessionContext} from './talkPrompt.ts';

test('resolveTalkSessionContext resolves every Settings dialect to its matching 1-to-1 partner', () => {
  for (const lang of ['es', 'pt'] as const) {
    for (const dialect of DIALECTS_BY_LANGUAGE[lang]) {
      const ctx = resolveTalkSessionContext({language: lang, dialect: dialect.id, slangLevel: 2});
      assert.equal(ctx.language, lang);
      assert.equal(ctx.dialectId, dialect.id);
      assert.equal(ctx.tutor.dialectId, dialect.id);
    }
  }
});

test('resolveTalkSessionContext respects explicit tutorId even when Settings dialect differs', () => {
  const ctx = resolveTalkSessionContext({
    language: 'es',
    dialect: 'mexican',
    tutorId: 'es-ba-mateo',
    slangLevel: 3,
  });
  assert.equal(ctx.tutor.id, 'es-ba-mateo');
  assert.equal(ctx.dialectId, 'rioplatense');
  assert.equal(ctx.effectiveSlangLevel, 3);
});

test('resolveTalkSessionContext caps Work talk effectiveSlangLevel at 2 and tracks registerChanged', () => {
  const workCtx = resolveTalkSessionContext({
    language: 'es',
    dialect: 'mexican',
    tutorId: 'es-cdmx-sofia',
    workTalk: true,
    slangLevel: 4,
  });
  assert.equal(workCtx.slangLevel, 4);
  assert.equal(workCtx.effectiveSlangLevel, 2);

  const shiftCtx = resolveTalkSessionContext({
    language: 'es',
    dialect: 'rioplatense',
    tutorId: 'es-ba-mateo',
    slangLevel: 4,
    previousSlangLevel: 0,
  });
  assert.equal(shiftCtx.registerChanged, true);
  assert.equal(shiftCtx.previousSlangLevel, 0);
});

test('buildTalkSystemPrompt enforces zero-slang ban at Level 0 and full street anchors at Level 4', () => {
  const ctx0 = resolveTalkSessionContext({
    language: 'es',
    dialect: 'rioplatense',
    tutorId: 'es-ba-mateo',
    slangLevel: 0,
  });
  const prompt0 = buildTalkSystemPrompt(ctx0, {channel: 'text'});
  assert.match(prompt0, /REGISTER LEVEL 0\/4 — TEXTBOOK/);
  assert.match(prompt0, /FORBIDDEN SLANG AT LEVEL 0:/);
  assert.doesNotMatch(prompt0, /Allowed expressions for Level/);

  const ctx4 = resolveTalkSessionContext({
    language: 'es',
    dialect: 'rioplatense',
    tutorId: 'es-ba-mateo',
    slangLevel: 4,
  });
  const prompt4 = buildTalkSystemPrompt(ctx4, {channel: 'text'});
  assert.match(prompt4, /REGISTER LEVEL 4\/4 — FULL STREET/);
  assert.match(prompt4, /Allowed expressions for Level 4\/4/);
  assert.match(prompt4, /REGISTER CALIBRATION FOR MATEO/);
  assert.match(prompt4, /Level 0 \(Textbook\):/);
  assert.match(prompt4, /Level 4 \(Full street\):/);
});

test('buildTalkSystemPrompt includes Neutral LatAm guardrails for Elena and shift directive when registerChanged', () => {
  const elenaCtx = resolveTalkSessionContext({
    language: 'es',
    dialect: 'neutral_latam',
    tutorId: 'es-latam-elena',
    slangLevel: 3,
    registerChanged: true,
    previousSlangLevel: 0,
  });
  const prompt = buildTalkSystemPrompt(elenaCtx, {channel: 'text'});
  assert.match(prompt, /NEUTRAL LATIN AMERICAN BOUNDARY:/);
  assert.match(prompt, /MID-CONVERSATION REGISTER SHIFT/);

  const live0 = buildTalkSystemPrompt(
    resolveTalkSessionContext({language: 'pt', dialect: 'br_southern', tutorId: 'pt-poa-beatriz', slangLevel: 0}),
    {channel: 'live'}
  );
  assert.match(live0, /Enunciate clearly at a measured, textbook pace with zero slang/);

  const live4 = buildTalkSystemPrompt(
    resolveTalkSessionContext({language: 'pt', dialect: 'br_southern', tutorId: 'pt-poa-beatriz', slangLevel: 4}),
    {channel: 'live'}
  );
  assert.match(live4, /lively neighborhood delivery/);
});
