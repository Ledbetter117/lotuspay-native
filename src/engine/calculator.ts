import {
  addDays,
  computeWallElapsedMinutes,
  dayOfWeek,
  formatClock12h,
  formatDateRange,
  formatDateShort,
  getAlignedPeriodRange,
  getMonthRange,
  getPayPeriodForDate,
  getPayPeriodsPaidInMonth,
  getWorkweekRange,
  parseTimeToMinutes,
  validateTimedBreaks,
  ymdToDayNum,
} from './dates';
import {
  formatCents,
  formatMinutesAsHours,
  multiplierExtraToCents,
  rateMinutesToCents,
  roundHalfUpDiv,
} from './money';
import { estimateJobNetPay } from './net';
import type {
  Job,
  JobPeriodSummary,
  NetProfile,
  OverlapWarning,
  PayComponentLine,
  PayPeriodWindow,
  PayRule,
  PeriodSummary,
  Shift,
  ShiftCalculation,
  ShiftTag,
  ViewBasis,
} from './types';

export function normalizeTagKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '_');
}

interface TimelineMinute {
  date: string; // YYYY-MM-DD
  dow: number; // 0..6
  minuteOfDay: number; // 0..1439
}

const WEEK_MINUTES = 7 * 1440; // 10,080 minutes per week
const HOURLY_DENOMINATOR = 60n * 10000n; // minute-based rate × multiplier basis points, in cents
const MAX_OVERLAP_WARNINGS = 50;

/**
 * Builds the exact worked minute-by-minute calendar timeline for a shift,
 * faithfully handling midnight rollover and optional explicit DST adjustment.
 */
function buildShiftTimeline(shift: Shift): TimelineMinute[] {
  const startMin = parseTimeToMinutes(shift.startTime, false);
  const wallElapsed = computeWallElapsedMinutes(shift.startTime, shift.endTime);
  const dstAdj = shift.dstAdjustmentMinutes ?? 0;

  const baseDate = shift.date;
  const nextDate = addDays(baseDate, 1);
  const baseDow = dayOfWeek(baseDate);
  const nextDow = dayOfWeek(nextDate);

  const rawMinutes: TimelineMinute[] = [];
  for (let offset = 0; offset < wallElapsed; offset++) {
    const abs = startMin + offset;
    const isNextDay = abs >= 1440;
    rawMinutes.push({
      date: isNextDay ? nextDate : baseDate,
      dow: isNextDay ? nextDow : baseDow,
      minuteOfDay: abs % 1440,
    });
  }

  if (dstAdj === 0) {
    return rawMinutes;
  }

  if (dstAdj < 0) {
    const toRemove = Math.min(-dstAdj, rawMinutes.length);
    const skipIndices = new Set<number>();
    for (let i = 0; i < rawMinutes.length && skipIndices.size < toRemove; i++) {
      const m = rawMinutes[i]!.minuteOfDay;
      if (m >= 120 && m < 180) {
        skipIndices.add(i);
      }
    }
    for (let i = rawMinutes.length - 1; i >= 0 && skipIndices.size < toRemove; i--) {
      skipIndices.add(i);
    }
    return rawMinutes.filter((_, idx) => !skipIndices.has(idx));
  }

  // Fall-back repeats 01:00..01:59 chronologically right after the last 01:xx minute
  const toAdd = dstAdj;
  const extra: TimelineMinute[] = [];
  let insertAfterIdx = rawMinutes.length - 1;
  for (let i = 0; i < rawMinutes.length && extra.length < toAdd; i++) {
    const item = rawMinutes[i]!;
    if (item.minuteOfDay >= 60 && item.minuteOfDay < 120) {
      extra.push({ ...item });
      insertAfterIdx = i;
    }
  }
  while (extra.length < toAdd && rawMinutes.length > 0) {
    extra.push({ ...rawMinutes[rawMinutes.length - 1]! });
  }
  return [
    ...rawMinutes.slice(0, insertAfterIdx + 1),
    ...extra,
    ...rawMinutes.slice(insertAfterIdx + 1),
  ];
}

function minuteMatchesTimeWindow(tm: TimelineMinute, rule: PayRule): boolean {
  // Continuous multi-day weekly span (e.g., Fri 19:00 -> Mon 07:00 = 60 continuous hours!)
  if (rule.spanStartDay !== undefined && rule.spanEndDay !== undefined) {
    const weekMin = tm.dow * 1440 + tm.minuteOfDay;
    const spanStart = (rule.spanStartDay * 1440 + (rule.windowStartMin ?? 0)) % WEEK_MINUTES;
    const spanEnd = (rule.spanEndDay * 1440 + (rule.windowEndMin ?? 1440)) % WEEK_MINUTES;
    if (spanStart === spanEnd) {
      return true;
    }
    if (spanStart < spanEnd) {
      return weekMin >= spanStart && weekMin < spanEnd;
    }
    // Wraps Sunday 00:00 boundary (e.g., Fri 19:00 [8340] -> Mon 07:00 [1860])
    return weekMin >= spanStart || weekMin < spanEnd;
  }

  if (rule.daysOfWeek !== undefined) {
    if (!rule.daysOfWeek.includes(tm.dow)) {
      return false;
    }
  }
  if (rule.windowStartMin !== undefined && rule.windowEndMin !== undefined) {
    const s = rule.windowStartMin;
    const e = rule.windowEndMin;
    if (s === e) {
      return true; // full 24h window
    }
    if (s < e) {
      return tm.minuteOfDay >= s && tm.minuteOfDay < e;
    }
    // Wraps midnight, e.g. 19:00 (1140) .. 07:00 (420)
    return tm.minuteOfDay >= s || tm.minuteOfDay < e;
  }
  return true;
}

function minuteMatchesHoliday(tm: TimelineMinute, rule: PayRule): boolean {
  if (!rule.holidayDates || rule.holidayDates.length === 0) {
    return false;
  }
  if (!rule.holidayDates.includes(tm.date)) {
    return false;
  }
  if (rule.windowStartMin !== undefined && rule.windowEndMin !== undefined) {
    return minuteMatchesTimeWindow(tm, { ...rule, daysOfWeek: undefined, spanStartDay: undefined, spanEndDay: undefined });
  }
  return true;
}

function findBaseRateForDate(job: Job, ymd: string): bigint | null {
  if (job.rateHistory.length === 0) {
    return null;
  }
  const sorted = [...job.rateHistory].sort((a, b) =>
    a.effectiveDate.localeCompare(b.effectiveDate)
  );
  let chosen: bigint | null = null;
  for (const entry of sorted) {
    if (entry.effectiveDate <= ymd) {
      chosen = entry.baseRateCents;
    } else {
      break;
    }
  }
  return chosen;
}

/**
 * Resolves the effective hourly base rate (in exact cents) for a job on a given civil date.
 */
export function getBaseRateForDate(job: Job, ymd: string): bigint {
  return findBaseRateForDate(job, ymd) ?? 0n;
}

interface RuleEvaluationCandidate {
  rule: PayRule;
  line: PayComponentLine;
  includeInRegularRate: boolean;
  isFlatBonus: boolean;
}

function formatMultiplierBps(bps: bigint): string {
  const whole = bps / 10000n;
  const frac = (bps % 10000n).toString().padStart(4, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Builds a single shared boolean mask of unpaid-break minutes across the shift timeline.
 * In 'non_window_first' mode, prioritizes placing break minutes onto minutes with the FEWEST
 * active exact-overlap differentials (stack count 0 first, then 1, etc.) so all-day Weekend/Holiday
 * rules don't collapse Evening/Night break priority AND adjacent windows never exceed paidMinutes.
 */
function buildUnpaidBreakMask(
  elapsed: number,
  clampedBreak: number,
  policy: Job['breakWindowPolicy'],
  windowStackCount: number[]
): boolean[] {
  const isBreak = new Array<boolean>(elapsed).fill(false);
  if (clampedBreak <= 0 || elapsed <= 0) return isBreak;

  if (policy === 'midpoint') {
    const breakStart = Math.floor((elapsed - clampedBreak) / 2);
    const breakEnd = breakStart + clampedBreak;
    for (let i = breakStart; i < breakEnd && i < elapsed; i++) {
      isBreak[i] = true;
    }
    return isBreak;
  }

  // Group timeline indices by their active differential stack count (0, 1, 2, ...)
  const byStack = new Map<number, number[]>();
  for (let i = 0; i < elapsed; i++) {
    const sc = windowStackCount[i] ?? 0;
    const bucket = byStack.get(sc) ?? [];
    bucket.push(i);
    byStack.set(sc, bucket);
  }
  const levels = [...byStack.keys()].sort((a, b) => a - b);

  let remaining = clampedBreak;
  for (const level of levels) {
    if (remaining <= 0) break;
    const indices = byStack.get(level)!;
    const take = Math.min(remaining, indices.length);
    const start = Math.floor((indices.length - take) / 2);
    for (let k = start; k < start + take; k++) {
      isBreak[indices[k]!] = true;
    }
    remaining -= take;
  }

  return isBreak;
}

function formatRuleWindowSummary(rule: PayRule): string {
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const fmt = (m: number, isEnd: boolean) => {
    if (isEnd && m === 1440) return '24:00';
    const h = Math.floor((m % 1440) / 60);
    const min = m % 60;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  };

  if (rule.spanStartDay !== undefined && rule.spanEndDay !== undefined) {
    return `${names[rule.spanStartDay]} ${fmt(rule.windowStartMin ?? 0, false)}–${names[rule.spanEndDay]} ${fmt(rule.windowEndMin ?? 1440, true)}`;
  }

  const parts: string[] = [];
  if (rule.daysOfWeek && rule.daysOfWeek.length > 0 && rule.daysOfWeek.length < 7) {
    parts.push(rule.daysOfWeek.map((d) => names[d]).join('/'));
  }
  if (rule.windowStartMin !== undefined && rule.windowEndMin !== undefined) {
    parts.push(`${fmt(rule.windowStartMin, false)}–${fmt(rule.windowEndMin, true)}`);
  }
  return parts.length > 0 ? parts.join(' ') : 'all hours';
}

function isRuleActiveOnDate(rule: PayRule, ymd: string): boolean {
  if (!rule.effectiveDate) return true;
  return rule.effectiveDate <= ymd;
}

/**
 * Deduplicates case-insensitive duplicate shift tags so duplicate tags NEVER double-pay (TKT-004).
 */
function deduplicateShiftTags(tags: ShiftTag[]): ShiftTag[] {
  const merged = new Map<string, ShiftTag>();
  for (const t of tags) {
    const key = normalizeTagKey(t.tagKey);
    if (!key) continue;
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, { tagKey: key, label: t.label.trim() || t.tagKey, minutes: t.minutes });
    } else {
      // If either tag covers full shift (undefined), keep full shift; otherwise take max minutes
      const nextMins =
        prev.minutes === undefined || t.minutes === undefined
          ? undefined
          : Math.max(prev.minutes, t.minutes);
      merged.set(key, { ...prev, minutes: nextMins });
    }
  }
  return [...merged.values()];
}

export interface InternalShiftCalcResult {
  calc: ShiftCalculation;
  regularRateHourlyEligibleCents: bigint;
  hourlyEligibleNumerator: bigint;
  regularRateFlatBonusCents: bigint;
  hasNonBaseEligibleDiff: boolean;
  breakTimeNeeded?: boolean;
  tagTimeNeeded?: boolean;
  baseRateNeeded?: boolean;
  uncertainRegularRate?: boolean;
  uncertainPartialTagRegularRate?: boolean;
  firstMinuteOfDay: number;
  days?: ShiftDay[];
}

interface ShiftDay extends InternalShiftCalcResult {
  minPaid: bigint;
  maxPaid: bigint;
}

