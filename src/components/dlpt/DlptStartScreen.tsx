import React from 'react';
import {Briefcase, Headphones, Newspaper, Play, Timer} from 'lucide-react';
import type {BriefTopic, DlptSetup, MissionConfig} from '../../types';
import {BRIEF_TOPICS} from '../../utils/briefLevels';
import {
  DLPT_LENGTHS,
  DLPT_MODE_INFO,
  DLPT_PRACTICE_LEVELS,
  describeLength,
  describeMode,
  describeSkill,
  SKILL_LABELS,
} from '../../utils/dlptSetup';
import {LANGUAGE_LABELS} from '../../utils/ilrLogic';
import {DlptRulesNote} from './DlptRulesNote';

interface DlptStartScreenProps {
  config: MissionConfig;
  setup: DlptSetup;
  onChange: (patch: Partial<DlptSetup>) => void;
  onStart: () => void;
  starting?: boolean;
}

/** Radio-card group built on native radios: arrow keys move, Space selects, screen readers announce it as a group. */
function ChoiceGroup<T extends string>(props: {
  legend: string;
  step: number;
  name: string;
  value: T;
  options: readonly {id: T; label: string; detail?: string; icon?: React.ReactNode}[];
  onChange: (id: T) => void;
  columns?: string;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC] mb-2">
        <span
          aria-hidden="true"
          className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#1A2634] text-xs text-[#D99B26] tabular-nums"
        >
          {props.step}
        </span>
        {props.legend}
      </legend>
      <div className={`grid gap-2 ${props.columns ?? 'grid-cols-2'}`}>
        {props.options.map((opt) => {
          const checked = props.value === opt.id;
          const id = `${props.name}-${opt.id.replace('+', 'plus')}`;
          return (
            <label
              key={opt.id}
              htmlFor={id}
              className={`relative flex flex-col justify-center gap-0.5 min-h-[52px] px-3 py-2.5 rounded-xl border cursor-pointer transition-colors focus-within:ring-2 focus-within:ring-[#7DD3FC] ${
                checked
                  ? 'border-[#D99B26] bg-[#D99B26]/12 text-[#F8FAFC]'
                  : 'border-[#23303E] bg-[#111922] text-[#CBD5E1] hover:border-[#35495E]'
              }`}
            >
              <input
                id={id}
                type="radio"
                name={props.name}
                value={opt.id}
                checked={checked}
                onChange={() => props.onChange(opt.id)}
                className="sr-only"
              />
              <span className="flex items-center gap-2 text-sm font-semibold">
                {opt.icon}
                {opt.label}
              </span>
              {opt.detail && <span className="text-xs text-[#94A3B8] leading-snug">{opt.detail}</span>}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export const DlptStartScreen: React.FC<DlptStartScreenProps> = ({config, setup, onChange, onStart, starting}) => {
  const language = config.language;
  const isListening = setup.skill === 'listening';
  return (
    <section aria-labelledby="dlpt-start-title" className="space-y-6" data-testid="dlpt-start">
      <header className="space-y-1.5 pb-4 border-b border-[#23303E]">
        <p className="text-xs font-medium text-[#94A3B8]">
          {LANGUAGE_LABELS[language]} · {SKILL_LABELS[setup.skill]} comprehension
        </p>
        <h1
          id="dlpt-start-title"
          className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#F8FAFC]"
        >
          DLPT practice
        </h1>
        <p className="text-xs sm:text-sm text-[#94A3B8] max-w-2xl leading-relaxed">
          {isListening
            ? 'Listening sets use real broadcast recordings and your unit’s audio bank first, falling back to real news articles read aloud when needed. The text stays hidden while you listen. Questions and answers are written by AI. No real DLPT items. Scores are practice estimates, not official ratings.'
            : 'Passages are real news text, unedited, with the source linked. Questions and answers are written by AI. No real DLPT items. Scores are practice estimates, not official ratings.'}
        </p>
      </header>

      <div className="space-y-2">
        <ChoiceGroup
          step={1}
          legend="Skill"
          name="dlpt-skill"
          value={setup.skill}
          onChange={(skill) => onChange({skill})}
          options={[
            {
              id: 'listening',
              label: SKILL_LABELS.listening,
              icon: <Headphones className="w-4 h-4" aria-hidden="true" />,
            },
            {id: 'reading', label: SKILL_LABELS.reading, icon: <Newspaper className="w-4 h-4" aria-hidden="true" />},
          ]}
        />
        <p data-testid="dlpt-skill-summary" className="text-xs text-[#94A3B8] leading-relaxed pl-1">
          {describeSkill(setup.skill, language)}
        </p>
      </div>

      <ChoiceGroup
        step={2}
        legend="ILR level"
        name="dlpt-level"
        value={setup.level}
        onChange={(level) => onChange({level})}
        columns="grid-cols-5"
        options={DLPT_PRACTICE_LEVELS.map((lvl) => ({id: lvl, label: lvl}))}
      />

      <ChoiceGroup
        step={3}
        legend="Length"
        name="dlpt-length"
        value={setup.length}
        onChange={(length) => onChange({length})}
        columns="grid-cols-1 sm:grid-cols-3"
        options={DLPT_LENGTHS.map((l) => ({
          id: l.id,
          label: l.label,
          detail: describeLength(l.id, language, setup.skill),
        }))}
      />

      <ChoiceGroup
        step={4}
        legend="Mode"
        name="dlpt-mode"
        value={setup.mode}
        onChange={(mode) => onChange({mode})}
        columns="grid-cols-1 sm:grid-cols-2"
        options={(['practice', 'test'] as const).map((m) => ({
          id: m,
          label: DLPT_MODE_INFO[m].label,
          detail: describeMode(m, setup.skill, language),
        }))}
      />

      <details
        className="group rounded-xl border border-[#23303E] bg-[#111922]"
        open={
          setup.topic !== 'all' ||
          config.workFocusEnabled ||
          (isListening && setup.audioPreference === 'real_only')
        }
      >
        <summary className="flex items-center justify-between min-h-[48px] px-4 cursor-pointer text-sm font-semibold text-[#E2E8F0]">
          <span>Options</span>
          <span className="text-xs font-normal text-[#94A3B8]">
            Topic, timer{isListening ? ', audio source' : ''}
            {config.workFocusEnabled ? ', Work focus' : ''}
          </span>
        </summary>
        <div className="px-4 pb-4 space-y-4">
          {isListening && (
            <fieldset className="space-y-1.5">
              <legend className="text-xs font-semibold text-[#CBD5E1]">Audio source</legend>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    {
                      id: 'prefer_real',
                      label: 'Prefer real audio',
                      detail: 'Broadcasts & unit bank first, article voice fallback',
                    },
                    {
                      id: 'real_only',
                      label: 'Real audio only',
                      detail: 'Only authentic broadcast or unit recordings',
                    },
                  ] as const
                ).map((opt) => {
                  const selected = (setup.audioPreference ?? 'prefer_real') === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`dlpt-audio-pref-${opt.id.replace('_', '-')}`}
                      aria-pressed={selected}
                      onClick={() => onChange({audioPreference: opt.id})}
                      className={`flex flex-col items-start text-left gap-0.5 min-h-[44px] px-3 py-2 rounded-xl border transition-colors ${
                        selected
                          ? 'border-[#D99B26]/70 bg-[#D99B26]/15 text-[#F8FAFC]'
                          : 'border-[#23303E] bg-[#0B1117] text-[#CBD5E1] hover:border-[#35495E]'
                      }`}
                    >
                      <span className="text-xs font-semibold">{opt.label}</span>
                      <span className="text-[11px] text-[#94A3B8] leading-snug">{opt.detail}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}

          <div className="space-y-1.5">
            <label htmlFor="dlpt-topic" className="text-xs font-semibold text-[#CBD5E1]">
              Topic (optional)
            </label>
            <select
              id="dlpt-topic"
              value={setup.topic}
              onChange={(e) => onChange({topic: e.target.value as 'all' | BriefTopic})}
              className="w-full min-h-[48px] px-3 rounded-xl bg-[#0B1117] border border-[#23303E] text-sm text-[#F8FAFC] focus:border-[#D99B26] focus:outline-none"
            >
              <option value="all">Any topic</option>
              {BRIEF_TOPICS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center justify-between gap-3 min-h-[48px] cursor-pointer">
            <span className="flex items-center gap-2 text-sm text-[#E2E8F0]">
              <Timer className="w-4 h-4 text-[#94A3B8]" aria-hidden="true" />
              Timer
              <span className="text-xs text-[#94A3B8]">(your share of the 3-hour limit)</span>
            </span>
            <input
              type="checkbox"
              checked={setup.timer}
              onChange={(e) => onChange({timer: e.target.checked})}
              data-testid="dlpt-timer-toggle"
              className="h-5 w-5 accent-[#D99B26]"
            />
          </label>

          {/* Work focus: only when it is on in Settings, never selected by default. */}
          {config.workFocusEnabled && (
            <button
              type="button"
              onClick={() => onChange({workFocus: !setup.workFocus})}
              aria-pressed={setup.workFocus}
              className={`inline-flex items-center gap-1.5 px-3 min-h-[44px] rounded-lg text-xs font-semibold border transition-colors ${
                setup.workFocus
                  ? 'bg-[#D99B26] text-[#0B1117] border-[#D99B26]'
                  : 'bg-[#0B1117] border-[#D99B26]/40 text-[#F3C669] hover:bg-[#D99B26]/10'
              }`}
            >
              <Briefcase className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Work focus</span>
            </button>
          )}
        </div>
      </details>

      <DlptRulesNote language={language} mode={setup.mode} skill={setup.skill} />

      <button
        type="button"
        data-testid="dlpt-start-btn"
        onClick={onStart}
        disabled={starting}
        className="w-full inline-flex items-center justify-center gap-2 min-h-[56px] rounded-xl bg-[#D99B26] text-[#0B1117] text-base font-semibold hover:bg-[#E5AE42] disabled:opacity-60 transition-colors"
      >
        <Play className="w-5 h-5" aria-hidden="true" />
        {starting ? 'Preparing passages…' : `Start ${SKILL_LABELS[setup.skill].toLowerCase()} · Level ${setup.level}`}
      </button>
    </section>
  );
};
