import React, { useMemo, useRef, useState } from 'react';
import { Check, Copy, QrCode, Send, X } from 'lucide-react';
import { copyTextToClipboard } from '../storage/diagnostics';
import { buildQrSvgPath, encodeQrMatrix, LOTUSPAY_INSTALL_URL } from '../utils/qr';
import { useDialogFocusTrap } from './useDialogFocusTrap';

export const INSTALL_GUIDE_STORAGE_KEY = 'lotuspay_home_guide_seen_v1';

export function readInstallGuideDismissed(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(INSTALL_GUIDE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function persistInstallGuideDismissed(): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(INSTALL_GUIDE_STORAGE_KEY, '1');
    }
  } catch {
    // Ignore storage restriction in private browsing
  }
}

export function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') return false;
  const mediaStandalone = Boolean(window.matchMedia?.('(display-mode: standalone)').matches);
  const iosStandalone = Boolean((window.navigator as { standalone?: boolean } | undefined)?.standalone);
  return mediaStandalone || iosStandalone;
}

export function isMobileOrIosBrowser(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  return (navigator.maxTouchPoints ?? 0) > 0 && window.innerWidth <= 820;
}

export function hasInstallQueryParam(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('install') === '1';
  } catch {
    return false;
  }
}

export function clearInstallQueryParam(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.has('install')) {
      url.searchParams.delete('install');
      const next = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(null, '', next);
    }
  } catch {
    // Ignore history replace errors
  }
}

/** Inline SVG of Apple's iOS Safari Share icon (square with upward arrow). */
export const AppleShareIconSvg: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M12 3v12" />
    <path d="m7.5 7.5 4.5-4.5 4.5 4.5" />
    <path d="M6 11H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-1" />
  </svg>
);

/** Inline SVG of Apple's iOS Safari "Add to Home Screen" icon (plus inside rounded square). */
export const AppleAddHomeIconSvg: React.FC<{ className?: string }> = ({ className = 'h-4 w-4' }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
    <path d="M12 8v8" />
    <path d="M8 12h8" />
  </svg>
);

export const LotusInstallQrSvg: React.FC<{ sizePx?: number }> = ({ sizePx = 216 }) => {
  const { viewBoxSize, pathData } = useMemo(() => {
    const matrix = encodeQrMatrix(LOTUSPAY_INSTALL_URL);
    return buildQrSvgPath(matrix, 4);
  }, []);

  return (
    <div
      className="mx-auto inline-flex items-center justify-center rounded-2xl border-2 p-2 shadow-xs"
      style={{
        backgroundColor: '#FFFFFF',
        borderColor: 'var(--lotus-border)',
      }}
    >
      <svg
        viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
        width={sizePx}
        height={sizePx}
        shapeRendering="crispEdges"
        role="img"
        aria-label={`QR code to open LotusPay on iPhone Safari: ${LOTUSPAY_INSTALL_URL}`}
        data-testid="share-app-qr-svg"
        className="block h-auto max-w-full"
      >
        <rect width={viewBoxSize} height={viewBoxSize} fill="#FFFFFF" rx="2" />
        <path d={pathData} fill="#140D1B" />
      </svg>
    </div>
  );
};