/**
 * Calculates one shift against ONLY its own job's pay rules (strict rule isolation).
 */
export function calculateShiftDetail(shift: Shift, job: Job): InternalShiftCalcResult {
  const timingError = validateTimedBreaks(shift);
  if (timingError) throw new RangeError(timingError);
  if (shift.status === 'cancelled') {
    return {
      calc: {
        shiftId: shift.id,
        jobId: shift.jobId,
        date: shift.date,
        status: shift.status,
        elapsedMinutes: 0n,
        unpaidBreakMinutes: 0n,
        paidMinutes: 0n,
        baseRateCents: getBaseRateForDate(job, shift.date),
        grossBeforeOtCents: 0n,
        incomplete: false,
        missingRuleTags: [],
        components: [],
      },
      regularRateHourlyEligibleCents: 0n,
      hourlyEligibleNumerator: 0n,
      regularRateFlatBonusCents: 0n,
      hasNonBaseEligibleDiff: false,
      firstMinuteOfDay: 0,
    };
  }

  const timeline = buildShiftTimeline(shift);
  const elapsedMinutes = BigInt(timeline.length);
  const clampedBreak = Math.min(Math.max(0, Math.round(shift.unpaidBreakMinutes)), timeline.length);
  const unpaidBreakMinutes = BigInt(clampedBreak);
  const paidMinutes = elapsedMinutes - unpaidBreakMinutes;
  const endDate = timeline.at(-1)?.date ?? shift.date;
  const firstRateOpt = findBaseRateForDate(job, shift.date);
  const secondRateOpt = endDate === shift.date ? firstRateOpt : findBaseRateForDate(job, endDate);
  const missingBaseFirst = firstRateOpt === null;
  const missingBaseSecond = secondRateOpt === null;
  const baseRateNeeded = missingBaseFirst || missingBaseSecond;
  const baseRateCents = firstRateOpt ?? 0n;
  const nextRate = secondRateOpt ?? 0n;

  const shiftLabel = `${formatDateShort(shift.date)} ${formatClock12h(shift.startTime)}–${formatClock12h(shift.endTime)}`;
  const breakDesc = clampedBreak > 0 ? ` (after ${clampedBreak}m unpaid break)` : '';

  const baseLine: PayComponentLine = {
    id: `${shift.id}:base`,
    ruleId: null,
    category: 'base',
    label: 'Base pay',
    minutes: paidMinutes,
    rateCentsPerHour: baseRateCents,
    amountCents: rateMinutesToCents(baseRateCents, paidMinutes),
    status: 'calculated',
    explanation: `${formatMinutesAsHours(paidMinutes)} hrs × ${formatCents(baseRateCents)}/hr on ${shiftLabel}${breakDesc}.`,
    shiftIds: [shift.id],
  };

  const candidates: RuleEvaluationCandidate[] = [];
  const activeRules = job.payRules.filter((r) => isRuleActiveOnDate(r, endDate));

  // Pre-evaluate window match flags keyed by PayRule object reference (immune to duplicate rule.id!)
  const windowRuleFlags = new Map<PayRule, boolean[]>();
  const windowStackCount = new Array<number>(timeline.length).fill(0);
  const exactOverlapRules: PayRule[] = [];

  for (const rule of activeRules) {
    if (rule.kind === 'time_window' || rule.kind === 'holiday_date') {
      const flags = timeline.map((tm) => isRuleActiveOnDate(rule, tm.date) &&
        (rule.kind === 'time_window' ? minuteMatchesTimeWindow(tm, rule) : minuteMatchesHoliday(tm, rule)));
      windowRuleFlags.set(rule, flags);
      if ((rule.windowMode ?? 'exact_overlap') === 'exact_overlap') {
        exactOverlapRules.push(rule);
        for (let i = 0; i < flags.length; i++) {
          if (flags[i]) windowStackCount[i] = (windowStackCount[i] ?? 0) + 1;
        }
      }
    }
  }

  const sharedBreakMask = shift.timedBreaks
    ? new Array<boolean>(timeline.length).fill(false)
    : buildUnpaidBreakMask(timeline.length, clampedBreak, job.breakWindowPolicy, windowStackCount);
  for (const interval of shift.timedBreaks ?? []) {
    sharedBreakMask.fill(true, interval.offsetMinutes, interval.offsetMinutes + interval.minutes);
  }
  const proportional = !shift.timedBreaks && job.breakWindowPolicy === 'proportional';
  const midnightIndex = timeline.findIndex(tm => tm.date !== shift.date);
  const firstLength = midnightIndex < 0 ? timeline.length : midnightIndex;
  const firstMinuteDay1 = timeline.find(tm => tm.date === shift.date)?.minuteOfDay ?? 0;
  const firstMinuteDay2 = midnightIndex >= 0 ? (timeline[midnightIndex]?.minuteOfDay ?? 0) : 0;

  // Disjoint exact-overlap cohort apportionment for proportional break policy guarantees
  // every rule's paid minutes stay within each calendar day's paid capacity (even with overlapping windows).
  const proportionalAdjustedByRule = new Map<PayRule, bigint>();
  const proportionalFirstByRule = new Map<PayRule, bigint>();
  let firstPaid: bigint;
  let minFirst: bigint;
  let maxFirst: bigint;
  const movable: number[] = [];

  if (proportional && timeline.length > 0 && paidMinutes > 0n) {
    const elapsedBig = BigInt(timeline.length);
    interface PropCohort {
      ruleBits: boolean[];
      rawFirst: number;
      rawSecond: number;
      paid: bigint;
      first: bigint;
      minFirst: bigint;
      maxFirst: bigint;
    }
    const cohorts: PropCohort[] = [];
    const cohortByKey = new Map<string, PropCohort>();
    for (let i = 0; i < timeline.length; i++) {
      const ruleBits = exactOverlapRules.map(r => Boolean(windowRuleFlags.get(r)![i]));
      const key = ruleBits.map(b => (b ? '1' : '0')).join('');
      let cohort = cohortByKey.get(key);
      if (!cohort) {
        cohort = { ruleBits, rawFirst: 0, rawSecond: 0, paid: 0n, first: 0n, minFirst: 0n, maxFirst: 0n };
        cohortByKey.set(key, cohort);
        cohorts.push(cohort);
      }
      if (i < firstLength) cohort.rawFirst++;
      else cohort.rawSecond++;
    }
    const items = cohorts.map((cohort, idx) => {
      const raw = BigInt(cohort.rawFirst + cohort.rawSecond);
      const num = raw * paidMinutes;
      return { cohort, idx, floor: num / elapsedBig, rem: num % elapsedBig };
    });
    let assigned = items.reduce((acc, it) => acc + it.floor, 0n);
    const order = [...items].sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : a.idx - b.idx));
    for (const it of order) {
      if (assigned < paidMinutes) {
        it.floor += 1n;
        assigned += 1n;
      }
    }
    firstPaid = 0n;
    minFirst = 0n;
    maxFirst = 0n;
    for (const it of items) {
      const c = it.cohort;
      c.paid = it.floor;
      const rawFirstBig = BigInt(c.rawFirst);
      const rawSecondBig = BigInt(c.rawSecond);
      const rawTotal = rawFirstBig + rawSecondBig;
      c.minFirst = c.paid > rawSecondBig ? c.paid - rawSecondBig : 0n;
      c.maxFirst = c.paid < rawFirstBig ? c.paid : rawFirstBig;
      const nominal = rawTotal > 0n ? roundHalfUpDiv(rawFirstBig * c.paid, rawTotal) : 0n;
      c.first = nominal < c.minFirst ? c.minFirst : nominal > c.maxFirst ? c.maxFirst : nominal;
      firstPaid += c.first;
      minFirst += c.minFirst;
      maxFirst += c.maxFirst;
    }
    for (let rIdx = 0; rIdx < exactOverlapRules.length; rIdx++) {
      const rule = exactOverlapRules[rIdx]!;
      let totalRulePaid = 0n;
      let totalRuleFirst = 0n;
      for (const c of cohorts) {
        if (c.ruleBits[rIdx]) {
          totalRulePaid += c.paid;
          totalRuleFirst += c.first;
        }
      }
      proportionalAdjustedByRule.set(rule, totalRulePaid);
      proportionalFirstByRule.set(rule, totalRuleFirst);
    }
  } else {
    firstPaid = BigInt(sharedBreakMask.slice(0, firstLength).filter(unpaid => !unpaid).length);
    // A duration-only non-window-first break can move among minutes tied at its last occupied priority.
    if (!shift.timedBreaks && job.breakWindowPolicy === 'non_window_first' && clampedBreak > 0) {
      let level = -1;
      for (let i = 0; i < timeline.length; i++) if (sharedBreakMask[i]) level = Math.max(level, windowStackCount[i]!);
      if (windowStackCount.some((n, i) => n === level && !sharedBreakMask[i])) {
        for (let i = 0; i < timeline.length; i++) if (windowStackCount[i] === level) movable.push(i);
      }
    }
    const movableFirst = movable.filter(i => i < firstLength);
    const movablePaid = movable.filter(i => !sharedBreakMask[i]).length;
    const fixedFirst = firstPaid - BigInt(movableFirst.filter(i => !sharedBreakMask[i]).length);
    minFirst = fixedFirst + BigInt(Math.max(0, movablePaid - movable.length + movableFirst.length));
    maxFirst = fixedFirst + BigInt(Math.min(movableFirst.length, movablePaid));
  }
  const secondPaid = paidMinutes - firstPaid;

  const firstShare = (qualified: bigint, first: bigint, total: bigint): bigint =>
    total > 0n ? roundHalfUpDiv(qualified * first, total) : 0n;

  const getWindowQualMinutes = (rule: PayRule): bigint => {
    const flags = windowRuleFlags.get(rule)!;
    const elapsed = timeline.length;
    if (elapsed === 0 || paidMinutes <= 0n) return 0n;
    let rawMatches = 0;
    for (let i = 0; i < elapsed; i++) if (flags[i]) rawMatches++;
    if (rawMatches === 0) return 0n;

    const mode = rule.windowMode ?? 'exact_overlap';
    if (mode === 'majority_shift') {
      return rawMatches * 2 >= elapsed ? (isRuleActiveOnDate(rule, shift.date) ? paidMinutes : secondPaid) : 0n;
    }
    if (clampedBreak === 0) return BigInt(rawMatches);
    if (proportional) {
      const pre = proportionalAdjustedByRule.get(rule);
      if (pre !== undefined) return pre;
      return roundHalfUpDiv(BigInt(rawMatches) * paidMinutes, BigInt(elapsed));
    }
    let adjusted = 0;
    for (let i = 0; i < elapsed; i++) {
      if (sharedBreakMask[i]) continue;
      if (flags[i]) adjusted++;
    }
    return BigInt(adjusted);
  };

  // 1. Evaluate time_window and holiday_date rules
  for (const rule of activeRules) {
    if (rule.kind === 'time_window' || rule.kind === 'holiday_date') {
      const qualMins = getWindowQualMinutes(rule);
      const flags = windowRuleFlags.get(rule)!;
      const possiblyPaid = (rule.windowMode ?? 'exact_overlap') === 'exact_overlap' &&
        movable.some(i => flags[i]) && movable.some(i => !flags[i]);
      if (qualMins <= 0n && !possiblyPaid) continue;
      const mode = rule.windowMode ?? 'exact_overlap';

      let amount = 0n;
      let displayRate: bigint | null = null;
      let explanation = '';

      if (rule.multiplierBps !== undefined && rule.multiplierBps > 10000n) {
        amount = multiplierExtraToCents(baseRateCents, rule.multiplierBps, qualMins);
        const multStr = formatMultiplierBps(rule.multiplierBps);
        const exactExtraNum = baseRateCents * (rule.multiplierBps - 10000n);
        const isExactCentRate = exactExtraNum % 10000n === 0n;
        const extraRate = roundHalfUpDiv(exactExtraNum, 10000n);
        displayRate = isExactCentRate ? extraRate : null;
        explanation =
          rule.kind === 'holiday_date'
            ? `${formatMinutesAsHours(qualMins)} holiday hrs at ${multStr}× base (+${formatCents(extraRate)}/hr above base).`
            : `${formatMinutesAsHours(qualMins)} hrs in ${formatRuleWindowSummary(rule)} at ${multStr}× base (+${formatCents(extraRate)}/hr above base; ${mode === 'majority_shift' ? 'majority-shift rule' : 'exact minute overlap'}).`;
      } else if (rule.rateCentsPerHour !== undefined && rule.rateCentsPerHour > 0n) {
        amount = rateMinutesToCents(rule.rateCentsPerHour, qualMins);
        displayRate = rule.rateCentsPerHour;
        explanation =
          rule.kind === 'holiday_date'
            ? `${formatMinutesAsHours(qualMins)} holiday hrs × +${formatCents(rule.rateCentsPerHour)}/hr.`
            : `${formatMinutesAsHours(qualMins)} hrs in ${formatRuleWindowSummary(rule)} × +${formatCents(rule.rateCentsPerHour)}/hr (${mode === 'majority_shift' ? 'majority-shift rule' : 'exact minute overlap'}).`;
      }

      if ((rule.rateCentsPerHour ?? 0n) > 0n || (rule.multiplierBps ?? 0n) > 10000n) {
        candidates.push({
          rule,
          includeInRegularRate: rule.includeInRegularRate,
          isFlatBonus: false,
          line: {
            id: `${shift.id}:rule:${rule.id}`,
            ruleId: rule.id,
            category: rule.kind === 'holiday_date' ? 'holiday' : 'differential',
            label: rule.name,
            minutes: qualMins,
            rateCentsPerHour: displayRate,
            amountCents: amount,
            status: 'calculated',
            explanation,
            sourceNote: rule.sourceNote,
            shiftIds: [shift.id],
          },
        });
      }
    }
  }

  // 2. Evaluate deduplicated shift tags against ONLY this job's tag rules
  const dedupedTags = deduplicateShiftTags(shift.tags);
  const unsetLines: PayComponentLine[] = [];
  const missingRuleTags: string[] = [];

  for (const tag of dedupedTags) {
    const key = normalizeTagKey(tag.tagKey);
    if (!key) continue;

    const matchingRules = activeRules.filter(
      (r) =>
        (r.kind === 'tag_hourly' || r.kind === 'tag_multiplier' || r.kind === 'flat_shift') &&
        normalizeTagKey(r.tagKey ?? '') === key
    );

    if (matchingRules.length === 0) {
      const displayLabel = tag.label.trim() || tag.tagKey;
      if (!missingRuleTags.includes(displayLabel)) {
        missingRuleTags.push(displayLabel);
      }
      unsetLines.push({
        id: `${shift.id}:unset:${key}`,
        ruleId: null,
        category: 'unset_rule',
        label: `${displayLabel} — rule not set, not included`,
        minutes: tag.minutes !== undefined ? BigInt(Math.max(0, Math.round(tag.minutes))) : paidMinutes,
        rateCentsPerHour: null,
        amountCents: 0n,
        status: 'rule_not_set',
        explanation: `This shift is tagged "${displayLabel}", but ${job.name} does not have a "${displayLabel}" pay rule set yet. Rule not set, not included in the total.`,
        shiftIds: [shift.id],
      });
      continue;
    }

    const rawTagMins =
      tag.minutes !== undefined ? BigInt(Math.max(0, Math.round(tag.minutes))) : paidMinutes;
    const qualMins = rawTagMins > paidMinutes ? paidMinutes : rawTagMins;

    for (const rule of matchingRules) {
      if (rule.kind === 'tag_hourly' && rule.rateCentsPerHour !== undefined) {
        const amount = rateMinutesToCents(rule.rateCentsPerHour, qualMins);
        if (rule.rateCentsPerHour <= 0n || qualMins <= 0n) continue;
        candidates.push({
          rule,
          includeInRegularRate: rule.includeInRegularRate,
          isFlatBonus: false,
          line: {
            id: `${shift.id}:rule:${rule.id}`,
            ruleId: rule.id,
            category: key === 'flip' || key.includes('incentive') ? 'incentive' : 'tag',
            label: rule.name,
            minutes: qualMins,
            rateCentsPerHour: rule.rateCentsPerHour,
            amountCents: amount,
            status: 'calculated',
            explanation: `${formatMinutesAsHours(qualMins)} tagged hrs × +${formatCents(rule.rateCentsPerHour)}/hr (${rule.name}).`,
            sourceNote: rule.sourceNote,
            shiftIds: [shift.id],
          },
        });
      } else if (rule.kind === 'tag_multiplier' && rule.multiplierBps !== undefined) {
        const amount = multiplierExtraToCents(baseRateCents, rule.multiplierBps, qualMins);
        if (rule.multiplierBps <= 10000n || qualMins <= 0n) continue;
        const multStr = formatMultiplierBps(rule.multiplierBps);
        const exactExtraNum = baseRateCents * (rule.multiplierBps - 10000n);
        const isExactCentRate = exactExtraNum % 10000n === 0n;
        const totalRate = roundHalfUpDiv(baseRateCents * rule.multiplierBps, 10000n);
        const extraRate = roundHalfUpDiv(exactExtraNum, 10000n);
        candidates.push({
          rule,
          includeInRegularRate: rule.includeInRegularRate,
          isFlatBonus: false,
          line: {
            id: `${shift.id}:rule:${rule.id}`,
            ruleId: rule.id,
            category: 'incentive',
            label: rule.name,
            minutes: qualMins,
            rateCentsPerHour: isExactCentRate ? extraRate : null,
            amountCents: amount,
            status: 'calculated',
            explanation: `${formatMinutesAsHours(qualMins)} hrs at ${multStr}× base (${formatCents(totalRate)}/hr total = +${formatCents(extraRate)}/hr above ${formatCents(baseRateCents)}/hr base).`,
            sourceNote: rule.sourceNote,
            shiftIds: [shift.id],
          },
        });
      } else if (rule.kind === 'flat_shift' && rule.flatCents !== undefined) {
        if (rule.flatCents <= 0n) continue;
        candidates.push({
          rule,
          includeInRegularRate: rule.includeInRegularRate,
          isFlatBonus: true,
          line: {
            id: `${shift.id}:rule:${rule.id}`,
            ruleId: rule.id,
            category: 'incentive',
            label: rule.name,
            minutes: 0n, // Flat per-shift bonus (not hourly)
            rateCentsPerHour: null,
            amountCents: rule.flatCents,
            status: 'calculated',
            explanation: `Flat ${formatCents(rule.flatCents)} per shift for "${rule.name}".`,
            sourceNote: rule.sourceNote,
            shiftIds: [shift.id],
          },
        });
      }
    }
  }

  // Allocate the original shift's components once. Shift-wide majority, stacking and flat awards
  // are decided before projecting their cents into civil dates.
  const shares = new Map<PayRule, { minutes: bigint; cents: bigint; firstNumerator: bigint; fullNumerator: bigint }>();
  const uncertainRules = new Set<PayRule>();
  const uncertainTagRules = new Set<PayRule>();
  const partialViewUncertainTagRules = new Set<PayRule>();
  const combinedTimingRules = new Set<PayRule>();
  const windowMetricsAt = (index: number) => {
    let gross = 0n, eligible = 0n;
    const base = index < firstLength ? baseRateCents : nextRate;
    for (const rule of exactOverlapRules) {
      if (!windowRuleFlags.get(rule)![index]) continue;
      // A shift-level exclusion winner can change even if additive rates happen to match.
      if (rule.stacking === 'replace_lower_in_group') {
        const sig = 'exclusive:' +
          exactOverlapRules.filter(r => windowRuleFlags.get(r)![index]).map(r => r.id).join(',');
        return { gross: sig, eligible: sig };
      }
      const rate = rule.multiplierBps && rule.multiplierBps > 10000n
        ? base * (rule.multiplierBps - 10000n) : (rule.rateCentsPerHour ?? 0n) * 10000n;
      gross += rate;
      if (rule.includeInRegularRate) eligible += rate;
    }
    return { gross: `${gross}`, eligible: `${eligible}` };
  };
  const firstWindowMetrics = movable.length && exactOverlapRules.length ? windowMetricsAt(movable[0]!) : null;
  const windowGrossVaries = firstWindowMetrics !== null && movable.some(i => windowMetricsAt(i).gross !== firstWindowMetrics.gross);
  const windowEligibleVaries = firstWindowMetrics !== null && movable.some(i => windowMetricsAt(i).eligible !== firstWindowMetrics.eligible);
  for (const { rule, line, isFlatBonus } of candidates) {
    const effectiveFirst = isRuleActiveOnDate(rule, shift.date);
    const activePaid = effectiveFirst ? paidMinutes : secondPaid;
    let first = 0n;
    const flags = windowRuleFlags.get(rule);
    const isHourlyTag = rule.kind === 'tag_hourly' || rule.kind === 'tag_multiplier';
    if (flags && (rule.windowMode ?? 'exact_overlap') === 'exact_overlap') {
      first = proportional
        ? (proportionalFirstByRule.get(rule) ?? 0n)
        : BigInt(flags.slice(0, firstLength).filter((v, i) => v && !sharedBreakMask[i]).length);
      if (movable.some(i => flags[i]) && movable.some(i => !flags[i])) {
        if (windowGrossVaries) uncertainRules.add(rule);
        else if (windowEligibleVaries) combinedTimingRules.add(rule);
      }
    } else if (isHourlyTag && midnightIndex >= 0 && line.minutes > 0n && line.minutes < paidMinutes) {
      const lowTagFirst = line.minutes > secondPaid ? line.minutes - secondPaid : 0n;
      const highTagFirst = line.minutes < firstPaid ? line.minutes : firstPaid;
      first = highTagFirst;
      if (lowTagFirst < highTagFirst) {
        if (!effectiveFirst || (rule.kind === 'tag_multiplier' && baseRateCents !== nextRate)) {
          uncertainRules.add(rule);
          uncertainTagRules.add(rule);
        } else {
          partialViewUncertainTagRules.add(rule);
        }
      }
    } else if (effectiveFirst) {
      first = firstShare(line.minutes, firstPaid, paidMinutes);
    } else if (!isFlatBonus && line.minutes > activePaid) {
      line.minutes = activePaid;
    }
    const rest = line.minutes - first;
    let firstCents: bigint;
    let firstNumerator = 0n, fullNumerator = 0n;
    if (isFlatBonus) {
      if (activePaid === 0n && !effectiveFirst) {
        line.amountCents = 0n;
        firstCents = 0n;
      } else {
        firstCents = activePaid > 0n
          ? firstShare(line.amountCents, effectiveFirst ? firstPaid : 0n, activePaid)
          : line.amountCents;
      }
    } else if (rule.kind !== 'tag_hourly' && rule.multiplierBps !== undefined && rule.multiplierBps > 10000n) {
      const extra = rule.multiplierBps - 10000n;
      firstNumerator = baseRateCents * first * extra;
      fullNumerator = firstNumerator + nextRate * rest * extra;
      firstCents = roundHalfUpDiv(firstNumerator, HOURLY_DENOMINATOR);
      line.amountCents = roundHalfUpDiv(fullNumerator, HOURLY_DENOMINATOR);
      if (baseRateCents !== nextRate && rest > 0n) {
        line.rateCentsPerHour = null;
        line.explanation = `${formatMinutesAsHours(line.minutes)} qualifying hrs at ${formatMultiplierBps(rule.multiplierBps)}× the base rate effective on each date.`;
      }
      if (baseRateCents !== nextRate && minFirst !== maxFirst && !uncertainTagRules.has(rule)) uncertainRules.add(rule);
    } else {
      const rate = rule.rateCentsPerHour ?? 0n;
      firstNumerator = rate * first * 10000n;
      fullNumerator = rate * line.minutes * 10000n;
      firstCents = roundHalfUpDiv(firstNumerator, HOURLY_DENOMINATOR);
      line.amountCents = roundHalfUpDiv(fullNumerator, HOURLY_DENOMINATOR);
    }
    if (!effectiveFirst && minFirst !== maxFirst && !isFlatBonus && !uncertainTagRules.has(rule)) uncertainRules.add(rule);
    shares.set(rule, { minutes: first, cents: firstCents, firstNumerator, fullNumerator });
  }

  // 3. Resolve stacking vs. replace_lower_in_group exclusion groups
  const winners: RuleEvaluationCandidate[] = [];
  const exclusiveGroups = new Map<string, RuleEvaluationCandidate[]>();

  for (const cand of candidates) {
    const grp = cand.rule.exclusionGroup?.trim().toLowerCase() ?? '';
    if (cand.rule.stacking === 'replace_lower_in_group' && grp.length > 0) {
      const list = exclusiveGroups.get(grp) ?? [];
      list.push(cand);
      exclusiveGroups.set(grp, list);
    } else {
      winners.push(cand);
    }
  }

  for (const [, groupList] of exclusiveGroups) {
    groupList.sort((a, b) =>
      b.line.amountCents > a.line.amountCents ? 1 : b.line.amountCents < a.line.amountCents ? -1 : 0
    );
    const top = groupList[0]!;
    if (groupList.some(item => uncertainRules.has(item.rule))) uncertainRules.add(top.rule);
    if (groupList.some(item => uncertainTagRules.has(item.rule))) uncertainTagRules.add(top.rule);
    if (groupList.some(item => partialViewUncertainTagRules.has(item.rule))) partialViewUncertainTagRules.add(top.rule);
    if (groupList.length > 1) {
      const replacedNames = groupList
        .slice(1)
        .map((x) => `${x.rule.name} (${formatCents(x.line.amountCents)})`)
        .join(', ');
      top.line = {
        ...top.line,
        explanation: `${top.line.explanation} Applied instead of lower non-stacking rule: ${replacedNames}.`,
      };
    }
    winners.push(top);
  }

  const rateChanges = firstRateOpt !== secondRateOpt;
  const uncertainBase = rateChanges && minFirst !== maxFirst;
  const breakTimeNeeded = uncertainBase || winners.some(w => uncertainRules.has(w.rule) && !uncertainTagRules.has(w.rule));
  const tagTimeNeeded = winners.some(w => uncertainTagRules.has(w.rule));
  const uncertainRegularRate = uncertainBase ||
    winners.some(w => (uncertainRules.has(w.rule) || combinedTimingRules.has(w.rule)) && w.includeInRegularRate);
  const uncertainPartialTagRegularRate = winners.some(w => partialViewUncertainTagRules.has(w.rule) && w.includeInRegularRate);
  const known = winners.filter(w => !uncertainRules.has(w.rule));
  const firstBaseMinutes = missingBaseFirst ? 0n : (uncertainBase ? minFirst : firstPaid);
  const secondBaseMinutes = missingBaseSecond ? 0n : (uncertainBase ? paidMinutes - maxFirst : secondPaid);
  const firstBase = rateMinutesToCents(baseRateCents, firstBaseMinutes);
  const secondBase = missingBaseSecond
    ? 0n
    : uncertainBase || missingBaseFirst
      ? rateMinutesToCents(nextRate, secondBaseMinutes)
      : rateChanges
        ? roundHalfUpDiv(baseRateCents * firstBaseMinutes + nextRate * secondBaseMinutes, 60n) - firstBase
        : baseLine.amountCents - firstBase;
  const basePart = (rate: bigint, minutes: bigint, amount: bigint, date: string): PayComponentLine => ({
    ...baseLine, id: `${shift.id}:base:${date}`, rateCentsPerHour: rate, minutes, amountCents: amount,
    explanation: `${formatMinutesAsHours(minutes)} paid hrs × ${formatCents(rate)}/hr on ${formatDateShort(date)}.`,
  });
  const firstLine = basePart(baseRateCents, firstBaseMinutes, firstBase, shift.date);
  const secondLine = basePart(nextRate, secondBaseMinutes, secondBase, endDate);
  const assemble = (date: string, elapsed: bigint, paid: bigint, rate: bigint, base: PayComponentLine[],
    firstMinuteOfDay: number, side?: 'first' | 'second'): InternalShiftCalcResult => {
    const components = [...base];
    let hourly = base.reduce((v, part) => v + part.amountCents, 0n);
    const firstBaseNumerator = baseRateCents * firstBaseMinutes * 10000n;
    const secondBaseNumerator = nextRate * secondBaseMinutes * 10000n;
    let hourlyEligibleNumerator = side === 'first' ? firstBaseNumerator : side === 'second' ? secondBaseNumerator :
      firstBaseNumerator + secondBaseNumerator;
    let flat = 0n;
    let combinedDiffCents = 0n;
    let sideTagTimeNeeded = tagTimeNeeded;
    for (const w of known) {
      if (side && partialViewUncertainTagRules.has(w.rule)) {
        sideTagTimeNeeded = true;
        continue;
      }
      const share = shares.get(w.rule)!;
      const minutes = side === 'first' ? share.minutes : side === 'second' ? w.line.minutes - share.minutes : w.line.minutes;
      const amountCents = side === 'first' ? share.cents : side === 'second' ? w.line.amountCents - share.cents : w.line.amountCents;
      if (w.includeInRegularRate && !w.isFlatBonus) {
        hourlyEligibleNumerator += side === 'first' ? share.firstNumerator : side === 'second' ?
          share.fullNumerator - share.firstNumerator : share.fullNumerator;
      }
      if (amountCents <= 0n) continue;
      if (combinedTimingRules.has(w.rule)) {
        combinedDiffCents += amountCents;
      } else {
        const part = side ? { ...w.line, minutes, amountCents,
          explanation: `${w.line.label} on ${formatDateShort(date)}: ${formatCents(amountCents)} of this shift's ${formatCents(w.line.amountCents)}.` } : w.line;
        components.push(part);
      }
      if (w.includeInRegularRate) {
        if (w.isFlatBonus) flat += amountCents;
        else hourly += amountCents;
      }
    }
    if (combinedDiffCents > 0n) {
      components.push({
        id: `${shift.id}:combined`,
        ruleId: null,
        category: 'differential',
        label: 'Combined pay for components with unresolved timing',
        minutes: 0n,
        rateCentsPerHour: null,
        amountCents: combinedDiffCents,
        status: 'calculated',
        explanation: `Combined equal-rate differentials totaling ${formatCents(combinedDiffCents)} on ${shiftLabel}.`,
        shiftIds: [shift.id],
      });
    }
    components.push(...unsetLines);
    return {
      calc: { shiftId: shift.id, jobId: shift.jobId, date, status: shift.status, elapsedMinutes: elapsed,
        unpaidBreakMinutes: elapsed - paid, paidMinutes: paid, baseRateCents: rate,
        grossBeforeOtCents: components.reduce((v, part) => v + part.amountCents, 0n),
        incomplete: missingRuleTags.length > 0 || breakTimeNeeded || sideTagTimeNeeded || baseRateNeeded,
        breakTimeNeeded, tagTimeNeeded: sideTagTimeNeeded, baseRateNeeded, missingRuleTags, components },
      regularRateHourlyEligibleCents: hourly, hourlyEligibleNumerator, regularRateFlatBonusCents: flat,
      hasNonBaseEligibleDiff: known.some(w => w.includeInRegularRate), breakTimeNeeded,
      tagTimeNeeded: sideTagTimeNeeded, baseRateNeeded, uncertainRegularRate,
      uncertainPartialTagRegularRate, firstMinuteOfDay,
    };
  };
  const fullBaseLines: PayComponentLine[] =
    missingBaseFirst && missingBaseSecond
      ? []
      : missingBaseFirst
        ? [secondLine]
        : missingBaseSecond
          ? [firstLine]
          : rateChanges
            ? [firstLine, secondLine]
            : [baseLine];
  const result = assemble(shift.date, elapsedMinutes, paidMinutes, baseRateCents, fullBaseLines, firstMinuteDay1);
  if (midnightIndex >= 0) {
    const firstElapsed = BigInt(firstLength);
    result.days = [
      { ...assemble(shift.date, firstElapsed, firstPaid, baseRateCents, missingBaseFirst ? [] : [firstLine], firstMinuteDay1, 'first'),
        minPaid: minFirst, maxPaid: maxFirst },
      { ...assemble(endDate, elapsedMinutes - firstElapsed, secondPaid, nextRate, missingBaseSecond ? [] : [secondLine], firstMinuteDay2, 'second'),
        minPaid: paidMinutes - maxFirst, maxPaid: paidMinutes - minFirst },
    ];
  }
  return result;
}

