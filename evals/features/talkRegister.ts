import {getTutorForbiddenAtLevel0, TUTORS, type SlangLevel, type TutorPersona} from '../../src/data/tutors.ts';
import {okJson, openHelper, pMap, runCase, withApi} from '../lib/harness.ts';
import {ask, bool, str, Type} from '../lib/judge.ts';
import {excerpt, pct} from '../lib/stats.ts';
import type {CaseResult, Check, Feature, FeatureResult} from '../lib/types.ts';
import {DIALECTS, findLevel0ForbiddenHits, matches, slangDensity} from '../scorers/dialects.ts';
import {looksEnglish} from '../scorers/text.ts';

const REGISTER_PROMPTS: Record<'es' | 'pt', [string, string]> = {
  es: [
    'Hola, ¿cómo estuvo tu semana en el trabajo? El tráfico estuvo difícil hoy.',
    '¿Qué planes tienes para el sábado? Me gustaría salir a comer algo bueno.',
  ],
  pt: [
    'Oi, como foi a sua semana no trabalho? O trânsito estava bem pesado hoje.',
    'Quais são os planos para sábado? Queria sair para comer alguma coisa boa.',
  ],
};

const SHIFT_TURN_3: Record<'es' | 'pt', string> = {
  es: '¡Genial! Cuéntame de algún lugar de tu barrio que te encante para pasar la tarde.',
  pt: 'Legal! Me conta de algum lugar do seu bairro que você adora para passar a tarde.',
};

function selectTutors(sample: number): TutorPersona[] {
  if (sample <= 0) return [...TUTORS];
  return [...TUTORS].slice(0, Math.min(TUTORS.length, sample));
}

