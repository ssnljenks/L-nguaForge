import React from 'react';
import {Radio, X} from 'lucide-react';

interface NoisyRoomBannerProps {
  onSwitchToPushToTalk: () => void;
  onDismiss: () => void;
  testId?: string;
}

/**
 * Calm, dismissible in-call hint surfaced when Hands-Free detects sustained room noise.
 * Offers a single-tap switch to Push-to-Talk without losing the active conversation.
 */
export const NoisyRoomBanner: React.FC<NoisyRoomBannerProps> = ({
  onSwitchToPushToTalk,
  onDismiss,
  testId = 'noisy-room-banner',
}) => (
  <div
    role="status"
    data-testid={testId}
    className="w-full rounded-xl border border-[#D99B26]/45 bg-[#18202B] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 text-left"
  >
    <p className="flex-1 min-w-[180px] text-xs sm:text-sm text-[#F1F5F9] leading-snug">
      Background noise detected — Push-to-Talk blocks room sound.
    </p>
    <div className="flex items-center gap-1.5 shrink-0">
      <button
        type="button"
        data-testid={`${testId}-switch`}
        onClick={onSwitchToPushToTalk}
        className="inline-flex items-center gap-1.5 min-h-[52px] px-3.5 rounded-lg bg-[#D99B26] text-[#0B1117] text-xs font-semibold hover:bg-[#E5AE42] transition-colors whitespace-nowrap shrink-0"
      >
        <Radio className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        <span>Switch to Push-to-Talk</span>
      </button>
      <button
        type="button"
        data-testid={`${testId}-dismiss`}
        onClick={onDismiss}
        aria-label="Dismiss background noise suggestion"
        className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[#CBD5E1] hover:text-white transition-colors shrink-0"
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  </div>
);