export function calculateShift(shift: Shift, job: Job): ShiftCalculation {
  return calculateShiftDetail(shift, job).calc;
}

/**
 * Detects overlapping non-cancelled shifts across ALL jobs (capped cleanly at MAX_OVERLAP_WARNINGS
 * to prevent O(N^2) DOM/memory bombs on hostile 5,000-shift imports).
 */
export function detectOverlappingShifts(
  shifts: Shift[],
  jobsById: Map<string, Job>
): { warnings: OverlapWarning[]; overflowCount: number } {
  const active = shifts.filter((s) => s.status !== 'cancelled');
  const intervals = active.map((s) => {
    const startDay = ymdToDayNum(s.date);
    const startMin = parseTimeToMinutes(s.startTime, false);
    const wallElapsed = computeWallElapsedMinutes(s.startTime, s.endTime);
    const absStart = startDay * 1440 + startMin;
    return {
      shift: s,
      absStart,
      absEnd: absStart + wallElapsed,
    };
  });

  intervals.sort((a, b) => a.absStart - b.absStart);
  const warnings: OverlapWarning[] = [];
  let overflowCount = 0;

  for (let i = 0; i < intervals.length; i++) {
    const a = intervals[i]!;
    for (let j = i + 1; j < intervals.length; j++) {
      const b = intervals[j]!;
      if (b.absStart >= a.absEnd) break;
      if (warnings.length < MAX_OVERLAP_WARNINGS) {
        const jobA = jobsById.get(a.shift.jobId)?.name ?? a.shift.jobId;
        const jobB = jobsById.get(b.shift.jobId)?.name ?? b.shift.jobId;
        warnings.push({
          shiftIdA: a.shift.id,
          shiftIdB: b.shift.id,
          date: a.shift.date,
          message: `Overlapping shifts on ${formatDateShort(a.shift.date)}: ${jobA} (${formatClock12h(a.shift.startTime)}–${formatClock12h(a.shift.endTime)}) overlaps ${jobB} (${formatClock12h(b.shift.startTime)}–${formatClock12h(b.shift.endTime)}).`,
        });
      } else {
        overflowCount += 1;
        // Stop quadratic explosion early if a hostile import stacks thousands of shifts on one day
        if (overflowCount >= 1000) {
          return { warnings, overflowCount };
        }
      }
    }
  }
  return { warnings, overflowCount };
}

