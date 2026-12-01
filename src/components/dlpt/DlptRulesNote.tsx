import React from 'react';
import {Info} from 'lucide-react';
import type {DlptDrillMode, DlptSkill, TargetLanguage} from '../../types';
import {SKILL_LABELS} from '../../utils/dlptSetup';
import {getDlptTabRules} from '../../utils/dlptTabRules';

interface DlptRulesNoteProps {
  language: TargetLanguage;
  skill: DlptSkill;
  mode: DlptDrillMode;
  compact?: boolean;
}

/** Which rules apply to this set, in plain words. Shown on the start screen and from inside a set. */
export const DlptRulesNote: React.FC<DlptRulesNoteProps> = ({language, skill, mode, compact}) => {
  const rules = getDlptTabRules(language, skill, mode);
  const skillLabel = SKILL_LABELS[skill];
  const heading =
    mode === 'practice'
      ? `Practice · ${skillLabel} · based on the ${rules.testName}`
      : `Test-like · ${rules.testName} rules (${skillLabel})`;
  return (
    <section
      aria-label="Rules for this set"
      data-testid="dlpt-rules-note"
      className="rounded-xl border border-[#7DD3FC]/35 bg-[#7DD3FC]/5 px-4 py-3 space-y-2"
    >
      <p className="flex items-center gap-2 text-sm font-semibold text-[#7DD3FC]">
        <Info className="w-4 h-4 shrink-0" aria-hidden="true" />
        {heading}
      </p>
      {!compact && (
        <ul className="list-disc pl-5 space-y-1 text-xs sm:text-sm text-[#CBD5E1] leading-relaxed">
          {rules.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {rules.caveat && !compact && <p className="text-xs text-[#F3C669]">{rules.caveat}</p>}
    </section>
  );
};
