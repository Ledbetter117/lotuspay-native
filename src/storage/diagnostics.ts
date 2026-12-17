import type { AppStateData } from '../engine';

export const LOTUSPAY_APP_VERSION = '1.1.0';

export type OfflineCacheStatus = 'ready' | 'caching' | 'unavailable';

export type DiagnosticErrorCode =
  | 'RENDER_ERROR'
  | 'TYPE_ERROR'
  | 'RANGE_ERROR'
  | 'SYNTAX_ERROR'
  | 'STORAGE_ERROR'
  | 'VALIDATION_ERROR'
  | 'CALCULATION_ERROR'
  | 'UNKNOWN_ERROR';

export interface DiagnosticSummaryInput {
  state?: AppStateData | null;
  storageMode?: 'indexeddb' | 'localstorage' | 'memory';
  isOnline?: boolean;
  swReady?: boolean;
  swStatus?: OfflineCacheStatus;
  readOnlyRecovery?: boolean;
  errorCode?: DiagnosticErrorCode;
  errorMessage?: string;
}

/**
 * Classifies any runtime error into a closed allowlisted code (LP-30).
 * Never emits arbitrary substrings, hospital/job names, pay rates, dates, or IDs.
 */
export function classifyDiagnosticError(errorOrMessage: unknown): DiagnosticErrorCode {
  const errName = errorOrMessage instanceof Error ? errorOrMessage.name : '';
  const raw =
    errorOrMessage instanceof Error
      ? `${errorOrMessage.name}: ${errorOrMessage.message}`
      : typeof errorOrMessage === 'string'
        ? errorOrMessage
        : '';

  if (errName === 'TypeError' || /\bTypeError\b/i.test(raw)) return 'TYPE_ERROR';
  if (errName === 'RangeError' || /\bRangeError\b/i.test(raw)) return 'RANGE_ERROR';
  if (errName === 'SyntaxError' || /\bSyntaxError\b/i.test(raw)) return 'SYNTAX_ERROR';
  if (/QuotaExceeded|IndexedDB|localStorage|storage/i.test(raw)) return 'STORAGE_ERROR';
  if (/ZodError|schema|validation|duplicate|invalid/i.test(raw)) return 'VALIDATION_ERROR';
  if (/BigInt|overflow|divide|calculat/i.test(raw)) return 'CALCULATION_ERROR';
  if (/render|component|react/i.test(raw)) return 'RENDER_ERROR';
  return 'UNKNOWN_ERROR';
}

/**
 * Aggressive PII scrubber for any internal-only text normalization (LP-30):
 * strips quoted strings, dollar figures, dates (ISO/US), SSNs, decimal numbers/rates, and >=4-digit IDs.
 */
export function scrubPiiFromErrorText(raw: string): string {
  return raw
    .replace(/["'“”‘’][^"'“”‘’]*["'“”‘’]/g, '[redacted]')
    .replace(/\$[\d,.]+/g, '$[redacted]')
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, '[date]')
    .replace(/\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/g, '[date]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[id]')
    .replace(/\b\d+\.\d+\b/g, '[num]')
    .replace(/\b\d{4,}\b/g, '[id]');
}

/**
 * Produces a strictly closed-vocabulary error summary safe for both screen display and clipboard export.
 * Zero raw characters from error.message are ever echoed.
 */
export function sanitizeDiagnosticError(errorOrMessage: unknown): {
  code: DiagnosticErrorCode;
  displayText: string;
  hadDollarAmount: boolean;
} {
  const code = classifyDiagnosticError(errorOrMessage);
  const raw =
    errorOrMessage instanceof Error
      ? errorOrMessage.message
      : typeof errorOrMessage === 'string'
        ? errorOrMessage
        : '';
  const hadDollarAmount = /\$[\d,.]+/.test(raw);
  const displayText = hadDollarAmount
    ? `Error code: ${code} (details redacted for privacy; $[redacted] stripped)`
    : `Error code: ${code} (runtime details redacted for privacy)`;
  return { code, displayText, hadDollarAmount };
}

/**
 * Generates a strictly sanitized, zero-PII diagnostic summary that nurses can safely paste
 * into a text message or GitHub issue when asking for help.
 * NEVER includes employer/hospital names, pay rates, shift dates/notes, IDs, or dollar amounts.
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

  const cacheStatusLabel =
    input.swStatus === 'ready'
      ? 'Offline-ready'
      : input.swStatus === 'caching'
        ? 'Caching'
        : input.swStatus === 'unavailable'
          ? 'Unavailable'
          : input.swReady
            ? 'Offline-ready'
            : 'Unavailable';

  const lines = [
    `LotusPay Diagnostics (zero personal/pay data)`,
    `- App version: v${LOTUSPAY_APP_VERSION}`,
    `- Platform: ${platform} (${isStandalone ? 'Home Screen App' : 'Browser tab'}, ${viewport})`,
    `- Theme: ${input.state?.theme ?? 'unknown'}`,
    `- Default state: ${input.state?.defaultState ?? 'unknown'}`,
    `- Storage: ${input.storageMode ?? 'unknown'}${input.readOnlyRecovery ? ' (read-only recovery)' : ''}`,
    `- Network / Offline cache: ${input.isOnline === false ? 'Offline' : 'Online'} / ${cacheStatusLabel}`,
    `- Counts only: ${input.state?.jobs.length ?? 0} jobs, ${input.state?.shifts.length ?? 0} shifts, ${input.state?.paychecks.length ?? 0} saved checks`,
    `- Net estimator enabled: ${input.state?.netProfile.enabled ? 'yes' : 'no'}`,
  ];

  if (input.errorCode) {
    lines.push(`- Error code: ${input.errorCode} (runtime details redacted for privacy)`);
  } else if (input.errorMessage) {
    const safe = sanitizeDiagnosticError(input.errorMessage);
    lines.push(`- ${safe.displayText}`);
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
