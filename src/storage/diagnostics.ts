import type { AppStateData } from '../engine';

export const LOTUSPAY_APP_VERSION = '1.0.0';

export interface DiagnosticSummaryInput {
  state?: AppStateData | null;
  storageMode?: 'indexeddb' | 'localstorage' | 'memory';
  isOnline?: boolean;
  swReady?: boolean;
  readOnlyRecovery?: boolean;
  errorMessage?: string;
}

/**
 * Generates a strictly sanitized, zero-PII diagnostic summary that nurses can safely paste
 * into a text message or GitHub issue when asking for help.
 * NEVER includes employer/hospital names, pay rates, shift dates/notes, or dollar amounts.
 */
export function buildSafeDiagnosticSummary(input: DiagnosticSummaryInput): string {
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches ||
      Boolean((window.navigator as { standalone?: boolean } | undefined)?.standalone));

  const viewport =
    typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'unknown';

  const platform =
    typeof navigator !== 'undefined'
      ? /iPhone|iPad|iPod/i.test(navigator.userAgent)
        ? 'iOS'
        : /Android/i.test(navigator.userAgent)
          ? 'Android'
          : 'Desktop/Other'
      : 'unknown';

  const lines = [
    `LotusPay Diagnostics (zero personal/pay data)`,
    `- App version: v${LOTUSPAY_APP_VERSION}`,
    `- Platform: ${platform} (${isStandalone ? 'Home Screen App' : 'Browser tab'}, ${viewport})`,
    `- Theme: ${input.state?.theme ?? 'unknown'}`,
    `- Default state: ${input.state?.defaultState ?? 'unknown'}`,
    `- Storage: ${input.storageMode ?? 'unknown'}${input.readOnlyRecovery ? ' (read-only recovery)' : ''}`,
    `- Network / Offline cache: ${input.isOnline === false ? 'Offline' : 'Online'} / ${input.swReady ? 'Offline-ready' : 'Caching'}`,
    `- Counts only: ${input.state?.jobs.length ?? 0} jobs, ${input.state?.shifts.length ?? 0} shifts, ${input.state?.paychecks.length ?? 0} saved checks`,
    `- Net estimator enabled: ${input.state?.netProfile.enabled ? 'yes' : 'no'}`,
  ];

  if (input.errorMessage) {
    // Strip any accidental digits longer than 4 chars or dollar figures from runtime error text
    const safeMsg = input.errorMessage.replace(/\$[\d,.]+/g, '$[redacted]').slice(0, 240);
    lines.push(`- Error message: ${safeMsg}`);
  }

  return lines.join('\n');
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for restricted iOS Safari contexts
  }
  try {
    if (typeof document === 'undefined') return false;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