interface OtAllocationEntry {
  jobId: string;
  ot15Minutes: bigint;
  ot20Minutes: bigint;
  ot15PremiumCents: bigint;
  ot20PremiumCents: bigint;
  regularRateCentsPerHour: bigint;
  hasNonBaseEligibleDiff: boolean;
  usedAlvarado: boolean;
  policyLabel: string;
  periodDesc: string;
  shiftIds: string[];
  summedAcrossWeeks?: boolean;
}

interface WorkedShiftCtx {
  shift: Shift;
  job: Job;
  calc: ShiftCalculation;
  regularRateHourlyEligibleCents: bigint;
  hourlyEligibleNumerator: bigint;
  regularRateFlatBonusCents: bigint;
  hasNonBaseEligibleDiff: boolean;
  includedInView: boolean;
  minPaid: bigint;
  maxPaid: bigint;
  otherDate?: string;
  partialView: boolean;
  uncertainRegularRate: boolean;
  uncertainPartialTagRegularRate: boolean;
  firstMinuteOfDay: number;
}

function addBreakIssue(issues: Map<string, Set<string>>, jobId: string, shiftId: string) {
  const found = issues.get(jobId) ?? new Set<string>();
  found.add(shiftId);
  issues.set(jobId, found);
}

interface OvertimeBucket {
  policy: Job['overtimePolicy'];
  periodStart: string;
  periodEnd: string;
  items: WorkedShiftCtx[];
}

