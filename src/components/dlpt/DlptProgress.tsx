import React from 'react';
import {TrendingDown, TrendingUp} from 'lucide-react';
import type {DlptDrillResult, DlptSkill, TargetLanguage} from '../../types';
import {computeDlptSkillEstimates} from '../../utils/dlptRules';
import {dlptHistory, historyTrend} from '../../utils/dlptScoring';
import {SKILL_LABELS} from '../../utils/dlptSetup';

interface DlptProgressProps {
  results: readonly DlptDrillResult[];
  language: TargetLanguage;
  /** Skill to show first (the one just practiced). */
  focusSkill?: DlptSkill;
}

/** Practice-estimate ILR level per skill and recent sets, so learners can see improvement over time. */
export const DlptProgress: React.FC<DlptProgressProps> = ({results, language, focusSkill = 'reading'}) => {
  const estimates = computeDlptSkillEstimates(results, language);
  const skills: DlptSkill[] = focusSkill === 'listening' ? ['listening', 'reading'] : ['reading', 'listening'];

  return (
    <section aria-labelledby="dlpt-progress-title" data-testid="dlpt-progress-panel" className="space-y-3">
      <h2 id="dlpt-progress-title" className="text-base font-semibold text-[#F8FAFC]">
        Your progress
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {skills.map((skill) => {
          const est = estimates[skill];
          const points = dlptHistory(results, language, skill);
          const recent = points.slice(-8);
          const trend = historyTrend(points);
          return (
            <div
              key={skill}
              data-testid={`dlpt-estimate-${skill}`}
              className="rounded-xl border border-[#23303E] bg-[#111922] p-4 space-y-3"
            >
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-sm font-semibold text-[#E2E8F0]">{SKILL_LABELS[skill]}</p>
                <p className="text-xs text-[#94A3B8]">
                  {points.length} {points.length === 1 ? 'set' : 'sets'}
                </p>
              </div>
              {est.estimatedIlr ? (
                <p className="text-2xl font-bold text-[#F8FAFC]">
                  ILR {est.estimatedIlr}
                  <span className="block text-xs font-normal text-[#94A3B8]">
                    Practice estimate, not an official rating
                    {est.basis === 'practice' ? ' · from Practice mode only, so likely high' : ' · from Test-like sets'}
                  </span>
                </p>
              ) : (
                <p className="text-sm text-[#94A3B8]">
                  {points.length === 0
                    ? 'No sets yet. Finish a set to see an estimate.'
                    : 'Answer a few more questions for an estimate.'}
                </p>
              )}
              {recent.length > 0 && (
                <>
                  <ol
                    aria-label={`Recent ${SKILL_LABELS[skill].toLowerCase()} scores, oldest first`}
                    className="flex items-end gap-1 h-16"
                  >
                    {recent.map((p) => (
                      <li
                        key={p.id}
                        className="flex-1 flex flex-col justify-end h-full"
                        title={`${new Date(p.completedAt).toLocaleDateString()}: ${p.pct}%`}
                      >
                        <span className="sr-only">
                          {new Date(p.completedAt).toLocaleDateString()}, {p.mode === 'test' ? 'Test-like' : 'Practice'}
                          {p.level ? `, level ${p.level}` : ''}: {p.pct}%
                        </span>
                        <span
                          aria-hidden="true"
                          className={`block rounded-t ${p.mode === 'test' ? 'bg-[#D99B26]' : 'bg-[#7DD3FC]/60'}`}
                          style={{height: `${Math.max(6, p.pct)}%`}}
                        />
                      </li>
                    ))}
                  </ol>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#94A3B8]">
                    <span className="inline-flex items-center gap-1">
                      <span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm bg-[#D99B26]" /> Test-like
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span aria-hidden="true" className="w-2.5 h-2.5 rounded-sm bg-[#7DD3FC]/60" /> Practice
                    </span>
                    {trend !== null && (
                      <span
                        data-testid={`dlpt-trend-${skill}`}
                        className={`inline-flex items-center gap-1 ${trend >= 0 ? 'text-[#7DD3FC]' : 'text-[#F87171]'}`}
                      >
                        {trend >= 0 ? (
                          <TrendingUp className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <TrendingDown className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        {trend >= 0 ? 'Up' : 'Down'} {Math.abs(trend)} points over your last 3 sets
                      </span>
                    )}
                  </p>
                </>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};
