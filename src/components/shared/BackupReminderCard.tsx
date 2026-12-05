import React from 'react';
import {Download, HardDriveDownload, X} from 'lucide-react';

interface BackupReminderCardProps {
  /** "12 Oct 2026", "40 days ago", or null when this device has never made a backup. */
  lastBackupLabel: string | null;
  onBackup: () => void;
  onSnooze: () => void;
}

/** A gentle, about-monthly nudge on Today to download a backup (REVIEW-2026-12-05 P-3). */
export const BackupReminderCard: React.FC<BackupReminderCardProps> = ({lastBackupLabel, onBackup, onSnooze}) => (
  <aside
    aria-labelledby="backup-reminder-title"
    data-testid="backup-reminder"
    className="mb-4 md:max-w-xl rounded-xl border border-[#35495E] bg-[#111922] p-4"
  >
    <div className="flex items-start justify-between gap-3">
      <div className="flex items-start gap-2.5 min-w-0">
        <HardDriveDownload className="w-4 h-4 text-[#F3C669] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <h2 id="backup-reminder-title" className="text-sm font-semibold text-[#F8FAFC]">
            Back up your progress
          </h2>
          <p className="text-sm text-[#CBD5E1] leading-snug">
            {lastBackupLabel
              ? `Your last backup on this device was ${lastBackupLabel}.`
              : 'You haven’t made a backup on this device yet.'}{' '}
            Your words and sessions live only here, so a backup file is what you&rsquo;d need on a new or reset phone.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={onSnooze}
        aria-label="Close backup reminder"
        className="min-h-[44px] min-w-[44px] -mt-1 -mr-1 flex items-center justify-center rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#192533] shrink-0"
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <button
        type="button"
        data-testid="backup-reminder-download"
        onClick={onBackup}
        className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-lg border border-[#D99B26]/55 bg-[#D99B26]/15 text-xs font-semibold text-[#F3C669] hover:bg-[#D99B26]/25"
      >
        <Download className="w-3.5 h-3.5" aria-hidden="true" />
        Download backup
      </button>
      <button
        type="button"
        data-testid="backup-reminder-later"
        onClick={onSnooze}
        className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-lg text-xs font-medium text-[#94A3B8] hover:text-white"
      >
        Remind me next month
      </button>
    </div>
  </aside>
);
