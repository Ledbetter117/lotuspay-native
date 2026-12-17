/**
 * Exact fixed-point currency and rational arithmetic (ZERO IEEE-754 float money math).
 * All currency inputs are parsed strictly from strings into exact integer cents (BigInt),
 * and every rate × duration or FLSA regular-rate multiplication uses exact integer rationals
 * with explicit ROUND_HALF_UP quantization once per final component amount.
 */

const PLAIN_DECIMAL_RE = /^\+?(\d+)(?:\.(\d+))?$/;
const SIGNED_DECIMAL_RE = /^([+-])?(\d+)(?:\.(\d+))?$/;

/**
 * Exact integer rational rounding (ROUND_HALF_UP away from zero).
 */
export function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) {
    throw new RangeError('Division by zero in exact rational arithmetic');
  }
  const neg = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = absNum / absDen;
  const remainder = absNum % absDen;
  const rounded = remainder * 2n >= absDen ? quotient + 1n : quotient;
  return neg ? -rounded : rounded;
}

/**
 * Parse a non-negative plain decimal dollar string (up to 2 fractional digits) into exact cents.
 * Rejects floats, NaN, Infinity, scientific notation, negatives, and excess precision.
 */
export function parseDollarsToCents(raw: string): bigint {
  if (typeof raw !== 'string') {
    throw new TypeError('Dollar amount must be a decimal string');
  }
  const trimmed = raw.trim();
  const match = PLAIN_DECIMAL_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid non-negative dollar string: "${raw}"`);
  }
  const whole = match[1]!;
  const frac = match[2] ?? '';
  if (frac.length > 2) {
    throw new RangeError(`Dollar string exceeds 2 decimal places: "${raw}"`);
  }
  if (whole.length > 9) {
    throw new RangeError(`Dollar string exceeds safe bound: "${raw}"`);
  }
  const paddedFrac = frac.padEnd(2, '0');
  return BigInt(whole) * 100n + BigInt(paddedFrac);
}

/**
 * Parse a signed plain decimal dollar string (for paycheck inputs or adjustments) into exact cents.
 */
export function parseSignedDollarsToCents(raw: string): bigint {
  if (typeof raw !== 'string') {
    throw new TypeError('Dollar amount must be a decimal string');
  }
  const trimmed = raw.trim();
  const match = SIGNED_DECIMAL_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid dollar string: "${raw}"`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = match[2]!;
  const frac = match[3] ?? '';
  if (frac.length > 2) {
    throw new RangeError(`Dollar string exceeds 2 decimal places: "${raw}"`);
  }
  if (whole.length > 9) {
    throw new RangeError(`Dollar string exceeds safe bound: "${raw}"`);
  }
  const paddedFrac = frac.padEnd(2, '0');
  const cents = BigInt(whole) * 100n + BigInt(paddedFrac);
  return sign * cents;
}

/**
 * Parse hours string (e.g. "4", "4.5", "12.50") to exact integer minutes (ROUND_HALF_UP).
 */
