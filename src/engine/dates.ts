import type { Job, PayPeriodWindow, Shift } from './types';

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const YM_RE = /^(\d{4})-(\d{2})$/;
const HHMM_RE = /^(\d{2}):(\d{2})$/;

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const SHORT_DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export interface CivilDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

export const MIN_PAYROLL_YEAR = 1900;
export const MAX_PAYROLL_YEAR = 2200;
// Internal civil-date arithmetic margin (±2 yrs) ensures midnight rollovers, workweek lookbacks,
// and ±45d payday probes around 1900-01-01 and 2200-12-31 never throw RangeError (P1-BLK-1).
const MIN_INTERNAL_YEAR = MIN_PAYROLL_YEAR - 2;
const MAX_INTERNAL_YEAR = MAX_PAYROLL_YEAR + 2;

export function isWithinPayrollYearRange(ymd: string): boolean {
  try {
    const { year } = parseDateYmd(ymd);
    return year >= MIN_PAYROLL_YEAR && year <= MAX_PAYROLL_YEAR;
  } catch {
    return false;
  }
}

export function parseDateYmd(ymd: string): CivilDate {
  const match = YMD_RE.exec(ymd.trim());
  if (!match) {
    throw new RangeError(`Invalid YYYY-MM-DD date: "${ymd}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_INTERNAL_YEAR || year > MAX_INTERNAL_YEAR) {
    throw new RangeError(
      `Date year out of supported payroll range (${MIN_PAYROLL_YEAR}–${MAX_PAYROLL_YEAR}): "${ymd}"`
    );
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new RangeError(`Non-existent calendar date: "${ymd}"`);
  }
  return { year, month, day };
}

export function formatCivilDate(d: CivilDate): string {
  const y = String(d.year).padStart(4, '0');
  const m = String(d.month).padStart(2, '0');
  const day = String(d.day).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function ymdToDayNum(ymd: string): number {
  const { year, month, day } = parseDateYmd(ymd);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

export function dayNumToYmd(dayNum: number): string {
  const dt = new Date(dayNum * 86_400_000);
  return formatCivilDate({
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  });
}

export function addDays(ymd: string, deltaDays: number): string {
  return dayNumToYmd(ymdToDayNum(ymd) + deltaDays);
}

export function diffDays(startYmd: string, endYmd: string): number {
  return ymdToDayNum(endYmd) - ymdToDayNum(startYmd);
}

/** 0 = Sunday .. 6 = Saturday */
export function dayOfWeek(ymd: string): number {
  const { year, month, day } = parseDateYmd(ymd);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

export function parseTimeToMinutes(hhmm: string, allow2400 = false): number {
  const match = HHMM_RE.exec(hhmm.trim());
  if (!match) {
    throw new RangeError(`Invalid HH:MM time: "${hhmm}"`);
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (allow2400 && hours === 24 && minutes === 0) {
    return 1440;
  }
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    throw new RangeError(`Out-of-range HH:MM time: "${hhmm}"`);
  }
  return hours * 60 + minutes;
}

export function formatMinutesOfDay(minOfDay: number): string {
  const normalized = ((minOfDay % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatClock12h(hhmm: string): string {
  const total = parseTimeToMinutes(hhmm, true);
  if (total === 1440 || total === 0) return '12:00 AM';
  const h24 = Math.floor(total / 60);
  const m = total % 60;
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

/**
 * Wall-clock elapsed minutes (before DST adjustment).
 * When endTime <= startTime, the shift crosses midnight into the next calendar day.
 */
export function computeWallElapsedMinutes(startTime: string, endTime: string): number {
  const startMin = parseTimeToMinutes(startTime, false);
  const endMin = parseTimeToMinutes(endTime, true);
  if (endMin <= startMin) {
    return 1440 - startMin + endMin;
  }
  return endMin - startMin;
}

export function validateTimedBreaks(shift: Pick<Shift, 'startTime' | 'endTime' | 'dstAdjustmentMinutes' | 'unpaidBreakMinutes' | 'timedBreaks'>): string | undefined {
  if (shift.timedBreaks === undefined) return;
  let elapsed: number;
  try {
    elapsed = Math.max(0, computeWallElapsedMinutes(shift.startTime, shift.endTime) + (shift.dstAdjustmentMinutes ?? 0));
  } catch {
    return 'Enter valid shift start and end times before adding timed breaks.';
  }
  let previousEnd = 0;
  let total = 0;
  for (const { offsetMinutes, minutes } of [...shift.timedBreaks].sort((a, b) => a.offsetMinutes - b.offsetMinutes)) {
    if (!Number.isInteger(offsetMinutes) || !Number.isInteger(minutes) || minutes < 1 || offsetMinutes < previousEnd || offsetMinutes + minutes > elapsed) {
      return 'Each timed break must fit inside this shift and must not overlap another break.';
    }
    previousEnd = offsetMinutes + minutes;
    total += minutes;
  }
  if (total !== shift.unpaidBreakMinutes) return 'Timed breaks must add up to the total unpaid break minutes.';
}

export function getWorkweekRange(
  ymd: string,
  workweekStartDay: number
): { startDate: string; endDate: string } {
  const dow = dayOfWeek(ymd);
  const startDow = ((workweekStartDay % 7) + 7) % 7;
  const delta = (dow - startDow + 7) % 7;
  const startDate = addDays(ymd, -delta);
  const endDate = addDays(startDate, 6);
  return { startDate, endDate };
}

export function getAlignedPeriodRange(
  ymd: string,
  anchorDate: string,
  lengthDays: number
): { startDate: string; endDate: string } {
  const anchorNum = ymdToDayNum(anchorDate);
  const targetNum = ymdToDayNum(ymd);
  const offset = targetNum - anchorNum;
  const periodIdx = Math.floor(offset / lengthDays);
  const startNum = anchorNum + periodIdx * lengthDays;
  return {
    startDate: dayNumToYmd(startNum),
    endDate: dayNumToYmd(startNum + lengthDays - 1),
  };
}

export function getPayPeriodForDate(job: Job, ymd: string): PayPeriodWindow {
  const offset = Math.max(0, Math.round(job.paydayOffsetDays));
  if (job.payPeriodCadence === 'weekly') {
    const { startDate, endDate } = getAlignedPeriodRange(ymd, job.payPeriodAnchorDate, 7);
    return { startDate, endDate, paydayDate: addDays(endDate, offset) };
  }
  if (job.payPeriodCadence === 'biweekly') {
    const { startDate, endDate } = getAlignedPeriodRange(ymd, job.payPeriodAnchorDate, 14);
    return { startDate, endDate, paydayDate: addDays(endDate, offset) };
  }
  const { year, month, day } = parseDateYmd(ymd);
  const lastDay = daysInMonth(year, month);
  if (job.payPeriodCadence === 'semimonthly') {
    if (day <= 15) {
      const startDate = formatCivilDate({ year, month, day: 1 });
      const endDate = formatCivilDate({ year, month, day: 15 });
      return { startDate, endDate, paydayDate: addDays(endDate, offset) };
    }
    const startDate = formatCivilDate({ year, month, day: 16 });
    const endDate = formatCivilDate({ year, month, day: lastDay });
    return { startDate, endDate, paydayDate: addDays(endDate, offset) };
  }
  // monthly
  const startDate = formatCivilDate({ year, month, day: 1 });
  const endDate = formatCivilDate({ year, month, day: lastDay });
  return { startDate, endDate, paydayDate: addDays(endDate, offset) };
}

export function getMonthRange(yearMonth: string): {
  year: number;
  month: number;
  startDate: string;
  endDate: string;
  label: string;
} {
  const match = YM_RE.exec(yearMonth.trim());
  if (!match) {
    throw new RangeError(`Invalid YYYY-MM month: "${yearMonth}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < MIN_INTERNAL_YEAR || year > MAX_INTERNAL_YEAR) {
    throw new RangeError(
      `Month year out of supported payroll range (${MIN_PAYROLL_YEAR}–${MAX_PAYROLL_YEAR}): "${yearMonth}"`
    );
  }
  if (month < 1 || month > 12) {
    throw new RangeError(`Invalid month number in "${yearMonth}"`);
  }
  const last = daysInMonth(year, month);
  return {
    year,
    month,
    startDate: formatCivilDate({ year, month, day: 1 }),
    endDate: formatCivilDate({ year, month, day: last }),
    label: `${MONTH_NAMES[month - 1]} ${year}`,
  };
}

export function shiftYearMonth(yearMonth: string, deltaMonths: number): string {
  const { year, month } = getMonthRange(yearMonth);
  const totalMonths = year * 12 + (month - 1) + deltaMonths;
  const newYear = Math.floor(totalMonths / 12);
  const newMonth = (totalMonths % 12) + 1;
  return `${String(newYear).padStart(4, '0')}-${String(newMonth).padStart(2, '0')}`;
}

/**
 * Returns every pay period for `job` whose paydayDate falls inside `yearMonth` ("Paid in [Month]").
 */
export function getPayPeriodsPaidInMonth(job: Job, yearMonth: string): PayPeriodWindow[] {
  const { startDate: monthStart, endDate: monthEnd } = getMonthRange(yearMonth);
  const probeStart = addDays(monthStart, -Math.max(45, job.paydayOffsetDays + 35));
  const probeEndNum = ymdToDayNum(addDays(monthEnd, 7));
  const seen = new Set<string>();
  const periods: PayPeriodWindow[] = [];

  let cursor = probeStart;
  while (ymdToDayNum(cursor) <= probeEndNum) {
    const p = getPayPeriodForDate(job, cursor);
    const key = `${p.startDate}|${p.endDate}`;
    if (!seen.has(key)) {
      seen.add(key);
      if (p.paydayDate >= monthStart && p.paydayDate <= monthEnd) {
        periods.push(p);
      }
    }
    cursor = addDays(p.endDate, 1);
  }
  periods.sort((a, b) => a.paydayDate.localeCompare(b.paydayDate));
  return periods;
}

export function formatDateShort(ymd: string): string {
  const { month, day } = parseDateYmd(ymd);
  const dow = dayOfWeek(ymd);
  return `${SHORT_DAY_NAMES[dow]}, ${SHORT_MONTH_NAMES[month - 1]} ${day}`;
}

export function formatDateRange(startYmd: string, endYmd: string): string {
  const s = parseDateYmd(startYmd);
  const e = parseDateYmd(endYmd);
  if (s.year === e.year && s.month === e.month) {
    return `${SHORT_MONTH_NAMES[s.month - 1]} ${s.day}–${e.day}, ${s.year}`;
  }
  if (s.year === e.year) {
    return `${SHORT_MONTH_NAMES[s.month - 1]} ${s.day} – ${SHORT_MONTH_NAMES[e.month - 1]} ${e.day}, ${s.year}`;
  }
  return `${SHORT_MONTH_NAMES[s.month - 1]} ${s.day}, ${s.year} – ${SHORT_MONTH_NAMES[e.month - 1]} ${e.day}, ${e.year}`;
}
