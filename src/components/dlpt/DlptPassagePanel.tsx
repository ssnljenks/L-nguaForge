import React from 'react';
import {ExternalLink, Flag} from 'lucide-react';
import type {DlptPassage} from '../../types';
import {DlptListeningPlayer} from './DlptListeningPlayer';
import type {PassageAudio} from './usePassageAudio';

/** Splits the passage around the first occurrence of `quote` (case and spacing insensitive) while keeping paragraph breaks. */
export function splitOnQuote(text: string, quote: string | undefined): [string, string, string] | null {
  const needle = quote?.replace(/\s+/g, ' ').trim();
  if (!needle || needle.length < 6) return null;
  let flat = '';
  const map: number[] = [];
  let inSpace = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (!inSpace && flat.length > 0) {
        flat += ' ';
        map.push(i);
        inSpace = true;
      }
    } else {
      flat += ch;
      map.push(i);
      inSpace = false;
    }
  }
  const at = flat.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return null;
  const start = map[at];
  const lastIdx = at + needle.length - 1;
  const end = lastIdx < map.length ? map[lastIdx] + 1 : text.length;
  return [text.slice(0, start), text.slice(start, end), text.slice(end)];
}

function safeExternalUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Source name, optional author and license credit, and link. Shown on every passage. */
export const DlptSourceLine: React.FC<{passage: DlptPassage; listening: boolean}> = ({passage, listening}) => {
  const practice = passage.sourceKind === 'practice' || passage.passageSource === 'practice';
  const sourceHref = safeExternalUrl(passage.sourceUrl);
  const licenseHref = safeExternalUrl(passage.licenseUrl);
  const author = passage.author?.trim();
  const licenseName = passage.licenseName?.trim();
  return (
    <div data-testid="dlpt-source" className="flex flex-wrap items-center gap-x-2 gap-y-0 text-xs text-[#94A3B8]">
      {practice ? (
        <span
          data-testid="dlpt-practice-badge"
          className="inline-flex items-center px-2 py-0.5 rounded border border-[#D99B26]/50 text-[#F3C669] font-medium"
        >
          Practice passage (not real news)
        </span>
      ) : sourceHref ? (
        <a
          href={sourceHref}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 min-h-[44px] text-[#7DD3FC] underline underline-offset-2 hover:text-white"
        >
          <span>Source: {passage.sourceName}</span>
          <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      ) : (
        <span>Source: {passage.sourceName}</span>
      )}
      {!practice && author && <span data-testid="dlpt-source-author">· By {author}</span>}
      {!practice && licenseName && (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true">·</span>
          {licenseHref ? (
            <a
              href={licenseHref}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="dlpt-source-license"
              className="inline-flex items-center gap-1 min-h-[44px] text-[#7DD3FC] underline underline-offset-2 hover:text-white"
            >
              <span>{licenseName}</span>
              <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          ) : (
            <span data-testid="dlpt-source-license">{licenseName}</span>
          )}
        </span>
      )}
      {!practice && !(listening && passage.audioClip) && (
        <span>
          ·{' '}
          {passage.passageSource === 'article'
            ? 'Opening of the article, unedited'
            : passage.passageSource === 'transcript'
              ? passage.sourceKind === 'audio_library'
                ? 'Reviewed transcript of the recording'
                : passage.sourceKind === 'unit_bank'
                  ? 'Unit bank transcript'
                  : 'Broadcast transcript'
              : 'Publisher’s feed text, unedited'}
        </span>
      )}
      {listening && (
        <span data-testid="dlpt-audio-label">
          ·{' '}
          {passage.audioClip?.origin === 'library_audio'
            ? 'Real recording'
            : passage.audioClip?.origin === 'unit_bank_audio'
              ? 'Unit audio bank'
              : passage.audioClip?.origin === 'broadcast_audio'
                ? 'Real broadcast audio'
                : practice
                  ? 'Fallback: Audio generated from the practice text (no real recording)'
                  : 'Fallback: Audio generated from a real article (no real recording)'}
        </span>
      )}
      {!practice && passage.attribution && (
        <span data-testid="dlpt-source-attribution" className="basis-full text-[11px] text-[#7D8FA3]">
          {passage.attribution}
        </span>
      )}
      {passage.sourceKind === 'audio_library' && (
        <span data-testid="dlpt-ai-questions-note" className="basis-full text-[11px] text-[#7D8FA3]">
          The recording and transcript are the original. Only the questions were written by AI, then checked by a
          reviewer.
        </span>
      )}
    </div>
  );
};

interface DlptPassagePanelProps {
  passage: DlptPassage;
  listening: boolean;
  /** Show the text (always for reading; for listening only after answering in Practice, or in results). */
  showText: boolean;
  highlightQuote?: string;
  audio: PassageAudio;
  /** Plays per press (Test-like 2), `null` = Practice (one play per press, unlimited). */
  audioPlays: number | null;
  tone: boolean;
  naturalVoice: boolean;
  learnerDialect?: string;
  audioDone?: boolean;
  hasAnswers?: boolean;
  onAudioDone: () => void;
  onContinueWithoutAudio?: () => void;
  onAudioBroken: () => void;
  allowFlag: boolean;
  flagged: boolean;
  onFlag: (flagged: boolean) => void;
}

export const DlptPassagePanel: React.FC<DlptPassagePanelProps> = ({
  passage,
  listening,
  showText,
  highlightQuote,
  audio,
  audioPlays,
  tone,
  naturalVoice,
  learnerDialect,
  audioDone = false,
  hasAnswers = false,
  onAudioDone,
  onContinueWithoutAudio,
  onAudioBroken,
  allowFlag,
  flagged,
  onFlag,
}) => {
  const parts = showText ? splitOnQuote(passage.text, highlightQuote) : null;
  return (
    <section
      aria-label={listening ? 'Listening passage' : 'Reading passage'}
      className="rounded-xl border border-[#23303E] bg-[#0B1117] p-4 space-y-3"
    >
      <p data-testid="dlpt-orientation" className="text-sm italic text-[#CBD5E1] leading-relaxed">
        {passage.orientationLine}
      </p>
      <DlptSourceLine passage={passage} listening={listening} />

      {listening && (
        <DlptListeningPlayer
          passage={passage}
          audio={audio}
          plays={audioPlays}
          tone={tone}
          naturalVoice={naturalVoice}
          learnerDialect={learnerDialect}
          audioDone={audioDone}
          hasAnswers={hasAnswers}
          onDone={onAudioDone}
          onContinueWithoutAudio={onContinueWithoutAudio}
          onBroken={onAudioBroken}
        />
      )}

      {showText && (
        <div
          data-testid="dlpt-passage-text"
          lang={passage.language}
          className="p-3.5 sm:p-4 rounded-xl bg-[#111922] border border-[#23303E] text-[15px] sm:text-base text-[#F8FAFC] leading-relaxed whitespace-pre-line"
        >
          {parts ? (
            <>
              {parts[0]}
              <mark className="bg-[#D99B26]/30 text-[#F8FAFC] rounded px-0.5">{parts[1]}</mark>
              {parts[2]}
            </>
          ) : (
            passage.text
          )}
        </div>
      )}

      {allowFlag && (
        <label className="inline-flex items-center gap-2 px-3 min-h-[44px] rounded-lg border border-[#23303E] bg-[#111922] cursor-pointer">
          <input
            type="checkbox"
            checked={flagged}
            onChange={(e) => onFlag(e.target.checked)}
            data-testid="dlpt-flag"
            className="h-4 w-4 accent-[#D99B26]"
          />
          <Flag className={`w-3.5 h-3.5 ${flagged ? 'text-[#D99B26]' : 'text-[#94A3B8]'}`} aria-hidden="true" />
          <span className="text-xs font-medium text-[#E2E8F0]">Mark this passage for later</span>
        </label>
      )}
    </section>
  );
};
