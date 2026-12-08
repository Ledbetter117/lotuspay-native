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
  ymdToDayNum,
} from './dates';
import {
  computeWeightedOtPremiumCents,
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

/**
 * Resolves the effective hourly base rate (in exact cents) for a job on a given civil date.
 */
export function getBaseRateForDate(job: Job, ymd: string): bigint {
  if (job.rateHistory.length === 0) {
    return 0n;
  }
  const sorted = [...job.rateHistory].sort((a, b) =>
    a.effectiveDate.localeCompare(b.effectiveDate)
  );
  let chosen = sorted[0]!;
  for (const entry of sorted) {
    if (entry.effectiveDate <= ymd) {
      chosen = entry;
    } else {
      break;
    }
  }
  return chosen.baseRateCents;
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
  regularRateFlatBonusCents: bigint;
  hasNonBaseEligibleDiff: boolean;
}

/**
 * Calculates one shift against ONLY its own job's pay rules (strict rule isolation).
 */
export function calculateShiftDetail(shift: Shift, job: Job): InternalShiftCalcResult {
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
      regularRateFlatBonusCents: 0n,
      hasNonBaseEligibleDiff: false,
    };
  }

  const timeline = buildShiftTimeline(shift);
  const elapsedMinutes = BigInt(timeline.length);
  const clampedBreak = Math.min(Math.max(0, Math.round(shift.unpaidBreakMinutes)), timeline.length);
  const unpaidBreakMinutes = BigInt(clampedBreak);
  const paidMinutes = elapsedMinutes - unpaidBreakMinutes;
  const baseRateCents = getBaseRateForDate(job, shift.date);
  const baseAmountCents = rateMinutesToCents(baseRateCents, paidMinutes);

  const shiftLabel = `${formatDateShort(shift.date)} ${formatClock12h(shift.startTime)}–${formatClock12h(shift.endTime)}`;
  const breakDesc = clampedBreak > 0 ? ` (after ${clampedBreak}m unpaid break)` : '';

  const baseLine: PayComponentLine = {
    id: `${shift.id}:base`,
    ruleId: null,
    category: 'base',
    label: 'Base pay',
    minutes: paidMinutes,
    rateCentsPerHour: baseRateCents,
    amountCents: baseAmountCents,
    status: 'calculated',
    explanation: `${formatMinutesAsHours(paidMinutes)} hrs × ${formatCents(baseRateCents)}/hr on ${shiftLabel}${breakDesc}.`,
    shiftIds: [shift.id],
  };

  const candidates: RuleEvaluationCandidate[] = [];
  const activeRules = job.payRules.filter((r) => isRuleActiveOnDate(r, shift.date));

  // Pre-evaluate window match flags keyed by PayRule object reference (immune to duplicate rule.id!)
  const windowRuleFlags = new Map<PayRule, boolean[]>();
  const windowStackCount = new Array<number>(timeline.length).fill(0);
  const exactOverlapRules: PayRule[] = [];

  for (const rule of activeRules) {
    if (rule.kind === 'time_window' || rule.kind === 'holiday_date') {
      const flags = timeline.map((tm) =>
        rule.kind === 'time_window' ? minuteMatchesTimeWindow(tm, rule) : minuteMatchesHoliday(tm, rule)
      );
      windowRuleFlags.set(rule, flags);
      if ((rule.windowMode ?? 'exact_overlap') === 'exact_overlap') {
        exactOverlapRules.push(rule);
        for (let i = 0; i < flags.length; i++) {
          if (flags[i]) windowStackCount[i] = (windowStackCount[i] ?? 0) + 1;
        }
      }
    }
  }

  const sharedBreakMask = buildUnpaidBreakMask(
    timeline.length,
    clampedBreak,
    job.breakWindowPolicy,
    windowStackCount
  );

  // Proportional largest-remainder apportionment for exact-overlap rules when proportional policy is used
  const proportionalAdjustedByRule = new Map<PayRule, bigint>();
  if (job.breakWindowPolicy === 'proportional' && clampedBreak > 0 && timeline.length > 0 && paidMinutes > 0n) {
    const elapsedBig = BigInt(timeline.length);
    // Check if any pair of exact-overlap rules overlaps on the same minute
    let allDisjoint = true;
    for (let i = 0; i < timeline.length; i++) {
      if ((windowStackCount[i] ?? 0) > 1) {
        allDisjoint = false;
        break;
      }
    }
    if (allDisjoint && exactOverlapRules.length > 1) {
      // Largest-remainder method guarantees disjoint adjacent windows NEVER exceed paidMinutes!
      let totalRaw = 0n;
      const items = exactOverlapRules.map((rule) => {
        const flags = windowRuleFlags.get(rule)!;
        let raw = 0n;
        for (let i = 0; i < flags.length; i++) if (flags[i]) raw += 1n;
        totalRaw += raw;
        const num = raw * paidMinutes;
        return {
          rule,
          raw,
          floor: num / elapsedBig,
          rem: num % elapsedBig,
        };
      });
      const targetTotal = roundHalfUpDiv(totalRaw * paidMinutes, elapsedBig);
      let assigned = items.reduce((acc, it) => acc + it.floor, 0n);
      const sorted = [...items].sort((a, b) => (b.rem > a.rem ? 1 : b.rem < a.rem ? -1 : 0));
      for (const it of sorted) {
        if (assigned < targetTotal) {
          it.floor += 1n;
          assigned += 1n;
        }
      }
      for (const it of items) {
        proportionalAdjustedByRule.set(it.rule, it.floor);
      }
    }
  }

  const getWindowQualMinutes = (rule: PayRule): bigint => {
    const flags = windowRuleFlags.get(rule)!;
    const elapsed = timeline.length;
    if (elapsed === 0 || paidMinutes <= 0n) return 0n;
    let rawMatches = 0;
    for (let i = 0; i < elapsed; i++) if (flags[i]) rawMatches++;
    if (rawMatches === 0) return 0n;

    const mode = rule.windowMode ?? 'exact_overlap';
    if (mode === 'majority_shift') {
      return rawMatches * 2 >= elapsed ? paidMinutes : 0n;
    }
    if (clampedBreak === 0) return BigInt(rawMatches);
    if (job.breakWindowPolicy === 'proportional') {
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
      if (qualMins <= 0n) continue;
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

      if (amount > 0n) {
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
        if (amount <= 0n) continue;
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
        if (amount <= 0n) continue;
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

  // 3. Resolve stacking vs. replace_lower_in_group exclusion groups
  const winners: RuleEvaluationCandidate[] = [];
  const exclusiveGroups = new Map<string, RuleEvaluationCandidate[]>();

  for (const cand of candidates) {
    if (cand.rule.stacking === 'replace_lower_in_group' && cand.rule.exclusionGroup) {
      const grp = cand.rule.exclusionGroup.trim().toLowerCase();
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

  const components: PayComponentLine[] = [baseLine, ...winners.map((w) => w.line), ...unsetLines];

  let grossBeforeOtCents = baseAmountCents;
  let regularRateHourlyEligibleCents = baseAmountCents;
  let regularRateFlatBonusCents = 0n;
  let hasNonBaseEligibleDiff = false;

  for (const w of winners) {
    grossBeforeOtCents += w.line.amountCents;
    if (w.includeInRegularRate) {
      hasNonBaseEligibleDiff = true;
      if (w.isFlatBonus) {
        regularRateFlatBonusCents += w.line.amountCents;
      } else {
        regularRateHourlyEligibleCents += w.line.amountCents;
      }
    }
  }

  return {
    calc: {
      shiftId: shift.id,
      jobId: shift.jobId,
      date: shift.date,
      status: shift.status,
      elapsedMinutes,
      unpaidBreakMinutes,
      paidMinutes,
      baseRateCents,
      grossBeforeOtCents,
      incomplete: missingRuleTags.length > 0,
      missingRuleTags,
      components,
    },
    regularRateHourlyEligibleCents,
    regularRateFlatBonusCents,
    hasNonBaseEligibleDiff,
  };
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
}

interface WorkedShiftCtx {
  shift: Shift;
  job: Job;
  calc: ShiftCalculation;
  regularRateHourlyEligibleCents: bigint;
  regularRateFlatBonusCents: bigint;
  hasNonBaseEligibleDiff: boolean;
  includedInView: boolean;
}

/**
 * Computes employer-isolated overtime across FULL workweeks (or 14-day 8-and-80 periods).
 * - Normalizes canonical (policy, workweekStartDay, anchor) per employerGroupId so pooled jobs always pool cleanly!
 * - Telescopes OT cents chronologically across ALL shifts in the bucket BEFORE filtering by includedInView,
 *   guaranteeing exact 0-cent conservation across month boundaries!
 * - Applies CA Alvarado v. Dart Container formula for flat bonuses in california_daily + CA § 556 7th-day exemption!
 */
function computeEmployerOvertimeAllocations(
  allWorkedCtxs: WorkedShiftCtx[],
  allJobs: Job[]
): Map<string, OtAllocationEntry[]> {
  const byJob = new Map<string, OtAllocationEntry[]>();

  // Canonical employer-group OT configuration (first active job, falling back to first job in group)
  const groupConfig = new Map<
    string,
    { policy: Job['overtimePolicy']; workweekStartDay: number; payPeriodAnchorDate: string }
  >();
  const orderedJobs = [...allJobs].sort((a, b) => Number(Boolean(a.archived)) - Number(Boolean(b.archived)));
  for (const j of orderedJobs) {
    if (!groupConfig.has(j.employerGroupId)) {
      groupConfig.set(j.employerGroupId, {
        policy: j.overtimePolicy,
        workweekStartDay: j.workweekStartDay,
        payPeriodAnchorDate: j.payPeriodAnchorDate,
      });
    }
  }

  const buckets = new Map<
    string,
    {
      policy: Job['overtimePolicy'];
      periodStart: string;
      periodEnd: string;
      items: WorkedShiftCtx[];
    }
  >();

  for (const ctx of allWorkedCtxs) {
    const cfg = groupConfig.get(ctx.job.employerGroupId) ?? {
      policy: ctx.job.overtimePolicy,
      workweekStartDay: ctx.job.workweekStartDay,
      payPeriodAnchorDate: ctx.job.payPeriodAnchorDate,
    };
    if (cfg.policy === 'none') continue;

    const period =
      cfg.policy === 'healthcare_8_80'
        ? getAlignedPeriodRange(ctx.shift.date, cfg.payPeriodAnchorDate, 14)
        : getWorkweekRange(ctx.shift.date, cfg.workweekStartDay);

    const key = `${ctx.job.employerGroupId}|${period.startDate}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        policy: cfg.policy,
        periodStart: period.startDate,
        periodEnd: period.endDate,
        items: [],
      };
      buckets.set(key, bucket);
    }
    bucket.items.push(ctx);
  }

  for (const [, bucket] of buckets) {
    bucket.items.sort((a, b) => {
      const d = a.shift.date.localeCompare(b.shift.date);
      if (d !== 0) return d;
      const t = a.shift.startTime.localeCompare(b.shift.startTime);
      if (t !== 0) return t;
      return a.shift.id.localeCompare(b.shift.id);
    });

    let totalPaidMinutes = 0n;
    let totalHourlyEligibleCents = 0n;
    let totalFlatBonusCents = 0n;
    let anyNonBaseEligibleDiff = false;

    for (const item of bucket.items) {
      totalPaidMinutes += item.calc.paidMinutes;
      totalHourlyEligibleCents += item.regularRateHourlyEligibleCents;
      totalFlatBonusCents += item.regularRateFlatBonusCents;
      if (item.hasNonBaseEligibleDiff) anyNonBaseEligibleDiff = true;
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
        const arr = byDay.get(item.shift.date) ?? [];
        arr.push(item);
        byDay.set(item.shift.date, arr);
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
        const arr = byDay.get(item.shift.date) ?? [];
        arr.push(item);
        byDay.set(item.shift.date, arr);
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
    const hourlyBasisCents = useAlvarado
      ? totalHourlyEligibleCents
      : totalHourlyEligibleCents + totalFlatBonusCents;

    const regularRateCentsPerHour = roundHalfUpDiv(
      (totalHourlyEligibleCents + totalFlatBonusCents) * 60n,
      totalPaidMinutes
    );

    const calcCumOt15Cents = (cumMins: bigint): bigint => {
      if (cumMins <= 0n) return 0n;
      const hourlyPart = computeWeightedOtPremiumCents(
        hourlyBasisCents,
        totalPaidMinutes,
        cumMins,
        1n,
        2n
      ).otPremiumCents;
      if (!useAlvarado) return hourlyPart;
      // CA Alvarado: flat bonus / non-OT hrs * 1.5x * ot15 hrs
      const flatPart = roundHalfUpDiv(totalFlatBonusCents * cumMins * 3n, nonOtMinutes * 2n);
      return hourlyPart + flatPart;
    };

    const calcCumOt20Cents = (cumMins: bigint): bigint => {
      if (cumMins <= 0n) return 0n;
      const hourlyPart = computeWeightedOtPremiumCents(
        hourlyBasisCents,
        totalPaidMinutes,
        cumMins,
        1n,
        1n
      ).otPremiumCents;
      if (!useAlvarado) return hourlyPart;
      // CA Alvarado: flat bonus / non-OT hrs * 2.0x * ot20 hrs
      const flatPart = roundHalfUpDiv(totalFlatBonusCents * cumMins * 2n, nonOtMinutes);
      return hourlyPart + flatPart;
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
        const next15Cents = calcCumOt15Cents(cum15);
        delta15 = next15Cents - prev15Cents;
        prev15Cents = next15Cents;
      }
      if (m20 > 0n) {
        cum20 += m20;
        const next20Cents = calcCumOt20Cents(cum20);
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
      cur.shiftIds.push(item.shift.id);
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
      const exactHalf = !ot.usedAlvarado && ot.regularRateCentsPerHour % 2n === 0n;
      merged.set(`ot15:${otIdx++}`, {
        id: `ot15:${ot.jobId}:${otIdx}`,
        ruleId: null,
        category: 'overtime',
        label: 'Overtime premium (0.5×)',
        minutes: ot.ot15Minutes,
        rateCentsPerHour: exactHalf ? ot.regularRateCentsPerHour / 2n : null,
        amountCents: ot.ot15PremiumCents,
        status: 'calculated',
        explanation: ot.usedAlvarado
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
  const includedScheduledByJob = new Map<string, ShiftCalculation[]>();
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

    if (shift.status === 'worked') {
      const detail = calculateShiftDetail(shift, job);
      if (included) shiftCalcById[shift.id] = detail.calc;
      allWorkedCtxs.push({
        shift,
        job,
        calc: detail.calc,
        regularRateHourlyEligibleCents: detail.regularRateHourlyEligibleCents,
        regularRateFlatBonusCents: detail.regularRateFlatBonusCents,
        hasNonBaseEligibleDiff: detail.hasNonBaseEligibleDiff,
        includedInView: included,
      });
    } else if (shift.status === 'scheduled') {
      const detail = calculateShiftDetail(shift, job);
      if (included) shiftCalcById[shift.id] = detail.calc;
      allScheduledCtxs.push({
        shift,
        job,
        calc: detail.calc,
        regularRateHourlyEligibleCents: detail.regularRateHourlyEligibleCents,
        regularRateFlatBonusCents: detail.regularRateFlatBonusCents,
        hasNonBaseEligibleDiff: detail.hasNonBaseEligibleDiff,
        includedInView: included,
      });
      if (included) {
        const list = includedScheduledByJob.get(job.id) ?? [];
        list.push(detail.calc);
        includedScheduledByJob.set(job.id, list);
      }
    }
  }

  const otAllocationsByJob = computeEmployerOvertimeAllocations(allWorkedCtxs, jobs);
  const otWithScheduledByJob =
    allScheduledCtxs.length > 0
      ? computeEmployerOvertimeAllocations([...allWorkedCtxs, ...allScheduledCtxs], jobs)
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
    const includedWorked = allWorkedCtxs
      .filter((c) => c.job.id === job.id && c.includedInView)
      .map((c) => c.calc);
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

    // Include incremental projected OT whenever scheduled shifts push this job (or its pooled group) into extra OT!
    const projectedOtEntries = otWithScheduledByJob.get(job.id) ?? [];
    let projectedOtCents = 0n;
    for (const ot of projectedOtEntries) {
      projectedOtCents += ot.ot15PremiumCents + ot.ot20PremiumCents;
    }
    if (projectedOtCents > workedOtCents) {
      scheduledForecastCents += projectedOtCents - workedOtCents;
    }

    const components = aggregateJobComponents(includedWorked, otEntries);
    const periodsIncluded = jobWindows.get(job.id) ?? [];

    let periodScaleNum = BigInt(Math.max(1, periodsIncluded.length));
    let periodScaleDen = 1n;
    if (options.basis === 'earned_month' || options.basis === 'pay_period') {
      const scale = computeRationalPeriodScale(job, windowStart, windowEnd);
      periodScaleNum = scale.num;
      periodScaleDen = scale.den;
    }

    const netBreakdown = netProfile.enabled
      ? estimateJobNetPay(grossCents, job.id, netProfile, periodScaleNum, periodScaleDen)
      : null;

    const incomplete = missingTags.length > 0;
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
      regularMinutes: paidMinutes > overtimeMinutes ? paidMinutes - overtimeMinutes : 0n,
      overtimeMinutes,
      grossCents,
      scheduledForecastCents,
      scheduledMinutes,
      incomplete,
      missingRuleTags: missingTags,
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
    combinedEstimatedNetCents: anyNetEnabled ? combinedEstimatedNetCents : null,
    incomplete: anyIncomplete,
    missingRuleCount,
    overlapWarnings,
    overlapOverflowCount: overlapOverflowCount > 0 ? overlapOverflowCount : undefined,
    jobs: jobSummaries,
    shiftCalcById,
  };
}