const InstallStepsList: React.FC<{ compact?: boolean }> = ({ compact = false }) => (
  <ol className={compact ? 'space-y-1.5 text-xs leading-snug' : 'space-y-2.5 text-xs leading-relaxed'}>
    <li className={`lotus-card-muted flex items-start gap-2.5 ${compact ? 'px-3 py-2' : 'p-3'}`}>
      <span
        className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold"
        style={{ backgroundColor: 'var(--lotus-primary)', color: 'var(--lotus-on-primary)' }}
      >
        1
      </span>
      <p className="min-w-0 flex-1" style={{ color: 'var(--lotus-ink)' }}>
        Tap the <strong>Share</strong> button{' '}
        <span
          className="mx-0.5 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 align-middle font-semibold"
          style={{
            backgroundColor: 'var(--lotus-surface)',
            borderColor: 'var(--lotus-border)',
            color: 'var(--lotus-primary)',
          }}
        >
          <AppleShareIconSvg className="h-3.5 w-3.5" />
          Share
        </span>{' '}
        in Safari&apos;s bar.
      </p>
    </li>
    <li className={`lotus-card-muted flex items-start gap-2.5 ${compact ? 'px-3 py-2' : 'p-3'}`}>
      <span
        className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold"
        style={{ backgroundColor: 'var(--lotus-primary)', color: 'var(--lotus-on-primary)' }}
      >
        2
      </span>
      <p className="min-w-0 flex-1" style={{ color: 'var(--lotus-ink)' }}>
        Tap{' '}
        <span
          className="ml-0.5 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 align-middle font-semibold"
          style={{
            backgroundColor: 'var(--lotus-surface)',
            borderColor: 'var(--lotus-border)',
            color: 'var(--lotus-primary)',
          }}
        >
          <AppleAddHomeIconSvg className="h-3.5 w-3.5" />
          Add to Home Screen
        </span>
        , then tap <strong>Add</strong>.
      </p>
    </li>
    <li className={`lotus-card-muted flex items-start gap-2.5 ${compact ? 'px-3 py-2' : 'p-3'}`}>
      <span
        className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-extrabold"
        style={{ backgroundColor: 'var(--lotus-primary)', color: 'var(--lotus-on-primary)' }}
      >
        3
      </span>
      <p className="min-w-0 flex-1" style={{ color: 'var(--lotus-ink)' }}>
        Open <strong>LotusPay</strong> from your Home Screen — works offline on shift, zero
        account, stays 100% on your phone.
      </p>
    </li>
  </ol>
);

export interface InstallGuideBannerProps {
  onDismiss: () => void;
  onOpenShareModal: () => void;
}

export const InstallGuideBanner: React.FC<InstallGuideBannerProps> = ({
  onDismiss,
  onOpenShareModal,
}) => (
  <section
    aria-label="Save LotusPay to your iPhone"
    data-testid="install-guide-banner"
    className="lotus-card mb-4 space-y-3 p-4"
  >
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0 flex-1">
        <h2 className="font-display text-sm font-bold sm:text-base">
          Save LotusPay to Your iPhone (No App Store Needed)
        </h2>
        <p className="mt-0.5 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
          Takes 15 seconds in iPhone Safari and keeps your shifts safely on your phone.
        </p>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        data-testid="install-guide-banner-dismiss-btn"
        aria-label="Dismiss iPhone install guide"
        className="lotus-btn-secondary touch-target inline-flex shrink-0 items-center justify-center px-3 text-xs"
      >
        Got it
      </button>
    </div>

    <InstallStepsList compact />

    <div className="flex items-center justify-start pt-0.5">
      <button
        type="button"
        onClick={onOpenShareModal}
        data-testid="install-banner-share-btn"
        className="touch-target inline-flex items-center gap-1.5 rounded-xl px-2 py-1 text-xs font-semibold underline underline-offset-2"
        style={{ color: 'var(--lotus-primary)' }}
      >
        <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
        Show QR code for another nurse
      </button>
    </div>
  </section>
);

export interface InstallGuideModalProps {
  onClose: () => void;
}