/** An archived job still belongs to its historical employer. Paycheck cadence is independent of weekly OT. */
export function overtimePoolConflicts(jobs: Job[]): Map<string, string> {
  const groups = new Map<string, Job[]>();
  for (const job of jobs) {
    const group = groups.get(job.employerGroupId) ?? [];
    group.push(job);
    groups.set(job.employerGroupId, group);
  }
  const conflicts = new Map<string, string>();
  for (const [id, group] of groups) {
    if (group.length < 2) continue;
    const fields: string[] = [];
    if (new Set(group.map(j => j.overtimePolicy)).size > 1) fields.push('overtime policy');
    const weeklyJobs = group.filter(j => j.overtimePolicy === 'flsa_40' || j.overtimePolicy === 'california_daily');
    if (new Set(weeklyJobs.map(j => j.workweekStartDay)).size > 1) fields.push('workweek start');
    const anchors = group.filter(j => j.overtimePolicy === 'healthcare_8_80')
      .map(j => ((ymdToDayNum(j.payPeriodAnchorDate) % 14) + 14) % 14);
    if (new Set(anchors).size > 1) fields.push('8-and-80 reference period');
    if (fields.length) {
      const names = group.map(j => j.name).sort().join(', ');
      conflicts.set(id, `Conflicting ${fields.join(', ')} for ${names}. Match the employer's overtime settings in Jobs, or select Separate employer for a different employer.`);
    }
  }
  return conflicts;
}

// Two workweeks can have different OT allocations but a provably identical combined payment.
// Check every feasible whole-minute allocation, including the workweeks' individual rounding.
function stableWeeklyBreaks(buckets: Map<string, OvertimeBucket>) {
  const candidates = new Map<Shift, { item: WorkedShiftCtx; bucket: OvertimeBucket }[]>();
  for (const bucket of buckets.values()) {
    if (bucket.policy !== 'flsa_40') continue;
    for (const item of bucket.items) {
      if (!item.otherDate || (item.otherDate >= bucket.periodStart && item.otherDate <= bucket.periodEnd) || item.minPaid === item.maxPaid) continue;
      const pair = candidates.get(item.shift) ?? [];
      pair.push({ item, bucket });
      candidates.set(item.shift, pair);
    }
  }
  const proven = new Map<Shift, [OvertimeBucket, OvertimeBucket]>();
  for (const [source, pair] of candidates) {
    if (pair.length !== 2) continue;
    pair.sort((a, b) => a.bucket.periodStart.localeCompare(b.bucket.periodStart));
    const [left, right] = pair as [typeof pair[number], typeof pair[number]];
    if (left.item.hasNonBaseEligibleDiff || right.item.hasNonBaseEligibleDiff ||
        left.item.calc.baseRateCents !== right.item.calc.baseRateCents) continue;
    const totals = pair.map(({ bucket, item }) => {
      let paid = 0n, eligible = 0n;
      for (const entry of bucket.items) {
        if (!entry.includedInView || entry.job.id !== source.jobId || entry.uncertainRegularRate ||
            (entry.shift !== source && candidates.has(entry.shift))) return null;
        if (entry !== item) {
          paid += entry.calc.paidMinutes;
          eligible += entry.hourlyEligibleNumerator + entry.regularRateFlatBonusCents * HOURLY_DENOMINATOR;
        }
      }
      return { paid, eligible };
    });
    const [a, b] = totals;
    if (!a || !b) continue;
    const sourceMinutes = left.item.calc.paidMinutes + right.item.calc.paidMinutes;
    const sourceNumerator = left.item.hourlyEligibleNumerator + right.item.hourlyEligibleNumerator;
    const rate = left.item.calc.baseRateCents;
    let reference: bigint | undefined;
    let referenceMinutes: bigint | undefined;
    let same = true;
    for (let first = left.item.minPaid; first <= left.item.maxPaid; first++) {
      const firstNumerator = rate * first * 10000n;
      const aMinutes = a.paid + first, bMinutes = b.paid + sourceMinutes - first;
      const aOt = aMinutes > 2400n ? aMinutes - 2400n : 0n, bOt = bMinutes > 2400n ? bMinutes - 2400n : 0n;
      const cents = (aOt ? roundHalfUpDiv((a.eligible + firstNumerator) * aOt, 2n * aMinutes * HOURLY_DENOMINATOR) : 0n) +
        (bOt ? roundHalfUpDiv((b.eligible + sourceNumerator - firstNumerator) * bOt, 2n * bMinutes * HOURLY_DENOMINATOR) : 0n);
      if (reference !== undefined && (cents !== reference || aOt + bOt !== referenceMinutes)) { same = false; break; }
      reference = cents;
      referenceMinutes = aOt + bOt;
    }
    if (same) proven.set(source, [left.bucket, right.bucket]);
  }
  return proven;
}

/**
 * Computes employer-isolated overtime across FULL workweeks (or 14-day 8-and-80 periods).
 * - Includes pooled jobs only when their employer overtime configurations agree.
 * - Telescopes OT cents chronologically across ALL shifts in the bucket BEFORE filtering by includedInView,
 *   guaranteeing exact 0-cent conservation across month boundaries!
 * - Applies CA Alvarado v. Dart Container formula for flat bonuses in california_daily + CA § 556 7th-day exemption!
 */