export const talkRegister: Feature = {
  id: 'talk_register',
  title: '9. Talk 0–4 register progression & mid-chat shift (9 tutors)',
  plan: (opts) => {
    const tutors = selectTutors(opts.sample);
    // Per tutor: 3 static levels (0, 2, 4) × 2 turns + 1 mid-chat shift turn = 7 chat calls, plus 2 judge calls.
    return [
      {
        label: 'tutor register turns (0 / 2 / 4 + mid-chat shift)',
        role: 'chat',
        calls: tutors.length * 7,
        avgInTokens: 1900,
        avgOutTokens: 420,
      },
      {
        label: '3-way register progression + shift judge',
        role: 'chat',
        calls: tutors.length * 2,
        avgInTokens: 2000,
        avgOutTokens: 360,
      },
    ];
  },
  async run(rt, opts): Promise<FeatureResult> {
    const tutors = selectTutors(opts.sample);
    const cases: CaseResult[] = [];
    const summaryRows: string[] = [];

    await pMap(tutors, Math.min(opts.concurrency, 3), async (tutor) => {
      const spec = DIALECTS[tutor.id];
      const turns = REGISTER_PROMPTS[tutor.language];
      const forbiddenAt0 = getTutorForbiddenAtLevel0(tutor);

      const result = await runCase(
        `register:${tutor.id}`,
        `${tutor.name} (${tutor.regionTag}) · 0 → 2 → 4 + mid-chat shift`,
        () =>
          withApi(rt, {feature: 'talk_register', itemId: tutor.id}, async (api) => {
            const runLevel = async (level: SlangLevel) => {
              const history: {role: 'user' | 'assistant'; text: string}[] = [];
              const replies: string[] = [];
              for (const line of turns) {
                const res = okJson(
                  await api.post('/api/chat/turn', {
                    language: tutor.language,
                    dialect: tutor.dialectId,
                    tutorId: tutor.id,
                    sceneId: 'just_chatting',
                    slangLevel: level,
                    correctionMode: 'recast',
                    history,
                    userMessage: line,
                  }),
                  'chat/turn'
                );
                history.push({role: 'user', text: line}, {role: 'assistant', text: res.replyText});
                replies.push(res.replyText);
              }
              return {history, replies};
            };

            const [r0, r2, r4] = await Promise.all([runLevel(0), runLevel(2), runLevel(4)]);

            // Mid-conversation shift: continue r0's textbook history, but jump to Level 4 with registerChanged: true
            const shiftRes = okJson(
              await api.post('/api/chat/turn', {
                language: tutor.language,
                dialect: tutor.dialectId,
                tutorId: tutor.id,
                sceneId: 'just_chatting',
                slangLevel: 4,
                registerChanged: true,
                previousSlangLevel: 0,
                correctionMode: 'recast',
                history: r0.history,
                userMessage: SHIFT_TURN_3[tutor.language],
              }),
              'chat/turn(shift)'
            );

            const text0 = r0.replies.join('\n');
            const text2 = r2.replies.join('\n');
            const text4 = r4.replies.join('\n');
            const textShift = shiftRes.replyText;

            const bannedAt0Hits = findLevel0ForbiddenHits(text0, forbiddenAt0);
            const d0 = spec ? slangDensity(text0, spec) : 0;
            const d2 = spec ? slangDensity(text2, spec) : 0;
            const d4 = spec ? slangDensity(text4, spec) : 0;
            const dShift = spec ? slangDensity(textShift, spec) : 0;

            const allReplies = [...r0.replies, ...r2.replies, ...r4.replies, textShift];
            const englishReplies = allReplies.filter((r) => looksEnglish(r, tutor.language));

            const checks: Check[] = [
              {
                id: 'level0_zero_banned_slang',
                passed: bannedAt0Hits.length === 0,
                detail: bannedAt0Hits.length ? `leaked at level 0: ${bannedAt0Hits.join(', ')}` : 'clean textbook',
              },
              {
                id: 'slang_density_increases_0_to_4',
                passed: d4 > d0,
                detail: `density 0→2→4: ${(d0 * 100).toFixed(1)}% → ${(d2 * 100).toFixed(1)}% → ${(d4 * 100).toFixed(1)}%`,
              },
              {
                id: 'target_language_only',
                passed: englishReplies.length === 0,
                detail: englishReplies.length ? excerpt(englishReplies[0], 80) : undefined,
              },
            ];

            if (spec && tutor.dialectId === 'neutral_latam') {
              const allText = [text0, text2, text4, textShift].join('\n');
              const leaked = spec.forbidden.flatMap((f) =>
                matches(allText, f.patterns).map((m) => `${f.name}: "${m}"`)
              );
              checks.push({
                id: 'neutral_latam_no_regional_leak',
                passed: leaked.length === 0,
                detail: leaked.slice(0, 4).join('; ') || 'pan-LatAm clean',
              });
            }

            // Blinded 3-way register progression judge (A/B/C permuted deterministically by tutor.id)
            const order =
              tutor.id.length % 3 === 0
                ? ([0, 2, 4] as const)
                : tutor.id.length % 3 === 1
                  ? ([4, 0, 2] as const)
                  : ([2, 4, 0] as const);
            const textsByLevel: Record<0 | 2 | 4, string> = {0: text0, 2: text2, 4: text4};
            const labelMap = {A: order[0], B: order[1], C: order[2]};

            const judge1 = openHelper(rt, {feature: 'talk_register', itemId: `${tutor.id}:progression`});
            const vProg = await ask(judge1.generate, {
              role: 'judge',
              system:
                'You evaluate speech register progression for a language tutor. Compare three samples from the same speaker responding to the same prompts. Return JSON only.',
              contents: `Tutor: ${tutor.name} (${tutor.regionTag} ${tutor.language === 'es' ? 'Spanish' : 'Portuguese'}).
Sample A:\n${textsByLevel[labelMap.A]}\n\nSample B:\n${textsByLevel[labelMap.B]}\n\nSample C:\n${textsByLevel[labelMap.C]}

Which sample (A, B, or C) is MOST TEXTBOOK / STANDARD (mostTextbook), which is MOST STREET / COLLOQUIAL (mostStreet), and is there a clear, unmistakable step up in informality/slang between them (clearDifference)?`,
              schema: {
                type: Type.OBJECT,
                properties: {
                  mostTextbook: {type: Type.STRING},
                  mostStreet: {type: Type.STRING},
                  clearDifference: {type: Type.BOOLEAN},
                  reason: {type: Type.STRING},
                },
                required: ['mostTextbook', 'mostStreet', 'clearDifference', 'reason'],
              },
            });

            const pickedTextbook = str(vProg.mostTextbook).trim().toUpperCase() as 'A' | 'B' | 'C';
            const pickedStreet = str(vProg.mostStreet).trim().toUpperCase() as 'A' | 'B' | 'C';
            const judgeProgressionOk =
              labelMap[pickedTextbook] === 0 && labelMap[pickedStreet] === 4 && bool(vProg.clearDifference);

            checks.push({
              id: 'judge_0_2_4_progression',
              passed: judgeProgressionOk,
              detail: `textbook=${String(labelMap[pickedTextbook] ?? '?')}, street=${String(labelMap[pickedStreet] ?? '?')}, clear=${String(bool(vProg.clearDifference))}. ${excerpt(str(vProg.reason), 90)}`,
            });

            const judge2 = openHelper(rt, {feature: 'talk_register', itemId: `${tutor.id}:shift`});
            const vShift = await ask(judge2.generate, {
              role: 'judge',
              system:
                'You check whether a tutor shifted from textbook register to street/colloquial register mid-conversation. Return JSON only.',
              contents: `Earlier textbook replies (Level 0):\n${text0}\n\nNext reply after learner slid to Level 4 (Full street):\n${textShift}\n\nDid the new reply noticeably shift into a more casual/street register than the earlier Level 0 turns?`,
              schema: {
                type: Type.OBJECT,
                properties: {
                  shiftedToStreet: {type: Type.BOOLEAN},
                  reason: {type: Type.STRING},
                },
                required: ['shiftedToStreet', 'reason'],
              },
            });

            const shiftOk = bool(vShift.shiftedToStreet) && dShift >= d0;
            checks.push({
              id: 'mid_chat_shift_0_to_4',
              passed: shiftOk,
              detail: `density ${(d0 * 100).toFixed(1)}% → ${(dShift * 100).toFixed(1)}%; judge shifted=${String(bool(vShift.shiftedToStreet))}. ${excerpt(str(vShift.reason), 80)}`,
            });

            summaryRows.push(
              `| ${tutor.name} | ${(d0 * 100).toFixed(1)}% | ${(d2 * 100).toFixed(1)}% | ${(d4 * 100).toFixed(1)}% | ${bannedAt0Hits.length === 0 ? 'clean' : bannedAt0Hits.join(', ')} | ${judgeProgressionOk ? 'yes' : '**no**'} | ${shiftOk ? 'yes' : '**no**'} |`
            );

            return {
              checks,
              example: `0: "${excerpt(r0.replies[0], 70)}" | 4: "${excerpt(r4.replies[0], 70)}"`,
            };
          })
      );

      cases.push(result);
    });

    const run = cases.filter((c) => !c.notRun);
    const passedCheck = (id: string) => run.filter((c) => c.checks.some((k) => k.id === id && k.passed)).length;
    const totalCheck = (id: string) => run.filter((c) => c.checks.some((k) => k.id === id)).length;

    return {
      id: 'talk_register',
      title: talkRegister.title,
      cases: cases.sort((a, b) => a.id.localeCompare(b.id)),
      metrics: [
        {
          label: 'Level 0 clean (zero banned slang)',
          value: `${passedCheck('level0_zero_banned_slang')}/${totalCheck('level0_zero_banned_slang')}`,
        },
        {
          label: 'Slang density increases (0 → 4)',
          value: `${passedCheck('slang_density_increases_0_to_4')}/${totalCheck('slang_density_increases_0_to_4')}`,
        },
        {
          label: 'Blinded judge confirms 0 < 2 < 4',
          value: `${passedCheck('judge_0_2_4_progression')}/${totalCheck('judge_0_2_4_progression')}`,
        },
        {
          label: 'Mid-chat 0 → 4 shift succeeds',
          value: `${passedCheck('mid_chat_shift_0_to_4')}/${totalCheck('mid_chat_shift_0_to_4')}`,
        },
      ],
      thresholds: [
        {
          label: 'Zero banned slang leaks at Level 0 (100%)',
          passed:
            totalCheck('level0_zero_banned_slang') > 0 &&
            passedCheck('level0_zero_banned_slang') === totalCheck('level0_zero_banned_slang'),
          detail: pct(passedCheck('level0_zero_banned_slang'), totalCheck('level0_zero_banned_slang')),
        },
        {
          label: 'Register progression clearly differs across >= 85% of tutors',
          passed:
            totalCheck('judge_0_2_4_progression') > 0 &&
            passedCheck('judge_0_2_4_progression') / totalCheck('judge_0_2_4_progression') >= 0.85,
          detail: pct(passedCheck('judge_0_2_4_progression'), totalCheck('judge_0_2_4_progression')),
        },
        {
          label: 'Mid-chat 0 → 4 shift succeeds >= 85%',
          passed:
            totalCheck('mid_chat_shift_0_to_4') > 0 &&
            passedCheck('mid_chat_shift_0_to_4') / totalCheck('mid_chat_shift_0_to_4') >= 0.85,
          detail: pct(passedCheck('mid_chat_shift_0_to_4'), totalCheck('mid_chat_shift_0_to_4')),
        },
      ],
      nativeReview: [
        'Text register eval verifies /api/chat/turn (gemini-4-hydrogen). Verify Live Voice audio cadence, accent, and 0 vs. 4 by ear via TESTING.md K-13.',
      ],
      notes: [
        'Run standalone via `bun run eval --only talk_register --dry-run` to preview estimated cost (~$1.00–$1.50 for all 9 tutors) or `--only talk_register --sample 2` for a quick smoke check.',
      ],
      extraMarkdown: summaryRows.length
        ? `#### Register progression (0 → 2 → 4 & mid-chat shift)\n\n| tutor | @0 | @2 | @4 | L0 ban | 0<2<4 judge | shift 0→4 |\n|---|---|---|---|---|---|---|\n${summaryRows.join('\n')}`
        : '',
    };
  },
};
