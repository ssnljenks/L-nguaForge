import React, {useState} from 'react';
import {Check, Download, MoreVertical, PlusSquare, Share, Smartphone, WifiOff, X} from 'lucide-react';
import type {PwaInstallMode} from '../utils/pwaInstallLogic';
import {useOnlineStatus, usePWAInstall} from '../hooks/usePWAInstall';
import {Dialog} from './shared/Dialog';

interface PWAInstallDialogProps {
  open: boolean;
  installMode: PwaInstallMode;
  isFirstVisit?: boolean;
  onInstall: () => Promise<boolean>;
  onOpenPermissions?: () => void;
  onClose: () => void;
}

/**
 * Reusable mobile-friendly install popup/bottom-sheet supporting:
 * - One-tap native install on Android/Chrome/Edge (beforeinstallprompt)
 * - Guided Share -> Add to Home Screen steps on iPhone/iPad Safari & iOS browsers
 * - Guided browser menu install steps on Android browsers before native prompt fires
 */
export const PWAInstallDialog: React.FC<PWAInstallDialogProps> = ({
  open,
  installMode,
  isFirstVisit = false,
  onInstall,
  onOpenPermissions,
  onClose,
}) => {
  const [installing, setInstalling] = useState(false);

  if (!open) return null;

  const isNative = installMode === 'native';
  const isIOSGuide = installMode === 'ios_safari' || installMode === 'ios_other';

  const handleNativeInstall = async () => {
    setInstalling(true);
    try {
      await onInstall();
      onClose();
    } finally {
      setInstalling(false);
    }
  };

  return (
    <Dialog
      variant="sheet"
      labelledBy="pwa-install-modal-title"
      onClose={onClose}
      closeOnBackdrop
      overlayClassName="bg-black/75"
      className="w-full sm:max-w-md max-h-full sm:max-h-[88dvh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-[#23303E] bg-[#111922] shadow-2xl overflow-hidden"
    >
      {/* Mobile sheet grab handle */}
      <div className="sm:hidden flex justify-center pt-2.5 pb-1 shrink-0" aria-hidden="true">
        <div className="w-10 h-1 rounded-full bg-[#35495E]" />
      </div>

      {/* Header with App Icon */}
      <div className="px-5 pt-3 sm:pt-5 pb-4 border-b border-[#23303E] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3.5 min-w-0">
          <img
            src="/pwa-192x192.png"
            alt=""
            width={48}
            height={48}
            className="w-12 h-12 rounded-xl border border-[#23303E] bg-[#0B1117] shrink-0 object-cover"
          />
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-[#F3C669]">
              {isFirstVisit ? 'Install on Your Phone' : 'Install App'}
            </p>
            <h2
              id="pwa-install-modal-title"
              className="font-display text-lg font-semibold text-[#F8FAFC] leading-tight truncate"
            >
              Add LinguaForge ILR
            </h2>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close install prompt"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#192533] transition-colors shrink-0"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Body */}
      <div data-testid="pwa-install-dialog" className="flex-1 overflow-y-auto p-5 space-y-4">
        <p className="text-sm text-[#CBD5E1] leading-relaxed">
          Install LinguaForge ILR on your home screen for full-screen practice, one-tap launch, and offline vocabulary
          review.
        </p>

        {isNative ? (
          <ul className="space-y-2 rounded-xl border border-[#23303E] bg-[#0B1117] p-4">
            <li className="flex items-start gap-2.5 text-xs sm:text-sm text-[#CBD5E1]">
              <Check className="w-4 h-4 text-[#D99B26] shrink-0 mt-0.5" />
              <span>Full-screen app view without browser bars</span>
            </li>
            <li className="flex items-start gap-2.5 text-xs sm:text-sm text-[#CBD5E1]">
              <Check className="w-4 h-4 text-[#D99B26] shrink-0 mt-0.5" />
              <span>Instant launch directly from your home screen</span>
            </li>
            <li className="flex items-start gap-2.5 text-xs sm:text-sm text-[#CBD5E1]">
              <Check className="w-4 h-4 text-[#D99B26] shrink-0 mt-0.5" />
              <span>Local vocab cards and dictionary work offline</span>
            </li>
          </ul>
        ) : isIOSGuide ? (
          <div className="space-y-3">
            <ol className="space-y-3 rounded-xl border border-[#23303E] bg-[#0B1117] p-4 text-xs sm:text-sm text-[#E2E8F0]">
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-lg border border-[#D99B26]/40 bg-[#D99B26]/12 text-[#F3C669] font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <span className="leading-relaxed">
                  Tap the{' '}
                  <span className="inline-flex items-center gap-1 font-semibold text-[#F8FAFC]">
                    <Share className="w-3.5 h-3.5 text-[#7DD3FC]" aria-hidden="true" />
                    Share
                  </span>{' '}
                  button in Safari&apos;s toolbar.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-lg border border-[#D99B26]/40 bg-[#D99B26]/12 text-[#F3C669] font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <span className="leading-relaxed">
                  Scroll down and tap{' '}
                  <span className="inline-flex items-center gap-1 font-semibold text-[#F8FAFC]">
                    <PlusSquare className="w-3.5 h-3.5 text-[#7DD3FC]" aria-hidden="true" />
                    Add to Home Screen
                  </span>
                  .
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-lg border border-[#D99B26]/40 bg-[#D99B26]/12 text-[#F3C669] font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <span className="leading-relaxed">
                  Tap <strong className="text-[#F8FAFC]">Add</strong> in the top corner to install.
                </span>
              </li>
            </ol>

            {installMode === 'ios_other' && (
              <p className="rounded-lg border border-[#D99B26]/35 bg-[#D99B26]/10 px-3 py-2 text-xs text-[#F3C669] leading-relaxed">
                Tip: If you don&apos;t see <strong>Add to Home Screen</strong> in this browser, open this link in{' '}
                <strong>Safari</strong> first.
              </p>
            )}
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              After installing, tap <strong className="text-[#E6EDF3]">Permissions</strong> inside the app to allow
              Microphone, AI voice audio, and review notifications in one tap.
            </p>
          </div>
        ) : (
          <ol className="space-y-3 rounded-xl border border-[#23303E] bg-[#0B1117] p-4 text-xs sm:text-sm text-[#E2E8F0]">
            <li className="flex items-start gap-3">
              <span className="w-6 h-6 rounded-lg border border-[#D99B26]/40 bg-[#D99B26]/12 text-[#F3C669] font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                1
              </span>
              <span className="leading-relaxed">
                Tap your browser&apos;s{' '}
                <span className="inline-flex items-center gap-0.5 font-semibold text-[#F8FAFC]">
                  <MoreVertical className="w-3.5 h-3.5 text-[#7DD3FC]" aria-hidden="true" />
                  menu
                </span>{' '}
                button in the corner.
              </span>
            </li>
            <li className="flex items-start gap-3">
              <span className="w-6 h-6 rounded-lg border border-[#D99B26]/40 bg-[#D99B26]/12 text-[#F3C669] font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                2
              </span>
              <span className="leading-relaxed">
                Select <strong className="text-[#F8FAFC]">Install app</strong> or{' '}
                <strong className="text-[#F8FAFC]">Add to Home screen</strong>.
              </span>
            </li>
          </ol>
        )}

        <p className="text-[11px] text-[#7D8FA3]">You can also install anytime from the top bar or Mission Settings.</p>
      </div>

      {/* Footer Actions */}
      <div className="px-5 pt-4 pb-safe-4 sm:py-4 border-t border-[#23303E] bg-[#0D141C] flex flex-col sm:flex-row gap-2.5 shrink-0">
        {isNative ? (
          <>
            <button
              type="button"
              data-testid="pwa-install-confirm-btn"
              disabled={installing}
              onClick={() => void handleNativeInstall()}
              className="flex-1 inline-flex items-center justify-center gap-2 min-h-[52px] px-4 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] disabled:opacity-60 transition-colors"
            >
              <Download className="w-4 h-4 shrink-0" />
              <span>{installing ? 'Installing…' : 'Install App'}</span>
            </button>
            <button
              type="button"
              data-testid="pwa-install-dismiss-btn"
              onClick={onClose}
              className="min-h-[44px] px-4 rounded-xl border border-[#23303E] bg-[#111922] text-sm font-medium text-[#CBD5E1] hover:text-white hover:border-[#35495E] transition-colors"
            >
              Not now
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              data-testid="pwa-install-dismiss-btn"
              onClick={onClose}
              className="flex-1 min-h-[52px] px-4 rounded-xl bg-[#D99B26] text-[#0B1117] text-sm font-semibold hover:bg-[#E5AE42] transition-colors"
            >
              Got it
            </button>
            {onOpenPermissions && (
              <button
                type="button"
                onClick={onOpenPermissions}
                className="min-h-[44px] px-4 rounded-xl border border-[#23303E] bg-[#111922] text-xs font-medium text-[#7DD3FC] hover:text-white hover:border-[#7DD3FC]/50 transition-colors whitespace-nowrap"
              >
                Device Permissions
              </button>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
};

export const PWAInstallButton: React.FC<{compact?: boolean}> = ({compact = false}) => {
  const {isInstallable, isInstalled, isIOS, isMobile, installMode, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        data-testid={compact ? 'pwa-install-btn-compact' : 'pwa-install-btn'}
        onClick={() => void install()}
        className={`flex items-center justify-center gap-1.5 rounded-lg border border-[#D99B26]/40 bg-[#D99B26]/12 text-[#F3C669] hover:bg-[#D99B26]/20 transition-colors whitespace-nowrap shrink-0 min-h-[44px] ${
          compact ? 'px-2.5 py-1.5 text-xs font-semibold' : 'w-full px-4 py-2 text-sm font-medium'
        }`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{compact ? 'Install' : 'Install App'}</span>
      </button>
    );
  }

  if (isIOS || isMobile) {
    return (
      <>
        <button
          type="button"
          data-testid={compact ? 'pwa-install-btn-compact' : 'pwa-install-btn'}
          onClick={() => setShowGuide(true)}
          aria-label="Install LinguaForge ILR on your phone"
          className={`flex items-center justify-center gap-1.5 rounded-lg border border-[#D99B26]/40 bg-[#D99B26]/12 text-[#F3C669] hover:bg-[#D99B26]/20 transition-colors whitespace-nowrap shrink-0 min-h-[44px] ${
            compact ? 'px-2.5 py-1.5 text-xs font-semibold' : 'w-full px-4 py-2 text-sm font-medium'
          }`}
        >
          <Smartphone className="w-4 h-4 shrink-0" />
          <span>{compact ? 'Install' : isIOS ? 'Install on iOS' : 'Install App'}</span>
        </button>

        <PWAInstallDialog
          open={showGuide}
          installMode={installMode}
          onInstall={install}
          onClose={() => setShowGuide(false)}
        />
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    // Under the mobile header (not over the sticky bottom CTAs) and click-through, so it never blocks a tap.
    <div
      role="status"
      className="pointer-events-none fixed top-[calc(64px+var(--safe-top)+var(--header-extra-top))] md:top-auto md:bottom-5 left-4 z-50 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-[#1B1710] px-3.5 py-2 text-xs font-medium text-amber-300 shadow-lg"
    >
      <WifiOff className="w-4 h-4 shrink-0" />
      <span>Offline Mode — Local Vocab &amp; cached drills active</span>
    </div>
  );
};
