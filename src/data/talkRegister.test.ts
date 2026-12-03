import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {clampRegisterLevel, REGISTER_GUIDES, REGISTER_LEVELS} from './talkRegister.ts';
import {TUTORS} from './tutors.ts';

const reviewFile = fs.readFileSync(new URL('../../NATIVE-REVIEW.md', import.meta.url), 'utf8');
// Prettier pads table cells: compare with runs of spaces collapsed.
const partB = reviewFile.slice(reviewFile.indexOf('## Part B')).replace(/ {2,}/g, ' ');

test('five positions, in order, each with rules and both sentence lengths', () => {
  assert.deepEqual(
    REGISTER_LEVELS.map((l) => l.level),
    [0, 1, 2, 3, 4]
  );
  for (const l of REGISTER_LEVELS) assert.ok(l.rules.length >= 2 && l.sentences.text && l.sentences.live, l.label);
  assert.equal(clampRegisterLevel(-1), 0);
  assert.equal(clampRegisterLevel(7), 4);
  assert.equal(clampRegisterLevel(Number.NaN), 2);
});

test('every needsReview term (persona lists and register guides) is listed in NATIVE-REVIEW.md Part B', () => {
  assert.ok(partB.length > 0, 'NATIVE-REVIEW.md needs a "## Part B" section');
  const missing: string[] = [];
  for (const t of TUTORS)
    for (const ex of t.slangExamples) if (ex.needsReview && !partB.includes(`| ${ex.term} |`)) missing.push(ex.term);
  for (const g of Object.values(REGISTER_GUIDES)) {
    for (const w of [...g.localWords, ...g.clippedForms])
      if (w.needsReview && !partB.includes(` ${w.term.replace(/\|/g, '/')} |`))
        missing.push(`${g.dialectId}: ${w.term}`);
    for (const s of g.standardSwaps)
      if (s.needsReview && !partB.includes(`${s.local} → ${s.standard}`)) missing.push(`${g.dialectId}: ${s.local}`);
  }
  assert.deepEqual(missing, [], 'regenerate Part B: npx tsx scripts/talk-native-review.ts');
});

test('never-say lists exist for every guide and none of their words is offered as a local word', () => {
  for (const g of Object.values(REGISTER_GUIDES)) {
    assert.ok(g.neverSay.length >= 3, g.dialectId);
    const offered = [...g.localWords, ...g.clippedForms].map((w) => w.term.toLowerCase());
    for (const bad of g.neverSay.flatMap((b) => b.split(/[/(]/)[0].trim().toLowerCase().split(' / ')))
      assert.ok(!offered.includes(bad), `${g.dialectId}: ${bad} is both offered and banned`);
  }
});