export function parseHoursToMinutes(raw: string): bigint {
  const trimmed = raw.trim();
  const match = PLAIN_DECIMAL_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid hours string: "${raw}"`);
  }
  const wholeStr = match[1]!;
  if (wholeStr.length > 6) {
    throw new RangeError(`Hours string exceeds safe bound: "${raw}"`);
  }
  const whole = BigInt(wholeStr);
  const frac = match[2] ?? '';
  if (frac.length > 4) {
    throw new RangeError(`Hours string exceeds 4 decimal places: "${raw}"`);
  }
  const scale = 10n ** BigInt(frac.length);
  const scaledHours = whole * scale + BigInt(frac || '0');
  return roundHalfUpDiv(scaledHours * 60n, scale);
}

/**
 * Parse a multiplier string like "1.5" or "2.0" into basis points (10000n = 1.0000x).
 */
export function parseMultiplierToBps(raw: string): bigint {
  const trimmed = raw.trim();
  const match = PLAIN_DECIMAL_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(`Invalid multiplier string: "${raw}"`);
  }
  const whole = BigInt(match[1]!);
  const frac = match[2] ?? '';
  if (frac.length > 4) {
    throw new RangeError(`Multiplier exceeds 4 decimal places: "${raw}"`);
  }
  if (match[1]!.length > 3) {
    throw new RangeError(`Multiplier exceeds safe bound: "${raw}"`);
  }
  const padded = frac.padEnd(4, '0');
  const bps = whole * 10000n + BigInt(padded);
  if (bps < 10000n) {
    throw new RangeError(`Multiplier must be >= 1.0x (got "${raw}")`);
  }
  return bps;
}

/**
 * Exact (rateCentsPerHour * minutes) / 60 rounded once with ROUND_HALF_UP to integer cents.
 */
export function rateMinutesToCents(rateCentsPerHour: bigint, minutes: bigint): bigint {
  return roundHalfUpDiv(rateCentsPerHour * minutes, 60n);
}

/**
 * Exact incremental multiplier premium:
 * If multiplierBps = 15000n (1.5x total), incremental extra over base is (15000 - 10000) / 10000 = 0.5x base.
 */
export function multiplierExtraToCents(
  baseRateCentsPerHour: bigint,
  multiplierBps: bigint,
  minutes: bigint
): bigint {
  const extraBps = multiplierBps - 10000n;
  if (extraBps <= 0n || minutes <= 0n) return 0n;
  return roundHalfUpDiv(baseRateCentsPerHour * extraBps * minutes, 60n * 10000n);
}

/**
 * Exact FLSA 29 CFR 778.207 overtime half-time premium (or custom bonus ratio):
 * otPremiumCents = roundHalfUp((straightTimeCents * otMinutes * bonusNum) / (totalPaidMinutes * bonusDen))
 * Standard 1.5x overtime => bonusNum = 1n, bonusDen = 2n (0.5x on top of 1.0x straight time).
 * California 2.0x double-time => bonusNum = 1n, bonusDen = 1n (1.0x on top of 1.0x straight time).
 */
export function computeWeightedOtPremiumCents(
  straightTimeCents: bigint,
  totalPaidMinutes: bigint,
  otMinutes: bigint,
  bonusNumerator = 1n,
  bonusDenominator = 2n
): { regularRateCentsPerHour: bigint; otPremiumCents: bigint } {
  if (totalPaidMinutes <= 0n || otMinutes <= 0n || straightTimeCents <= 0n) {
    return { regularRateCentsPerHour: 0n, otPremiumCents: 0n };
  }
  const regularRateCentsPerHour = roundHalfUpDiv(straightTimeCents * 60n, totalPaidMinutes);
  const otPremiumCents = roundHalfUpDiv(
    straightTimeCents * otMinutes * bonusNumerator,
    totalPaidMinutes * bonusDenominator
  );
  return { regularRateCentsPerHour, otPremiumCents };
}

/**
 * Sanitizes human-typed currency strings from UI inputs (strips optional leading/trailing spaces,
 * optional currency symbol '$', and valid thousands commas like "1,494.75" or "-$1,200.50")
 * before passing to strict decimal parsing. Strict schema imports bypass this sanitizer.
 */
export function sanitizeCurrencyInput(raw: string): string {
  const trimmed = raw.trim();
  // Allow optional ASCII +/- or Unicode minus (−, U+2212) and optional $, then either
  // properly grouped US thousands / plain digits with optional decimal, or leading-dot fraction (.50 / $.50).
  // Rejects European-decimal or mistyped commas ("40,50", "1,2,3") by returning trimmed unchanged.
  const m = /^(?:([+\-\u2212])\s*\$?|\$\s*([+\-\u2212])?)?\s*(?:(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d*))?|\.(\d+))$/.exec(
    trimmed
  );
  if (!m) return trimmed;
  const rawSign = m[1] ?? m[2] ?? '';
  const sign = rawSign === '\u2212' ? '-' : rawSign;
  if (m[5] !== undefined) {
    return `${sign}0.${m[5]}`;
  }
  const whole = m[3]!.replace(/,/g, '');
  const frac = m[4];
  return frac !== undefined && frac.length > 0 ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}

/**
 * Apply basis points percentage (e.g., 765 bps = 7.65%) to cents, ROUND_HALF_UP.
 */
export function applyBpsToCents(amountCents: bigint, bps: number): bigint {
  if (!Number.isFinite(bps) || bps <= 0 || amountCents <= 0n) return 0n;
  return roundHalfUpDiv(amountCents * BigInt(Math.round(bps)), 10000n);
}

/**
 * Format integer cents cleanly as USD string (e.g., "$1,494.75", "−$8.00", "+$12.50").
 */
export function formatCents(cents: bigint, options?: { showPlus?: boolean; asciiMinus?: boolean }): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const dollars = abs / 100n;
  const rem = (abs % 100n).toString().padStart(2, '0');
  const dollarStr = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const sign = neg ? (options?.asciiMinus ? '-' : '−') : options?.showPlus && abs > 0n ? '+' : '';
  return `${sign}$${dollarStr}.${rem}`;
}

/**
 * Format integer cents as plain decimal string for inputs/JSON (e.g., "40.00").
 */
export function centsToPlainDecimal(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const dollars = abs / 100n;
  const rem = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${dollars}.${rem}`;
}

/**
 * Format integer minutes cleanly as hours string (e.g., 750n -> "12.5", 720n -> "12", 45n -> "0.75").
 */
export function formatMinutesAsHours(minutes: bigint): string {
  const neg = minutes < 0n;
  const abs = neg ? -minutes : minutes;
  const hundredths = roundHalfUpDiv(abs * 100n, 60n);
  const whole = hundredths / 100n;
  const frac = (hundredths % 100n).toString().padStart(2, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}
