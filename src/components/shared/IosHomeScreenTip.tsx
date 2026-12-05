import React from 'react';
import {Smartphone, X} from 'lucide-react';

interface IosHomeScreenTipProps {
  onShowHow: () => void;
  onDismiss: () => void;
}

/**
 * One-time tip in Safari on iPhone and iPad, outside the installed app (REVIEW-2026-12-05 H-2). Safari erases a
 * website's saved data when it hasn't been opened for about a week; an app on the Home Screen is kept.
 */
export const IosHomeScreenTip: React.FC<IosHomeScreenTipProps> = ({onShowHow, onDismiss}) => (
  <aside
    aria-labelledby="ios-home-screen-tip-title"
    data-testid="ios-home-screen-tip"
    className="mb-4 md:max-w-xl rounded-xl border border-[#7DD3FC]/35 bg-[#0F1A24] p-4"
  >
    <div className="flex items-start justify-between gap-3">
      <div className="flex items-start gap-2.5 min-w-0">
        <Smartphone className="w-4 h-4 text-[#7DD3FC] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <h2 id="ios-home-screen-tip-title" className="text-sm font-semibold text-[#F8FAFC]">
            Keep your progress safe in Safari
          </h2>
          <p className="text-sm text-[#CBD5E1] leading-snug">
            Your words and sessions are saved only on this device. Safari may erase them if you don&rsquo;t open
            LinguaForge for about a week. Adding it to your Home Screen keeps them safe, and you can still download a
            backup in Settings.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Close Home Screen tip"
        className="min-h-[44px] min-w-[44px] -mt-1 -mr-1 flex items-center justify-center rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#192533] shrink-0"
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <button
        type="button"
        data-testid="ios-home-screen-tip-how"
        onClick={onShowHow}
        className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-lg border border-[#7DD3FC]/45 bg-[#7DD3FC]/10 text-xs font-semibold text-[#BAE6FD] hover:bg-[#7DD3FC]/20"
      >
        Show me how
      </button>
      <button
        type="button"
        onClick={onDismiss}
        className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-lg text-xs font-medium text-[#94A3B8] hover:text-white"
      >
        Not now
      </button>
    </div>
  </aside>
);