export const InstallGuideModal: React.FC<InstallGuideModalProps> = ({ onClose }) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const primaryBtnRef = useRef<HTMLButtonElement | null>(null);
  useDialogFocusTrap(dialogRef, primaryBtnRef, onClose);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="install-guide-modal-title"
      data-testid="install-guide-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="lotus-card max-h-[90vh] w-full max-w-md space-y-4 overflow-y-auto p-5 sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="install-guide-modal-title" className="font-display text-lg font-bold">
              Save LotusPay to Your iPhone (No App Store Needed)
            </h2>
            <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
              Add LotusPay to your Home Screen in 3 quick taps so it opens full-screen like a native
              app and works offline anywhere in the hospital.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close install guide"
            className="lotus-btn-secondary touch-target inline-flex shrink-0 items-center justify-center px-2.5"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <InstallStepsList />

        <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:justify-end">
          <button
            ref={primaryBtnRef}
            type="button"
            onClick={onClose}
            data-testid="install-guide-dismiss-btn"
            className="lotus-btn-primary w-full px-5 py-2.5 text-xs sm:w-auto"
          >
            Got it — use in browser now
          </button>
        </div>
      </div>
    </div>
  );
};

export interface ShareAppModalProps {
  onClose: () => void;
}

export const ShareAppModal: React.FC<ShareAppModalProps> = ({ onClose }) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  useDialogFocusTrap(dialogRef, closeBtnRef, onClose);

  const [shareFeedback, setShareFeedback] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);

  const handleCopyLink = async () => {
    const ok = await copyTextToClipboard(LOTUSPAY_INSTALL_URL);
    setCopied(ok);
    setShareFeedback(
      ok
        ? 'Copied app link — paste it into any text or message.'
        : `App link: ${LOTUSPAY_INSTALL_URL}`
    );
  };

  const handleNativeShare = async () => {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    if (nav && typeof nav.share === 'function') {
      try {
        await nav.share({
          title: 'LotusPay — Nurse Shift Pay Planner',
          text: 'Free offline iPhone shift-pay & overtime planner for nurses (no account needed):',
          url: LOTUSPAY_INSTALL_URL,
        });
        setShareFeedback('Opened share sheet.');
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }
    await handleCopyLink();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-app-modal-title"
      data-testid="share-app-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="lotus-card max-h-[90vh] w-full max-w-md space-y-4 overflow-y-auto p-5 text-center sm:p-6"
      >
        <div className="flex items-start justify-between gap-3 text-left">
          <div>
            <h2 id="share-app-modal-title" className="font-display text-lg font-bold">
              Share LotusPay With Another Nurse
            </h2>
            <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
              Have them point their iPhone Camera at this code — opens straight in Safari with a
              2-tap Home Screen save.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close Share LotusPay dialog"
            data-testid="share-app-close-btn"
            className="lotus-btn-secondary touch-target inline-flex shrink-0 items-center justify-center px-2.5"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="py-1">
          <LotusInstallQrSvg sizePx={220} />
          <p
            className="mt-2 font-mono text-[11px] break-all"
            style={{ color: 'var(--lotus-ink-muted)' }}
          >
            ledbetter117.github.io/lotuspay-native
          </p>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => void handleNativeShare()}
            data-testid="share-modal-native-btn"
            className="lotus-btn-primary inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs"
          >
            <Send className="h-4 w-4 shrink-0" aria-hidden="true" />
            Send Link (AirDrop / Text)
          </button>
          <button
            type="button"
            onClick={() => void handleCopyLink()}
            data-testid="share-modal-copy-btn"
            className="lotus-btn-secondary inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs"
          >
            {copied ? (
              <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            {copied ? 'Copied Link' : 'Copy App Link'}
          </button>
        </div>

        {shareFeedback && (
          <p
            role="status"
            aria-live="polite"
            data-testid="share-modal-feedback"
            className="text-xs font-semibold"
            style={{ color: 'var(--lotus-success)' }}
          >
            {shareFeedback}
          </p>
        )}

        <p
          className="rounded-xl p-2.5 text-xs leading-relaxed"
          style={{
            backgroundColor: 'var(--lotus-surface-muted)',
            color: 'var(--lotus-ink-muted)',
          }}
        >
          Shares only the blank app link — never your shifts, hospitals, or pay rates. Works
          offline even in Airplane Mode.
        </p>
      </div>
    </div>
  );
};
