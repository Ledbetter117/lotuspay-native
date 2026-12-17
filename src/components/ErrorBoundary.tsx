import React from 'react';
import {
  buildSafeDiagnosticSummary,
  copyTextToClipboard,
  sanitizeDiagnosticError,
  type DiagnosticErrorCode,
} from '../storage/diagnostics';
import { exportRawRescueBackup, forceResetLocalStorage } from '../storage/store';
import { LotusLogo } from './LotusArt';

interface ErrorBoundaryState {
  hasError: boolean;
  errorCode: DiagnosticErrorCode;
  safeMessage: string;
  confirmReset: boolean;
  rescueStatus: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      errorCode: 'RENDER_ERROR',
      safeMessage: '',
      confirmReset: false,
      rescueStatus: '',
    };
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    const safe = sanitizeDiagnosticError(error);
    return {
      hasError: true,
      errorCode: safe.code,
      safeMessage: safe.displayText,
    };
  }

  handleRescueExport = async () => {
    const ok = await exportRawRescueBackup();
    this.setState({
      rescueStatus: ok
        ? 'Raw rescue backup downloaded to your device.'
        : 'No stored local record was found to export.',
    });
  };

  handleCopyDiagnostics = async () => {
    const text = buildSafeDiagnosticSummary({ errorCode: this.state.errorCode });
    const ok = await copyTextToClipboard(text);
    this.setState({
      rescueStatus: ok
        ? 'Copied zero-PII diagnostic summary to clipboard.'
        : 'Please screenshot this box when reporting the issue.',
    });
  };

  handleHardReset = async () => {
    await forceResetLocalStorage();
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center p-6 text-center">
          <div className="lotus-card w-full p-6">
            <div className="mb-3 flex justify-center">
              <LotusLogo size={48} />
            </div>
            <h1 className="font-display text-xl font-bold">LotusPay paused safely</h1>
            <p className="mt-2 text-sm" style={{ color: 'var(--lotus-ink-muted)' }}>
              Your pay data stays stored locally on this device. Export a raw rescue backup first if
              reloading repeats this screen.
            </p>
            <p
              className="mt-3 rounded-xl p-3 text-left font-mono text-xs break-words"
              style={{ backgroundColor: 'var(--lotus-surface-muted)' }}
              data-testid="error-boundary-safe-detail"
            >
              {this.state.safeMessage}
            </p>
            {this.state.rescueStatus && (
              <p className="mt-2 text-xs font-semibold" style={{ color: 'var(--lotus-success)' }}>
                {this.state.rescueStatus}
              </p>
            )}
            <div className="mt-5 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="lotus-btn-primary w-full px-4 py-2.5 text-sm"
              >
                Reload LotusPay
              </button>
              <button
                type="button"
                onClick={() => void this.handleRescueExport()}
                className="lotus-btn-secondary w-full px-4 py-2.5 text-xs"
              >
                Export Raw Rescue Backup (JSON)
              </button>
              <button
                type="button"
                onClick={() => void this.handleCopyDiagnostics()}
                className="lotus-btn-secondary w-full px-4 py-2.5 text-xs"
              >
                Copy Support Diagnostics (No Pay Data)
              </button>
              {!this.state.confirmReset ? (
                <button
                  type="button"
                  onClick={() => this.setState({ confirmReset: true })}
                  className="lotus-btn-secondary w-full px-4 py-2.5 text-xs"
                  style={{ color: 'var(--lotus-danger)' }}
                >
                  Reset Local Data &amp; Reload
                </button>
              ) : (
                <div
                  className="rounded-xl border p-3 text-xs"
                  style={{
                    backgroundColor: 'var(--lotus-danger-bg)',
                    borderColor: 'var(--lotus-danger)',
                  }}
                >
                  <p className="font-semibold" style={{ color: 'var(--lotus-danger)' }}>
                    Clear local storage and restart fresh? Export a rescue backup first!
                  </p>
                  <div className="mt-2 flex justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => this.setState({ confirmReset: false })}
                      className="lotus-btn-secondary px-3 py-1.5 text-xs"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void this.handleHardReset()}
                      className="touch-target rounded-xl px-4 py-1.5 text-xs font-bold text-white"
                      style={{ backgroundColor: '#B91C1C' }}
                    >
                      Confirm Reset
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