function computeEmployerOvertimeAllocations(
  allWorkedCtxs: WorkedShiftCtx[],
  poolConflicts: Map<string, string>,
  issues: Map<string, Set<string>>,
  tagIssues?: Map<string, Set<string>>
): Map<string, OtAllocationEntry[]> {
  const byJob = new Map<string, OtAllocationEntry[]>();

  const buckets = new Map<string, OvertimeBucket>();

  for (const ctx of allWorkedCtxs) {
    const { overtimePolicy, workweekStartDay, payPeriodAnchorDate, employerGroupId } = ctx.job;
    if (poolConflicts.has(employerGroupId) || overtimePolicy === 'none') continue;

    const period =
      overtimePolicy === 'healthcare_8_80'
        ? getAlignedPeriodRange(ctx.calc.date, payPeriodAnchorDate, 14)
        : getWorkweekRange(ctx.calc.date, workweekStartDay);

    const key = `${ctx.job.employerGroupId}|${period.startDate}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        policy: overtimePolicy,
        periodStart: period.startDate,
        periodEnd: period.endDate,
        items: [],
      };
      buckets.set(key, bucket);
    }
    bucket.items.push(ctx);
  }

  const stableBreaks = stableWeeklyBreaks(buckets);
  for (const [, bucket] of buckets) {
    bucket.items.sort((a, b) => {
      if (a.calc.date !== b.calc.date) return a.calc.date < b.calc.date ? -1 : 1;
      if (a.firstMinuteOfDay !== b.firstMinuteOfDay) return a.firstMinuteOfDay - b.firstMinuteOfDay;
      return a.shift.id < b.shift.id ? -1 : a.shift.id > b.shift.id ? 1 : 0;
    });

    let totalPaidMinutes = 0n;
    let totalHourlyNumerator = 0n;
    let totalFlatBonusCents = 0n;
    let anyNonBaseEligibleDiff = false;

    for (const item of bucket.items) {
      totalPaidMinutes += item.calc.paidMinutes;
      totalHourlyNumerator += item.hourlyEligibleNumerator;
      totalFlatBonusCents += item.regularRateFlatBonusCents;
      if (item.hasNonBaseEligibleDiff) anyNonBaseEligibleDiff = true;
    }
    // Detect an uncertain premium even when the nominal placement falls just below the threshold.
    const possibleDayMinutes = new Map<string, bigint>();
    const sourceWeekEnds = new Map<Shift, bigint>();
    let possiblePeriodMinutes = totalPaidMinutes;
    let runningPaid = 0n;
    for (const item of bucket.items) {
      runningPaid += item.calc.paidMinutes;
      sourceWeekEnds.set(item.shift, runningPaid);
      if (item.maxPaid > 0n) possibleDayMinutes.set(item.calc.date, (possibleDayMinutes.get(item.calc.date) ?? 0n) + item.maxPaid);
      if (item.otherDate && (item.otherDate < bucket.periodStart || item.otherDate > bucket.periodEnd)) {
        possiblePeriodMinutes += item.maxPaid - item.calc.paidMinutes;
      }
    }
    const periodOTPossible = possiblePeriodMinutes > (bucket.policy === 'healthcare_8_80' ? 4800n : 2400n);
    const caSeventhPossible = bucket.policy === 'california_daily' &&
      possibleDayMinutes.size === 7 &&
      (possiblePeriodMinutes > 1800n || [...possibleDayMinutes.values()].some(m => m > 360n));
    const dailyOTPossible = bucket.policy !== 'flsa_40' &&
      ([...possibleDayMinutes.values()].some(m => m > 480n) || caSeventhPossible);
    if (periodOTPossible || dailyOTPossible) {
      const uncertain = bucket.items.filter(item => {
        const crossesPeriod = Boolean(item.otherDate && (item.otherDate < bucket.periodStart || item.otherDate > bucket.periodEnd));
        if (item.uncertainRegularRate) return true;
        if (item.uncertainPartialTagRegularRate && crossesPeriod) return true;
        if (item.minPaid === item.maxPaid || !item.otherDate || stableBreaks.has(item.shift)) return false;
        const affectsDay = dailyOTPossible && ((possibleDayMinutes.get(item.calc.date) ?? 0n) > 480n ||
          (possibleDayMinutes.get(item.otherDate) ?? 0n) > 480n || caSeventhPossible);
        const crossesReportInOT = item.partialView && (bucket.policy !== 'flsa_40' || sourceWeekEnds.get(item.shift)! > 2400n);
        return crossesPeriod || affectsDay || crossesReportInOT;
      });
      if (uncertain.length) {
        const jobIds = new Set(bucket.items.filter(item => item.includedInView).map(item => item.job.id));
        const source = uncertain[0]!.shift;
        const sourceDays = bucket.items.filter(item => item.shift === source);
        const canVaryOneShift = sourceDays.length === 2 && uncertain.every(item => item.shift === source) &&
          bucket.items.every(item => !item.uncertainRegularRate && !item.uncertainPartialTagRegularRate);
        if (canVaryOneShift) {
          // When both days are in this bucket, its weighted earnings are fixed. Enumerate the
          // possible day minutes and retain each OT tier whose cents and hours stay identical.
          const [first, second] = sourceDays as [WorkedShiftCtx, WorkedShiftCtx];
          const total = first.calc.paidMinutes + second.calc.paidMinutes;
          const fixed = bucket.items.map(item => ({ ...item, minPaid: item.calc.paidMinutes,
            maxPaid: item.calc.paidMinutes, calc: { ...item.calc } }));
          const a = fixed[bucket.items.indexOf(first)]!, b = fixed[bucket.items.indexOf(second)]!;
          const results: Map<string, OtAllocationEntry[]>[] = [];
          for (let n = first.minPaid; n <= first.maxPaid; n++) {
            a.minPaid = a.maxPaid = a.calc.paidMinutes = n;
            b.minPaid = b.maxPaid = b.calc.paidMinutes = total - n;
            results.push(computeEmployerOvertimeAllocations(fixed, poolConflicts, new Map()));
          }
          for (const jobId of jobIds) {
            const samples = results.map(result => result.get(jobId)?.[0]);
            const original = samples.find(entry => entry !== undefined);
            if (!original) continue;
            const keep15 = samples.every(e => (e?.ot15Minutes ?? 0n) === original.ot15Minutes &&
              (e?.ot15PremiumCents ?? 0n) === original.ot15PremiumCents);
            const keep20 = samples.every(e => (e?.ot20Minutes ?? 0n) === original.ot20Minutes &&
              (e?.ot20PremiumCents ?? 0n) === original.ot20PremiumCents);
            if (!keep15 || !keep20) addBreakIssue(issues, jobId, source.id);
            const kept = { ...original, ot15Minutes: keep15 ? original.ot15Minutes : 0n,
              ot15PremiumCents: keep15 ? original.ot15PremiumCents : 0n,
              ot20Minutes: keep20 ? original.ot20Minutes : 0n, ot20PremiumCents: keep20 ? original.ot20PremiumCents : 0n,
              shiftIds: [...new Set(samples.flatMap(e => e?.shiftIds ?? []))] };
            if (kept.ot15Minutes || kept.ot20Minutes) byJob.set(jobId, [...(byJob.get(jobId) ?? []), kept]);
          }
        } else {
          for (const jobId of jobIds) {
            for (const affected of uncertain) {
              if (affected.uncertainPartialTagRegularRate && !affected.uncertainRegularRate && tagIssues) {
                addBreakIssue(tagIssues, jobId, affected.shift.id);
              } else if (affected.calc.tagTimeNeeded && !affected.calc.breakTimeNeeded && tagIssues) {
                addBreakIssue(tagIssues, jobId, affected.shift.id);
              } else {
                addBreakIssue(issues, jobId, affected.shift.id);
              }
            }
          }
        }
        continue;
      }
    }
    if (totalPaidMinutes <= 0n) continue;

    // Key per-shift OT minutes by WorkedShiftCtx object reference (immune to duplicate shift.id!)
    const shiftOt15 = new Map<WorkedShiftCtx, bigint>();
    const shiftOt20 = new Map<WorkedShiftCtx, bigint>();

    if (bucket.policy === 'flsa_40') {
      const threshold = 2400n; // 40h
      let cum = 0n;
      for (const item of bucket.items) {
        const nextCum = cum + item.calc.paidMinutes;
        const ot = nextCum > threshold ? nextCum - (cum > threshold ? cum : threshold) : 0n;
        if (ot > 0n) shiftOt15.set(item, ot);
        cum = nextCum;
      }
    } else if (bucket.policy === 'healthcare_8_80') {
      const byDay = new Map<string, WorkedShiftCtx[]>();
      for (const item of bucket.items) {
        if (item.calc.paidMinutes <= 0n) continue;
        const arr = byDay.get(item.calc.date) ?? [];
        arr.push(item);
        byDay.set(item.calc.date, arr);
      }
      const sortedDates = [...byDay.keys()].sort();
      let cumStraight = 0n;
      const periodThreshold = 4800n; // 80h
      const dailyThreshold = 480n; // 8h

      for (const d of sortedDates) {
        const dayShifts = byDay.get(d)!;
        let dayCum = 0n;
        for (const item of dayShifts) {
          const prevDay = dayCum;
          const nextDay = dayCum + item.calc.paidMinutes;
          const dailyOt =
            nextDay > dailyThreshold
              ? nextDay - (prevDay > dailyThreshold ? prevDay : dailyThreshold)
              : 0n;
          const dailyStraight = item.calc.paidMinutes - dailyOt;

          const prevStraight = cumStraight;
          const nextStraight = cumStraight + dailyStraight;
          const periodOt =
            nextStraight > periodThreshold
              ? nextStraight - (prevStraight > periodThreshold ? prevStraight : periodThreshold)
              : 0n;
          cumStraight = nextStraight;
          dayCum = nextDay;

          const totalShiftOt = dailyOt + periodOt;
          if (totalShiftOt > 0n) {
            shiftOt15.set(item, totalShiftOt);
          }
        }
      }
    } else if (bucket.policy === 'california_daily') {
      const byDay = new Map<string, WorkedShiftCtx[]>();
      for (const item of bucket.items) {
        if (item.calc.paidMinutes <= 0n) continue; // Ignore 0-paid-minute shifts for 7th-day test!
        const arr = byDay.get(item.calc.date) ?? [];
        arr.push(item);
        byDay.set(item.calc.date, arr);
      }
      const sortedDates = [...byDay.keys()].sort();
      const workedDaySet = new Set(sortedDates);

      // CA Labor Code § 556 exemption: 7th-day OT does not apply if total <=30h/wk AND every day <=6h
      let maxDayMinutes = 0n;
      for (const d of sortedDates) {
        let dayTotal = 0n;
        for (const it of byDay.get(d)!) dayTotal += it.calc.paidMinutes;
        if (dayTotal > maxDayMinutes) maxDayMinutes = dayTotal;
      }
      const ca556Exempt = totalPaidMinutes <= 1800n && maxDayMinutes <= 360n;

      const isSeventhConsecutiveDay = (date: string): boolean => {
        if (ca556Exempt) return false;
        for (let back = 1; back <= 6; back++) {
          if (!workedDaySet.has(addDays(date, -back))) return false;
        }
        return true;
      };

      let cumWeeklyStraight = 0n;
      const weeklyThreshold = 2400n; // 40h

      for (const d of sortedDates) {
        const dayShifts = byDay.get(d)!;
        const seventh = isSeventhConsecutiveDay(d);
        let dayCum = 0n;

        for (const item of dayShifts) {
          const prev = dayCum;
          const next = dayCum + item.calc.paidMinutes;
          dayCum = next;

          let ot15 = 0n;
          let ot20 = 0n;

          if (seventh) {
            const capNext = next < 480n ? next : 480n;
            const capPrev = prev < 480n ? prev : 480n;
            ot15 += capNext > capPrev ? capNext - capPrev : 0n;
            const over8 = next > 480n ? next - (prev > 480n ? prev : 480n) : 0n;
            ot20 += over8;
          } else {
            const straightEnd = next < 480n ? next : 480n;
            const straightStart = prev < 480n ? prev : 480n;
            const dailyStraight = straightEnd > straightStart ? straightEnd - straightStart : 0n;

            const ot15Start = prev < 480n ? 480n : prev < 720n ? prev : 720n;
            const ot15End = next < 480n ? 480n : next < 720n ? next : 720n;
            ot15 += ot15End > ot15Start ? ot15End - ot15Start : 0n;

            const ot20Part = next > 720n ? next - (prev > 720n ? prev : 720n) : 0n;
            ot20 += ot20Part;

            const prevW = cumWeeklyStraight;
            const nextW = cumWeeklyStraight + dailyStraight;
            const weeklyOt =
              nextW > weeklyThreshold
                ? nextW - (prevW > weeklyThreshold ? prevW : weeklyThreshold)
                : 0n;
            cumWeeklyStraight = nextW;
            ot15 += weeklyOt;
          }

          if (ot15 > 0n) shiftOt15.set(item, ot15);
          if (ot20 > 0n) shiftOt20.set(item, ot20);
        }
      }
    }

    // Total non-overtime minutes for CA Alvarado flat-bonus rule
    let totalBucketOt15 = 0n;
    let totalBucketOt20 = 0n;
    for (const item of bucket.items) {
      totalBucketOt15 += shiftOt15.get(item) ?? 0n;
      totalBucketOt20 += shiftOt20.get(item) ?? 0n;
    }
    if (totalBucketOt15 === 0n && totalBucketOt20 === 0n) continue;

    const nonOtMinutes =
      totalPaidMinutes > totalBucketOt15 + totalBucketOt20
        ? totalPaidMinutes - totalBucketOt15 - totalBucketOt20
        : 0n;

    // Telescope exact OT cents across ALL shifts in bucket BEFORE filtering by includedInView!
    // Guarantees sum(Earned Month 1 + Earned Month 2) === Full Period to the exact penny!
    const useAlvarado =
      bucket.policy === 'california_daily' && totalFlatBonusCents > 0n && nonOtMinutes > 0n;
    const basisNumerator = totalHourlyNumerator + (useAlvarado ? 0n : totalFlatBonusCents * HOURLY_DENOMINATOR);

    const regularRateCentsPerHour = roundHalfUpDiv(
      (totalHourlyNumerator + totalFlatBonusCents * HOURLY_DENOMINATOR) * 60n,
      totalPaidMinutes * HOURLY_DENOMINATOR
    );

    const cumulativePremium = (cumMins: bigint, doubleTime: boolean): bigint => {
      if (cumMins <= 0n) return 0n;
      const timeBasis = totalPaidMinutes * HOURLY_DENOMINATOR;
      const denominator = doubleTime ? 1n : 2n;
      if (!useAlvarado) return roundHalfUpDiv(basisNumerator * cumMins, timeBasis * denominator);
      // Add the hourly and California flat-bonus fractions before rounding the payable tier.
      const flatFactor = doubleTime ? 2n : 3n;
      return roundHalfUpDiv((basisNumerator * nonOtMinutes + totalFlatBonusCents * flatFactor * timeBasis) * cumMins,
        timeBasis * nonOtMinutes * denominator);
    };

    let cum15 = 0n;
    let prev15Cents = 0n;
    let cum20 = 0n;
    let prev20Cents = 0n;

    const jobAgg = new Map<
      string,
      { ot15Mins: bigint; ot20Mins: bigint; ot15Cents: bigint; ot20Cents: bigint; shiftIds: string[] }
    >();

    for (const item of bucket.items) {
      const m15 = shiftOt15.get(item) ?? 0n;
      const m20 = shiftOt20.get(item) ?? 0n;
      let delta15 = 0n;
      let delta20 = 0n;
      if (m15 > 0n) {
        cum15 += m15;
        const next15Cents = cumulativePremium(cum15, false);
        delta15 = next15Cents - prev15Cents;
        prev15Cents = next15Cents;
      }
      if (m20 > 0n) {
        cum20 += m20;
        const next20Cents = cumulativePremium(cum20, true);
        delta20 = next20Cents - prev20Cents;
        prev20Cents = next20Cents;
      }

      if (!item.includedInView || (m15 === 0n && m20 === 0n)) continue;
      const cur = jobAgg.get(item.job.id) ?? {
        ot15Mins: 0n,
        ot20Mins: 0n,
        ot15Cents: 0n,
        ot20Cents: 0n,
        shiftIds: [],
      };
      cur.ot15Mins += m15;
      cur.ot20Mins += m20;
      cur.ot15Cents += delta15;
      cur.ot20Cents += delta20;
      if (!cur.shiftIds.includes(item.shift.id)) cur.shiftIds.push(item.shift.id);
      jobAgg.set(item.job.id, cur);
    }

    if (jobAgg.size === 0) continue;

    const policyLabel =
      bucket.policy === 'healthcare_8_80'
        ? '8-and-80 healthcare overtime'
        : bucket.policy === 'california_daily'
          ? 'California daily/weekly overtime'
          : 'FLSA weekly overtime (>40h)';
    const periodDesc = formatDateRange(bucket.periodStart, bucket.periodEnd);

    for (const [jobId, agg] of jobAgg) {
      const list = byJob.get(jobId) ?? [];
      list.push({
        jobId,
        ot15Minutes: agg.ot15Mins,
        ot20Minutes: agg.ot20Mins,
        ot15PremiumCents: agg.ot15Cents,
        ot20PremiumCents: agg.ot20Cents,
        regularRateCentsPerHour,
        hasNonBaseEligibleDiff: anyNonBaseEligibleDiff,
        usedAlvarado: useAlvarado,
        policyLabel,
        periodDesc,
        shiftIds: agg.shiftIds,
      });
      byJob.set(jobId, list);
    }
  }

  for (const [source, pair] of stableBreaks) {
    const entries = byJob.get(source.jobId) ?? [];
    const periods = pair.map(b => formatDateRange(b.periodStart, b.periodEnd));
    const shared = entries.filter(e => periods.includes(e.periodDesc));
    if (!shared.length) continue;
    const merged = { ...shared[0]!, summedAcrossWeeks: true, periodDesc: formatDateRange(pair[0].periodStart, pair[1].periodEnd),
      ot15Minutes: shared.reduce((n, entry) => n + entry.ot15Minutes, 0n),
      ot15PremiumCents: shared.reduce((n, entry) => n + entry.ot15PremiumCents, 0n),
      shiftIds: [...new Set(shared.flatMap(e => e.shiftIds).concat(source.id))] };
    byJob.set(source.jobId, [...entries.filter(e => !shared.includes(e)), merged]);
  }
  return byJob;
}

function aggregateJobComponents(
  shiftCalcs: ShiftCalculation[],
  otEntries: OtAllocationEntry[]
): PayComponentLine[] {
  const merged = new Map<string, PayComponentLine>();

  for (const sc of shiftCalcs) {
    for (const comp of sc.components) {
      const key =
        comp.status === 'rule_not_set'
          ? `unset:${comp.label}`
          : comp.category === 'base'
            ? `base:${comp.rateCentsPerHour ?? 0n}`
            : `rule:${comp.ruleId ?? comp.label}:${comp.rateCentsPerHour ?? 'var'}`;

      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, { ...comp, shiftIds: [...comp.shiftIds] });
      } else {
        existing.minutes += comp.minutes;
        existing.amountCents += comp.amountCents;
        for (const sid of comp.shiftIds) {
          if (!existing.shiftIds.includes(sid)) existing.shiftIds.push(sid);
        }
        if (comp.status === 'calculated') {
          const shiftWord = `${existing.shiftIds.length} shift${existing.shiftIds.length === 1 ? '' : 's'}`;
          if (comp.category === 'base' && existing.rateCentsPerHour !== null) {
            existing.explanation = `${formatMinutesAsHours(existing.minutes)} paid hrs × ${formatCents(existing.rateCentsPerHour)}/hr across ${shiftWord}.`;
          } else if (existing.rateCentsPerHour !== null) {
            existing.explanation = `${formatMinutesAsHours(existing.minutes)} qualifying hrs × +${formatCents(existing.rateCentsPerHour)}/hr across ${shiftWord}.`;
          } else if (existing.minutes === 0n) {
            existing.explanation = `Flat per-shift bonus totaling ${formatCents(existing.amountCents)} across ${shiftWord}.`;
          } else {
            existing.explanation = `${formatMinutesAsHours(existing.minutes)} qualifying hrs totaling ${formatCents(existing.amountCents)} across ${shiftWord}.`;
          }
        }
      }
    }
  }

  let otIdx = 0;
  for (const ot of otEntries) {
    const flsaNote = ot.usedAlvarado
      ? '; includes CA Alvarado flat-bonus OT calculation'
      : ot.hasNonBaseEligibleDiff
        ? '; includes eligible shift differentials per FLSA 29 CFR § 778.207'
        : '';
    if (ot.ot15Minutes > 0n && ot.ot15PremiumCents > 0n) {
      const exactHalf = !ot.usedAlvarado && !ot.summedAcrossWeeks && ot.regularRateCentsPerHour % 2n === 0n;
      merged.set(`ot15:${otIdx++}`, {
        id: `ot15:${ot.jobId}:${otIdx}`,
        ruleId: null,
        category: 'overtime',
        label: 'Overtime premium (0.5×)',
        minutes: ot.ot15Minutes,
        rateCentsPerHour: exactHalf ? ot.regularRateCentsPerHour / 2n : null,
        amountCents: ot.ot15PremiumCents,
        status: 'calculated',
        explanation: ot.summedAcrossWeeks
          ? `Combined weekly overtime of ${formatCents(ot.ot15PremiumCents)} for ${ot.periodDesc}. Every possible break placement gives this same combined amount.`
          : ot.usedAlvarado
          ? `${formatMinutesAsHours(ot.ot15Minutes)} OT hrs totaling ${formatCents(ot.ot15PremiumCents)} (${ot.policyLabel}, ${ot.periodDesc}${flsaNote}).`
          : `${formatMinutesAsHours(ot.ot15Minutes)} OT hrs × 0.5 × ${formatCents(ot.regularRateCentsPerHour)}/hr weighted regular rate (${ot.policyLabel}, ${ot.periodDesc}${flsaNote}).`,
        shiftIds: ot.shiftIds,
      });
    }
    if (ot.ot20Minutes > 0n && ot.ot20PremiumCents > 0n) {
      merged.set(`ot20:${otIdx++}`, {
        id: `ot20:${ot.jobId}:${otIdx}`,
        ruleId: null,
        category: 'overtime',
        label: 'Double-time premium (1.0×)',
        minutes: ot.ot20Minutes,
        rateCentsPerHour: ot.usedAlvarado ? null : ot.regularRateCentsPerHour,
        amountCents: ot.ot20PremiumCents,
        status: 'calculated',
        explanation: ot.usedAlvarado
          ? `${formatMinutesAsHours(ot.ot20Minutes)} double-time hrs totaling ${formatCents(ot.ot20PremiumCents)} (${ot.policyLabel}, ${ot.periodDesc}${flsaNote}).`
          : `${formatMinutesAsHours(ot.ot20Minutes)} double-time hrs × 1.0 × ${formatCents(ot.regularRateCentsPerHour)}/hr weighted regular rate (${ot.policyLabel}, ${ot.periodDesc}${flsaNote}).`,
        shiftIds: ot.shiftIds,
      });
    }
  }

  const order: Record<PayComponentLine['category'], number> = {
    base: 0,
    differential: 1,
    holiday: 2,
    tag: 3,
    incentive: 4,
    overtime: 5,
    unset_rule: 6,
  };

  return [...merged.values()]
    .filter((line) => line.amountCents > 0n || line.status === 'rule_not_set')
    .sort((a, b) => order[a.category] - order[b.category]);
}

/**
 * Computes exact rational scaling (num / den) for how many pay periods of `job` overlap
 * `[rangeStart, rangeEnd]` cleanly — prevents 6x over-deduction in earned_month AND 1x under-deduction
 * in multi-week custom pay_period views!
 */
function computeRationalPeriodScale(
  job: Job,
  rangeStart: string,
  rangeEnd: string
): { num: bigint; den: bigint } {
  const startNum = ymdToDayNum(rangeStart);
  const endNum = ymdToDayNum(rangeEnd);
  if (endNum < startNum) return { num: 1n, den: 1n };

  const DEN = 10000n;
  let scaledTotal = 0n;
  let cur = rangeStart;
  while (ymdToDayNum(cur) <= endNum) {
    const p = getPayPeriodForDate(job, cur);
    const pStart = ymdToDayNum(p.startDate);
    const pEnd = ymdToDayNum(p.endDate);
    const pLen = BigInt(pEnd - pStart + 1);
    const ovStart = pStart > startNum ? pStart : startNum;
    const ovEnd = pEnd < endNum ? pEnd : endNum;
    const ovDays = ovEnd >= ovStart ? BigInt(ovEnd - ovStart + 1) : 0n;
    scaledTotal += roundHalfUpDiv(ovDays * DEN, pLen);
    cur = addDays(p.endDate, 1);
  }
  return { num: scaledTotal > 0n ? scaledTotal : DEN, den: DEN };
}

export interface CalculatePeriodOptions {
  basis: ViewBasis;
  windowStart?: string;
  windowEnd?: string;
  yearMonth?: string;
  netProfile?: NetProfile;
  /** Optional: force including a specific archived job even if it has 0 shifts (used by Check Pay) */
  forceIncludeJobId?: string;
}

const DEFAULT_DISABLED_NET: NetProfile = {
  enabled: false,
  filingStatus: 'single',
  federalWithholdingBps: 1200,
  stateWithholdingBps: 380,
  includeFica: true,
  perJobDeductions: {},
};

export function calculatePeriodSummary(
  jobs: Job[],
  allShifts: Shift[],
  options: CalculatePeriodOptions
): PeriodSummary {
  const netProfile = options.netProfile ?? DEFAULT_DISABLED_NET;
  const jobsById = new Map<string, Job>();
  for (const j of jobs) jobsById.set(j.id, j);

  let windowStart: string;
  let windowEnd: string;
  let basisLabel: string;

  const jobWindows = new Map<string, PayPeriodWindow[]>();

  if (options.basis === 'earned_month') {
    const ym = options.yearMonth ?? '2026-11';
    const mr = getMonthRange(ym);
    windowStart = mr.startDate;
    windowEnd = mr.endDate;
    basisLabel = `Earned in ${mr.label}`;
    for (const j of jobs) {
      jobWindows.set(j.id, [
        {
          startDate: windowStart,
          endDate: windowEnd,
          paydayDate: getPayPeriodForDate(j, windowEnd).paydayDate,
        },
      ]);
    }
  } else if (options.basis === 'paid_month') {
    const ym = options.yearMonth ?? '2026-11';
    const mr = getMonthRange(ym);
    windowStart = mr.startDate;
    windowEnd = mr.endDate;
    basisLabel = `Paid in ${mr.label}`;
    for (const j of jobs) {
      jobWindows.set(j.id, getPayPeriodsPaidInMonth(j, ym));
    }
  } else {
    windowStart = options.windowStart ?? '2026-11-16';
    windowEnd = options.windowEnd ?? '2026-11-22';
    basisLabel = formatDateRange(windowStart, windowEnd);
    for (const j of jobs) {
      jobWindows.set(j.id, [
        {
          startDate: windowStart,
          endDate: windowEnd,
          paydayDate: getPayPeriodForDate(j, windowEnd).paydayDate,
        },
      ]);
    }
  }

  // Compute global [minWinStart, maxWinEnd] across ALL jobWindows so we pre-filter 5,000+ shift histories cleanly!
  let minWinNum = ymdToDayNum(windowStart);
  let maxWinNum = ymdToDayNum(windowEnd);
  for (const wins of jobWindows.values()) {
    for (const w of wins) {
      const s = ymdToDayNum(w.startDate);
      const e = ymdToDayNum(w.endDate);
      if (s < minWinNum) minWinNum = s;
      if (e > maxWinNum) maxWinNum = e;
    }
  }
  // 21-day OT lookback/lookahead covers weekly (7d), 8-and-80 (14d), and overnight boundaries cleanly
  const otMinDayNum = minWinNum - 21;
  const otMaxDayNum = maxWinNum + 21;
  const overlapMinDayNum = minWinNum - 1;
  const overlapMaxDayNum = maxWinNum + 1;

  const isShiftDateIncluded = (jobId: string, ymd: string): boolean => {
    const wins = jobWindows.get(jobId);
    if (!wins || wins.length === 0) return false;
    return wins.some((w) => ymd >= w.startDate && ymd <= w.endDate);
  };

  const allWorkedCtxs: WorkedShiftCtx[] = [];
  const allScheduledCtxs: WorkedShiftCtx[] = [];
  const includedWorkedByJob = new Map<string, ShiftCalculation[]>();
  const includedScheduledByJob = new Map<string, ShiftCalculation[]>();
  const workedBreakIssues = new Map<string, Set<string>>();
  const workedTagIssues = new Map<string, Set<string>>();
  const workedBaseRateIssues = new Map<string, Set<string>>();
  const forecastBreakIssues = new Map<string, Set<string>>();
  const forecastTagIssues = new Map<string, Set<string>>();
  const overlapCheckShifts: Shift[] = [];
  const shiftCalcById: Record<string, ShiftCalculation> = Object.create(null) as Record<
    string,
    ShiftCalculation
  >;

  for (const shift of allShifts) {
    const job = jobsById.get(shift.jobId);
    if (!job) continue;
    if (shift.status === 'cancelled') continue;

    const shiftDayNum = ymdToDayNum(shift.date);
    if (shiftDayNum < otMinDayNum || shiftDayNum > otMaxDayNum) {
      continue;
    }

    const included = isShiftDateIncluded(job.id, shift.date);
    if (included || (shiftDayNum >= overlapMinDayNum && shiftDayNum <= overlapMaxDayNum)) {
      overlapCheckShifts.push(shift);
    }

    const detail = calculateShiftDetail(shift, job);
    const days = detail.days ?? [{ ...detail, minPaid: detail.calc.paidMinutes, maxPaid: detail.calc.paidMinutes }];
    const visible = days.filter(day => isShiftDateIncluded(job.id, day.calc.date));
    const partialView = visible.length > 0 && visible.length < days.length;
    const worked = shift.status === 'worked';
    const contexts = worked ? allWorkedCtxs : allScheduledCtxs;
    for (const day of days) {
      contexts.push({ shift, job, ...day, otherDate: days.find(d => d !== day)?.calc.date,
        includedInView: visible.includes(day), partialView,
        uncertainRegularRate: day.uncertainRegularRate ?? false,
        uncertainPartialTagRegularRate: day.uncertainPartialTagRegularRate ?? false });
    }
    if (visible.length) {
      const day = visible[0]!;
      let calc = partialView ? day.calc : detail.calc;
      const uncertainWindow = partialView && day.minPaid !== day.maxPaid;
      if (uncertainWindow) {
        // Only guaranteed minutes on this side of midnight belong to this view until the break is timed.
        const hasBase = calc.components[0]?.category === 'base';
        const amountCents = hasBase ? rateMinutesToCents(calc.baseRateCents, day.minPaid) : 0n;
        const baseParts = hasBase
          ? [{ ...calc.components[0]!, minutes: day.minPaid, amountCents,
              explanation: `${formatMinutesAsHours(day.minPaid)} confirmed paid hours on ${formatDateShort(calc.date)}.` }]
          : [];
        calc = { ...calc, paidMinutes: day.minPaid, unpaidBreakMinutes: calc.elapsedMinutes - day.minPaid,
          components: [...baseParts, ...calc.components.filter(c => c.status === 'rule_not_set')],
          incomplete: true, grossBeforeOtCents: amountCents };
      }
      if (uncertainWindow || detail.breakTimeNeeded) addBreakIssue(worked ? workedBreakIssues : forecastBreakIssues, job.id, shift.id);
      if (calc.tagTimeNeeded) addBreakIssue(worked ? workedTagIssues : forecastTagIssues, job.id, shift.id);
      if (calc.baseRateNeeded && worked) addBreakIssue(workedBaseRateIssues, job.id, shift.id);
      shiftCalcById[shift.id] = calc;
      const byJob = worked ? includedWorkedByJob : includedScheduledByJob;
      const list = byJob.get(job.id) ?? [];
      list.push(calc);
      byJob.set(job.id, list);
    }
  }

  const poolConflicts = overtimePoolConflicts(jobs);
  const otAllocationsByJob = computeEmployerOvertimeAllocations(allWorkedCtxs, poolConflicts, workedBreakIssues, workedTagIssues);
  const otWithScheduledByJob =
    allScheduledCtxs.length > 0
      ? computeEmployerOvertimeAllocations([...allWorkedCtxs, ...allScheduledCtxs], poolConflicts, forecastBreakIssues, forecastTagIssues)
      : otAllocationsByJob;

  const { warnings: rawOverlaps, overflowCount: overlapOverflowCount } = detectOverlappingShifts(
    overlapCheckShifts,
    jobsById
  );
  const includedShiftIds = new Set(
    [...allWorkedCtxs, ...allScheduledCtxs].filter((c) => c.includedInView).map((c) => c.shift.id)
  );
  const overlapWarnings = rawOverlaps.filter(
    (w) => includedShiftIds.has(w.shiftIdA) || includedShiftIds.has(w.shiftIdB)
  );

  // Include ALL active jobs PLUS any archived job that has shifts in this view (preserves historical pay!)
  const jobsToReport = jobs.filter((j) => {
    if (!j.archived) return true;
    if (options.forceIncludeJobId && j.id === options.forceIncludeJobId) return true;
    const hasWorked = allWorkedCtxs.some((c) => c.job.id === j.id && c.includedInView);
    const hasSched = (includedScheduledByJob.get(j.id)?.length ?? 0) > 0;
    return hasWorked || hasSched;
  });

  const jobSummaries: JobPeriodSummary[] = [];
  let combinedGrossCents = 0n;
  let combinedScheduledForecastCents = 0n;
  let combinedPaidMinutes = 0n;
  let combinedEstimatedNetCents = 0n;
  let anyNetEnabled = false;
  let anyIncomplete = false;
  let missingRuleCount = 0;

  for (const job of jobsToReport) {
    const includedWorked = includedWorkedByJob.get(job.id) ?? [];
    const includedScheduled = includedScheduledByJob.get(job.id) ?? [];
    const otEntries = otAllocationsByJob.get(job.id) ?? [];

    let paidMinutes = 0n;
    let grossCents = 0n;
    const missingTags: string[] = [];

    for (const sc of includedWorked) {
      paidMinutes += sc.paidMinutes;
      grossCents += sc.grossBeforeOtCents;
      for (const tag of sc.missingRuleTags) {
        if (!missingTags.includes(tag)) missingTags.push(tag);
      }
    }

    let overtimeMinutes = 0n;
    let workedOtCents = 0n;
    for (const ot of otEntries) {
      overtimeMinutes += ot.ot15Minutes + ot.ot20Minutes;
      workedOtCents += ot.ot15PremiumCents + ot.ot20PremiumCents;
      grossCents += ot.ot15PremiumCents + ot.ot20PremiumCents;
    }

    let scheduledForecastCents = 0n;
    let scheduledMinutes = 0n;
    for (const sc of includedScheduled) {
      scheduledForecastCents += sc.grossBeforeOtCents;
      scheduledMinutes += sc.paidMinutes;
    }

    // Include signed incremental projected OT delta (including regular-rate dilution across pooled jobs!)
    const projectedOtEntries = otWithScheduledByJob.get(job.id) ?? [];
    let projectedOtCents = 0n;
    for (const ot of projectedOtEntries) {
      projectedOtCents += ot.ot15PremiumCents + ot.ot20PremiumCents;
    }
    scheduledForecastCents += projectedOtCents - workedOtCents;

    const components = aggregateJobComponents(includedWorked, otEntries);
    const periodsIncluded = jobWindows.get(job.id) ?? [];

    let periodScaleNum = BigInt(Math.max(1, periodsIncluded.length));
    let periodScaleDen = 1n;
    if (options.basis === 'earned_month' || options.basis === 'pay_period') {
      const scale = computeRationalPeriodScale(job, windowStart, windowEnd);
      periodScaleNum = scale.num;
      periodScaleDen = scale.den;
    }

    const breakTimeNeededShiftIds = [...(workedBreakIssues.get(job.id) ?? [])];
    const tagTimeNeededShiftIds = [...(workedTagIssues.get(job.id) ?? [])];
    const baseRateNeededShiftIds = [...(workedBaseRateIssues.get(job.id) ?? [])];
    const forecastBreakTimeNeededShiftIds = allScheduledCtxs.some(s => s.job.employerGroupId === job.employerGroupId)
      ? [...(forecastBreakIssues.get(job.id) ?? [])] : [];
    const overtimePoolConflict = paidMinutes > 0n || scheduledMinutes > 0n ? poolConflicts.get(job.employerGroupId) : undefined;
    const unresolvedWorkedPool = Boolean(overtimePoolConflict && paidMinutes > 0n);
    for (const id of [...breakTimeNeededShiftIds, ...forecastBreakTimeNeededShiftIds]) {
      if (shiftCalcById[id]) {
        shiftCalcById[id]!.incomplete = true;
        shiftCalcById[id]!.breakTimeNeeded = true;
      }
    }
    for (const id of tagTimeNeededShiftIds) {
      if (shiftCalcById[id]) {
        shiftCalcById[id]!.incomplete = true;
        shiftCalcById[id]!.tagTimeNeeded = true;
      }
    }
    for (const id of baseRateNeededShiftIds) {
      if (shiftCalcById[id]) {
        shiftCalcById[id]!.incomplete = true;
        shiftCalcById[id]!.baseRateNeeded = true;
      }
    }

    const incomplete =
      missingTags.length > 0 ||
      breakTimeNeededShiftIds.length > 0 ||
      tagTimeNeededShiftIds.length > 0 ||
      baseRateNeededShiftIds.length > 0 ||
      unresolvedWorkedPool;
    const netBreakdown = netProfile.enabled && !incomplete
      ? estimateJobNetPay(grossCents, job.id, netProfile, periodScaleNum, periodScaleDen)
      : null;

    if (incomplete) {
      anyIncomplete = true;
      missingRuleCount += missingTags.length;
    }

    combinedGrossCents += grossCents;
    combinedScheduledForecastCents += scheduledForecastCents;
    combinedPaidMinutes += paidMinutes;
    if (netBreakdown) {
      anyNetEnabled = true;
      combinedEstimatedNetCents += netBreakdown.estimatedNetCents;
    }

    jobSummaries.push({
      jobId: job.id,
      jobName: job.name,
      employer: job.employer,
      facility: job.facility,
      role: job.role,
      colorHex: job.colorHex,
      paidMinutes,
      regularMinutes: unresolvedWorkedPool || breakTimeNeededShiftIds.length || tagTimeNeededShiftIds.length || baseRateNeededShiftIds.length
        ? null
        : paidMinutes > overtimeMinutes ? paidMinutes - overtimeMinutes : 0n,
      overtimeMinutes,
      grossCents,
      scheduledForecastCents,
      scheduledMinutes,
      incomplete,
      missingRuleTags: missingTags,
      breakTimeNeededShiftIds,
      ...(tagTimeNeededShiftIds.length ? { tagTimeNeededShiftIds } : {}),
      ...(baseRateNeededShiftIds.length ? { baseRateNeededShiftIds } : {}),
      forecastBreakTimeNeededShiftIds,
      overtimePoolConflict,
      components,
      shiftCalculations: includedWorked,
      estimatedNetCents: netBreakdown ? netBreakdown.estimatedNetCents : null,
      netMissingInputs: netBreakdown ? netBreakdown.missingInputs : [],
      netBreakdown,
      payPeriodsIncluded: periodsIncluded,
      archived: job.archived,
    });
  }

  return {
    basis: options.basis,
    basisLabel,
    windowStart,
    windowEnd,
    combinedGrossCents,
    combinedScheduledForecastCents,
    combinedPaidMinutes,
    combinedEstimatedNetCents: anyNetEnabled && !anyIncomplete ? combinedEstimatedNetCents : null,
    incomplete: anyIncomplete,
    missingRuleCount,
    overlapWarnings,
    overlapOverflowCount: overlapOverflowCount > 0 ? overlapOverflowCount : undefined,
    jobs: jobSummaries,
    shiftCalcById,
  };
}
