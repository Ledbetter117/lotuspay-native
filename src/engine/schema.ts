import { z } from 'zod';
z.config({ jitless: true });
import {
  centsToPlainDecimal,
  parseDollarsToCents,
  parseMultiplierToBps,
  parseSignedDollarsToCents,
} from './money';
import {
  addDays,
  computeWallElapsedMinutes,
  isWithinPayrollYearRange,
  parseDateYmd,
  parseTimeToMinutes,
  validateTimedBreaks,
} from './dates';
import type {
  AppStateData,
  Job,
  JobDeductionSettings,
  PayRule,
  PaycheckRecord,
  Shift,
} from './types';

const NATIVE_BACKUP_MSG = 'Open this native backup in the iPhone app.';

const tzFormatterCache = new Map<string, Intl.DateTimeFormat | null>();

function getTzFormatter(timeZoneID: string): Intl.DateTimeFormat | null {
  if (tzFormatterCache.has(timeZoneID)) return tzFormatterCache.get(timeZoneID)!;
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZoneID,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    tzFormatterCache.set(timeZoneID, fmt);
    return fmt;
  } catch {
    tzFormatterCache.set(timeZoneID, null);
    return null;
  }
}

function localAsUtcMs(fmt: Intl.DateTimeFormat, utcMs: number): number {
  let y = 0;
  let m = 0;
  let d = 0;
  let h = 0;
  let mn = 0;
  for (const part of fmt.formatToParts(new Date(utcMs))) {
    if (part.type === 'year') y = Number(part.value);
    else if (part.type === 'month') m = Number(part.value);
    else if (part.type === 'day') d = Number(part.value);
    else if (part.type === 'hour') h = Number(part.value) % 24;
    else if (part.type === 'minute') mn = Number(part.value);
  }
  return Date.UTC(y, m - 1, d, h, mn);
}

function resolveUniqueInstantMs(ymd: string, minuteOfDay: number, fmt: Intl.DateTimeFormat): number | null {
  const { year, month, day } = parseDateYmd(ymd);
  const nominalMs = Date.UTC(year, month - 1, day, 0, minuteOfDay);
  const offsets = new Set<number>();
  for (let probeHours = -36; probeHours <= 36; probeHours += 6) {
    const probeMs = nominalMs + probeHours * 3_600_000;
    offsets.add(localAsUtcMs(fmt, probeMs) - probeMs);
  }
  const candidates: number[] = [];
  for (const off of offsets) {
    const cand = nominalMs - off;
    if (localAsUtcMs(fmt, cand) === nominalMs && !candidates.includes(cand)) {
      candidates.push(cand);
    }
  }
  return candidates.length === 1 ? candidates[0]! : null;
}

/**
 * Resolves an unambiguous IANA timeZoneID on a native shift to its exact DST delta
 * (zonedElapsed - wallElapsed, in minutes). Returns null if the zone is invalid,
 * either endpoint falls in a DST gap or repeated hour, or delta exceeds ±120 min.
 */
function resolveZonedDstDelta(
  date: string,
  startTime: string,
  endTime: string,
  timeZoneID: string
): number | null {
  const fmt = getTzFormatter(timeZoneID);
  if (!fmt) return null;
  try {
    const startMin = parseTimeToMinutes(startTime, false);
    const endMin = parseTimeToMinutes(endTime, true);
    const wallElapsed = computeWallElapsedMinutes(startTime, endTime);
    const endDate = endMin <= startMin ? addDays(date, 1) : date;
    const fromUtc = resolveUniqueInstantMs(date, startMin, fmt);
    const toUtc = resolveUniqueInstantMs(endDate, endMin, fmt);
    if (fromUtc === null || toUtc === null) return null;
    const zonedElapsed = (toUtc - fromUtc) / 60_000;
    if (!Number.isInteger(zonedElapsed) || zonedElapsed <= 0 || zonedElapsed > 2880) return null;
    const delta = zonedElapsed - wallElapsed;
    if (delta < -120 || delta > 120) return null;
    return delta;
  } catch {
    return null;
  }
}

export const FORBIDDEN_PROTO_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
]);

const EXACT_YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const EXACT_HHMM_RE = /^\d{2}:\d{2}$/;

const safeIdSchema = z
  .string()
  .min(1)
  .max(80)
  .refine(
    (s) => s === s.trim() && !FORBIDDEN_PROTO_KEYS.has(s),
    'Invalid or reserved identifier'
  );

const safeTagKeySchema = z
  .string()
  .min(1)
  .max(60)
  .refine(
    (s) => !FORBIDDEN_PROTO_KEYS.has(s.trim().toLowerCase()),
    'Reserved tag key'
  );

const ymdSchema = z.string().refine((v) => {
  if (!EXACT_YMD_RE.test(v)) return false;
  return isWithinPayrollYearRange(v);
}, 'Must be a valid YYYY-MM-DD calendar date (1900–2200) with no extra spaces');

const startTimeSchema = z.string().refine((v) => {
  if (!EXACT_HHMM_RE.test(v)) return false;
  try {
    parseTimeToMinutes(v, false);
    return true;
  } catch {
    return false;
  }
}, 'Must be a valid HH:MM start time (00:00–23:59)');

const endTimeSchema = z.string().refine((v) => {
  if (!EXACT_HHMM_RE.test(v)) return false;
  try {
    parseTimeToMinutes(v, true);
    return true;
  } catch {
    return false;
  }
}, 'Must be a valid HH:MM end time (00:00–24:00)');

const moneyDecimalSchema = z.string().refine((v) => {
  if (v !== v.trim()) return false;
  try {
    parseDollarsToCents(v);
    return true;
  } catch {
    return false;
  }
}, 'Must be a non-negative plain decimal dollar amount (max 2 decimals)');

const signedMoneyDecimalSchema = z.string().refine((v) => {
  if (v !== v.trim()) return false;
  try {
    parseSignedDollarsToCents(v);
    return true;
  } catch {
    return false;
  }
}, 'Must be a valid decimal dollar amount');

const multiplierDecimalSchema = z.string().refine((v) => {
  if (v !== v.trim()) return false;
  try {
    parseMultiplierToBps(v);
    return true;
  } catch {
    return false;
  }
}, 'Must be a multiplier >= 1.0');

const rateHistoryJsonSchema = z.object({
  effectiveDate: ymdSchema,
  baseRate: moneyDecimalSchema,
  note: z.string().max(120).optional(),
});

const payRuleJsonSchema = z.object({
  id: safeIdSchema,
  name: z.string().min(1).max(80),
  kind: z.enum(['time_window', 'tag_hourly', 'tag_multiplier', 'holiday_date', 'flat_shift']),
  tagKey: safeTagKeySchema.optional(),
  ratePerHour: moneyDecimalSchema.optional(),
  multiplier: multiplierDecimalSchema.optional(),
  flatAmount: moneyDecimalSchema.optional(),
  daysOfWeek: z
    .array(z.number().int().min(0).max(6))
    .min(1)
    .max(7)
    .refine((arr) => new Set(arr).size === arr.length, 'daysOfWeek cannot contain duplicates')
    .optional(),
  windowStartMin: z.number().int().min(0).max(1439).optional(),
  windowEndMin: z.number().int().min(0).max(1440).optional(),
  spanStartDay: z.number().int().min(0).max(6).optional(),
  spanEndDay: z.number().int().min(0).max(6).optional(),
  windowMode: z.enum(['exact_overlap', 'majority_shift']).optional(),
  holidayDates: z.array(ymdSchema).max(60).optional(),
  stacking: z.enum(['stack', 'replace_lower_in_group']),
  exclusionGroup: z.string().max(60).optional(),
  includeInRegularRate: z.boolean(),
  effectiveDate: ymdSchema.optional(),
  sourceNote: z.string().max(200).optional(),
}).refine(
  (r) => (r.spanStartDay === undefined) === (r.spanEndDay === undefined),
  'spanStartDay and spanEndDay must both be set together'
).refine(
  (r) => r.spanStartDay !== undefined || (r.windowStartMin === undefined) === (r.windowEndMin === undefined),
  'windowStartMin and windowEndMin must both be set together'
);

const jobJsonSchema = z.object({
  id: safeIdSchema,
  name: z.string().min(1).max(80),
  employer: z.string().min(1).max(80),
  employerGroupId: safeIdSchema,
  facility: z.string().max(80),
  role: z.string().max(80),
  employmentType: z.string().max(40),
  colorSwatchId: z.string().max(40),
  colorHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  state: z.string().length(2),
  rateHistory: z.array(rateHistoryJsonSchema).min(1).max(50),
  payPeriodCadence: z.enum(['weekly', 'biweekly', 'semimonthly', 'monthly']),
  payPeriodAnchorDate: ymdSchema,
  paydayOffsetDays: z.number().int().min(0).max(31),
  workweekStartDay: z.number().int().min(0).max(6),
  overtimePolicy: z.enum(['flsa_40', 'healthcare_8_80', 'california_daily', 'none']),
  breakWindowPolicy: z.enum(['non_window_first', 'proportional', 'midpoint']),
  payRules: z.array(payRuleJsonSchema).max(60),
  archived: z.boolean().optional(),
});

const shiftTagJsonSchema = z.object({
  tagKey: safeTagKeySchema,
  label: z.string().min(1).max(60),
  minutes: z.number().int().min(0).max(1440).optional(),
});

const shiftJsonSchema = z.object({
  id: safeIdSchema,
  jobId: safeIdSchema,
  date: ymdSchema,
  startTime: startTimeSchema,
  endTime: endTimeSchema,
  unpaidBreakMinutes: z.number().int().min(0).max(480),
  timedBreaks: z.array(z.object({
    offsetMinutes: z.number().int().min(0).max(1559), minutes: z.number().int().min(1).max(480),
  }).strict()).max(480).optional(),
  timeZoneID: z.string().max(100).optional(),
  startFold: z.number().int().min(0).max(1).optional(),
  endFold: z.number().int().min(0).max(1).optional(),
  tags: z.array(shiftTagJsonSchema).max(20),
  status: z.enum(['worked', 'scheduled', 'cancelled']),
  dstAdjustmentMinutes: z.number().int().min(-120).max(120).optional(),
  notes: z.string().max(300).optional(),
});

const paycheckJsonSchema = z.object({
  id: safeIdSchema,
  jobId: safeIdSchema,
  periodStart: ymdSchema,
  periodEnd: ymdSchema,
  payday: ymdSchema,
  amountType: z.enum(['gross', 'net']),
  actualAmount: signedMoneyDecimalSchema,
  notes: z.string().max(300).optional(),
  createdAt: z.string().min(1).max(64),
});

const jobDeductionJsonSchema = z.object({
  preTaxRetirementBps: z.number().int().min(0).max(10000),
  preTaxFixedPerPeriod: moneyDecimalSchema,
  postTaxFixedPerPeriod: moneyDecimalSchema,
});

const netProfileJsonSchema = z.object({
  enabled: z.boolean(),
  filingStatus: z.enum(['single', 'married_joint', 'head_of_household']),
  federalWithholdingBps: z.number().int().min(0).max(6000),
  stateWithholdingBps: z.number().int().min(0).max(2000),
  includeFica: z.boolean(),
  perJobDeductions: z.record(z.string(), jobDeductionJsonSchema),
});

const safeAuditIdSchema = z
  .string()
  .min(1)
  .max(160)
  .refine(
    (s) => s === s.trim() && !FORBIDDEN_PROTO_KEYS.has(s),
    'Invalid or reserved audit identifier'
  );

const historicalEstimateJsonSchema = z.object({
  id: safeAuditIdSchema,
  employerGroupId: safeIdSchema,
  periodStart: ymdSchema,
  periodEnd: ymdSchema,
  shiftIDs: z.array(safeIdSchema).max(5000).refine(
    (ids) => new Set(ids).size === ids.length,
    'Duplicate shiftID in historicalEstimate'
  ),
  amountCents: z.number().int(),
  origin: z.string().min(1).max(200),
  ruleVersion: z.string().min(1).max(200),
}).refine((e) => e.periodStart <= e.periodEnd, 'periodStart must be <= periodEnd');

const payCorrectionJsonSchema = z.object({
  id: safeAuditIdSchema,
  employerGroupId: safeIdSchema,
  periodStart: ymdSchema,
  periodEnd: ymdSchema,
  shiftIDs: z.array(safeIdSchema).max(5000).refine(
    (ids) => new Set(ids).size === ids.length,
    'Duplicate shiftID in correction'
  ),
  oldCents: z.number().int(),
  newCents: z.number().int(),
  reason: z.string().min(1).max(500),
  origin: z.string().min(1).max(200),
  oldRuleVersion: z.string().min(1).max(200),
  newRuleVersion: z.string().min(1).max(200),
}).refine((c) => c.periodStart <= c.periodEnd, 'periodStart must be <= periodEnd');

export const appStateJsonSchema = z
  .object({
    schemaVersion: z.union([z.literal(1), z.literal(2)]),
    format: z.string().optional(),
    corrections: z.array(payCorrectionJsonSchema).max(5000).optional(),
    historicalEstimates: z.array(historicalEstimateJsonSchema).max(5000).optional(),
    revision: z.number().int().min(0).optional(),
    exportedAt: z.string().optional(),
    theme: z.enum(['lotus-dawn', 'lavender-lotus', 'jade-pond', 'moonlit-lotus']),
    defaultState: z.string().length(2),
    jobs: z.array(jobJsonSchema).max(50),
    shifts: z.array(shiftJsonSchema).max(5000),
    paychecks: z.array(paycheckJsonSchema).max(1000),
    netProfile: netProfileJsonSchema,
    isDemoData: z.boolean(),
  })
  .superRefine((val, ctx) => {
    const isNativeV2 = val.schemaVersion === 2 && val.format === 'lotuspay-native';
    const isWebV2 = val.schemaVersion === 2 && val.format === 'lotuspay-web';
    if (val.schemaVersion === 2 && !isWebV2 && !isNativeV2) {
      ctx.addIssue({ code: 'custom', message: NATIVE_BACKUP_MSG });
    }
    if (val.schemaVersion === 1) {
      if (val.format !== undefined || val.corrections !== undefined || val.historicalEstimates !== undefined) {
        ctx.addIssue({ code: 'custom', message: NATIVE_BACKUP_MSG });
      }
    }
    if (isWebV2 && (val.corrections !== undefined || val.historicalEstimates !== undefined)) {
      ctx.addIssue({ code: 'custom', message: NATIVE_BACKUP_MSG });
    }
    if (val.corrections && new Set(val.corrections.map((c) => c.id)).size !== val.corrections.length) {
      ctx.addIssue({ code: 'custom', message: 'Duplicate correction id', path: ['corrections'] });
    }
    if (
      val.historicalEstimates &&
      new Set(val.historicalEstimates.map((h) => h.id)).size !== val.historicalEstimates.length
    ) {
      ctx.addIssue({ code: 'custom', message: 'Duplicate historicalEstimate id', path: ['historicalEstimates'] });
    }
    const jobIds = new Set<string>();
    for (let i = 0; i < val.jobs.length; i++) {
      const j = val.jobs[i]!;
      if (jobIds.has(j.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate job id "${j.id}"`,
          path: ['jobs', i, 'id'],
        });
      }
      jobIds.add(j.id);

      const ruleIds = new Set<string>();
      for (let rIdx = 0; rIdx < j.payRules.length; rIdx++) {
        const rid = j.payRules[rIdx]!.id;
        if (ruleIds.has(rid)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Duplicate pay rule id "${rid}" on job "${j.name}"`,
            path: ['jobs', i, 'payRules', rIdx, 'id'],
          });
        }
        ruleIds.add(rid);
      }

      const rateDates = new Set<string>();
      for (let hIdx = 0; hIdx < j.rateHistory.length; hIdx++) {
        const eff = j.rateHistory[hIdx]!.effectiveDate;
        if (rateDates.has(eff)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Duplicate rate effectiveDate "${eff}" on job "${j.name}"`,
            path: ['jobs', i, 'rateHistory', hIdx, 'effectiveDate'],
          });
        }
        rateDates.add(eff);
      }
    }

    const shiftIds = new Set<string>();
    for (let i = 0; i < val.shifts.length; i++) {
      const s = val.shifts[i]!;
      let tzDelta = 0;
      if (s.timeZoneID !== undefined || s.startFold !== undefined || s.endFold !== undefined) {
        if (!isNativeV2 || s.startFold !== undefined || s.endFold !== undefined || s.dstAdjustmentMinutes !== undefined) {
          ctx.addIssue({ code: 'custom', message: NATIVE_BACKUP_MSG, path: ['shifts', i] });
        } else if (s.timeZoneID !== undefined) {
          const resolved = resolveZonedDstDelta(s.date, s.startTime, s.endTime, s.timeZoneID);
          if (resolved === null) {
            ctx.addIssue({ code: 'custom', message: NATIVE_BACKUP_MSG, path: ['shifts', i, 'timeZoneID'] });
          } else {
            tzDelta = resolved;
          }
        }
      }
      const effectiveDst = s.dstAdjustmentMinutes ?? (tzDelta !== 0 ? tzDelta : undefined);
      const elapsed = Math.max(0, computeWallElapsedMinutes(s.startTime, s.endTime) + (effectiveDst ?? 0));
      if (s.unpaidBreakMinutes > elapsed) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Unpaid break exceeds shift duration.',
          path: ['shifts', i, 'unpaidBreakMinutes'],
        });
      }
      if (s.timedBreaks !== undefined) {
        if (val.schemaVersion === 1) {
          ctx.addIssue({
            code: 'custom',
            message: 'Timed breaks require a version 2 backup.',
            path: ['shifts', i, 'timedBreaks'],
          });
        } else if (s.timedBreaks.length > 0) {
          const timingError = validateTimedBreaks({ ...s, dstAdjustmentMinutes: effectiveDst });
          if (timingError) {
            ctx.addIssue({ code: 'custom', message: timingError, path: ['shifts', i, 'timedBreaks'] });
          }
        } else if (s.unpaidBreakMinutes > 0) {
          ctx.addIssue({
            code: 'custom',
            message: 'Timed breaks must add up to the total unpaid break minutes.',
            path: ['shifts', i, 'timedBreaks'],
          });
        }
      }
      if (shiftIds.has(s.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate shift id "${s.id}"`,
          path: ['shifts', i, 'id'],
        });
      }
      shiftIds.add(s.id);
      if (!jobIds.has(s.jobId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Shift "${s.id}" references unknown jobId "${s.jobId}"`,
          path: ['shifts', i, 'jobId'],
        });
      }
    }

    const paycheckIds = new Set<string>();
    for (let i = 0; i < val.paychecks.length; i++) {
      const p = val.paychecks[i]!;
      if (paycheckIds.has(p.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate paycheck id "${p.id}"`,
          path: ['paychecks', i, 'id'],
        });
      }
      paycheckIds.add(p.id);
      if (!jobIds.has(p.jobId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Paycheck "${p.id}" references unknown jobId "${p.jobId}"`,
          path: ['paychecks', i, 'jobId'],
        });
      }
      if (p.periodStart > p.periodEnd) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Paycheck "${p.id}" has periodStart after periodEnd`,
          path: ['paychecks', i, 'periodEnd'],
        });
      }
    }

    for (const dedJobId of Object.keys(val.netProfile.perJobDeductions)) {
      if (FORBIDDEN_PROTO_KEYS.has(dedJobId)) continue;
      if (!jobIds.has(dedJobId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Deduction references unknown jobId "${dedJobId}"`,
          path: ['netProfile', 'perJobDeductions', dedJobId],
        });
      }
    }
  });

export type SerializedAppState = z.infer<typeof appStateJsonSchema>;

function bpsToMultiplierString(bps: bigint): string {
  const whole = bps / 10000n;
  const frac = (bps % 10000n).toString().padStart(4, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}.0`;
}

export function serializeAppState(state: AppStateData): SerializedAppState {
  const perJobDeductions: SerializedAppState['netProfile']['perJobDeductions'] = Object.create(
    null
  ) as SerializedAppState['netProfile']['perJobDeductions'];
  const validJobIds = new Set(state.jobs.map((j) => j.id));
  for (const [jobId, ded] of Object.entries(state.netProfile.perJobDeductions)) {
    if (FORBIDDEN_PROTO_KEYS.has(jobId) || jobId.length > 80 || !validJobIds.has(jobId)) continue;
    perJobDeductions[jobId] = {
      preTaxRetirementBps: ded.preTaxRetirementBps,
      preTaxFixedPerPeriod: centsToPlainDecimal(ded.preTaxFixedPerPeriodCents),
      postTaxFixedPerPeriod: centsToPlainDecimal(ded.postTaxFixedPerPeriodCents),
    };
  }

  const cleanShifts: Shift[] = state.shifts.map((s) => {
    if (s.timedBreaks && s.timedBreaks.length === 0) {
      const { timedBreaks: _empty, ...rest } = s;
      return rest;
    }
    return s;
  });
  const hasNativeAudit =
    (state.corrections !== undefined && state.corrections.length > 0) ||
    (state.historicalEstimates !== undefined && state.historicalEstimates.length > 0);
  const hasTimedBreaks = cleanShifts.some((s) => s.timedBreaks && s.timedBreaks.length > 0);

  return {
    ...(hasNativeAudit
      ? {
          schemaVersion: 2 as const,
          format: 'lotuspay-native',
          ...(state.corrections?.length ? { corrections: state.corrections } : {}),
          ...(state.historicalEstimates?.length ? { historicalEstimates: state.historicalEstimates } : {}),
        }
      : hasTimedBreaks
        ? { schemaVersion: 2 as const, format: 'lotuspay-web' }
        : { schemaVersion: 1 as const }),
    revision: state.revision ?? 0,
    exportedAt: new Date().toISOString(),
    theme: state.theme,
    defaultState: state.defaultState,
    isDemoData: state.isDemoData,
    jobs: state.jobs.map((j) => ({
      id: j.id,
      name: j.name,
      employer: j.employer,
      employerGroupId: j.employerGroupId,
      facility: j.facility,
      role: j.role,
      employmentType: j.employmentType,
      colorSwatchId: j.colorSwatchId,
      colorHex: j.colorHex,
      state: j.state,
      rateHistory: j.rateHistory.map((r) => ({
        effectiveDate: r.effectiveDate,
        baseRate: centsToPlainDecimal(r.baseRateCents),
        note: r.note,
      })),
      payPeriodCadence: j.payPeriodCadence,
      payPeriodAnchorDate: j.payPeriodAnchorDate,
      paydayOffsetDays: j.paydayOffsetDays,
      workweekStartDay: j.workweekStartDay,
      overtimePolicy: j.overtimePolicy,
      breakWindowPolicy: j.breakWindowPolicy,
      archived: j.archived,
      payRules: j.payRules.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        tagKey: r.tagKey,
        ratePerHour: r.rateCentsPerHour !== undefined ? centsToPlainDecimal(r.rateCentsPerHour) : undefined,
        multiplier: r.multiplierBps !== undefined ? bpsToMultiplierString(r.multiplierBps) : undefined,
        flatAmount: r.flatCents !== undefined ? centsToPlainDecimal(r.flatCents) : undefined,
        daysOfWeek: r.daysOfWeek,
        windowStartMin: r.windowStartMin,
        windowEndMin: r.windowEndMin,
        spanStartDay: r.spanStartDay,
        spanEndDay: r.spanEndDay,
        windowMode: r.windowMode,
        holidayDates: r.holidayDates,
        stacking: r.stacking,
        exclusionGroup: r.exclusionGroup,
        includeInRegularRate: r.includeInRegularRate,
        effectiveDate: r.effectiveDate,
        sourceNote: r.sourceNote,
      })),
    })),
    shifts: cleanShifts,
    paychecks: state.paychecks.map((p) => ({
      id: p.id,
      jobId: p.jobId,
      periodStart: p.periodStart,
      periodEnd: p.periodEnd,
      payday: p.payday,
      amountType: p.amountType,
      actualAmount: centsToPlainDecimal(p.actualCents),
      notes: p.notes,
      createdAt: p.createdAt,
    })),
    netProfile: {
      enabled: state.netProfile.enabled,
      filingStatus: state.netProfile.filingStatus,
      federalWithholdingBps: state.netProfile.federalWithholdingBps,
      stateWithholdingBps: state.netProfile.stateWithholdingBps,
      includeFica: state.netProfile.includeFica,
      perJobDeductions,
    },
  };
}

export function deserializeAppState(rawUnknown: unknown): AppStateData {
  const result = appStateJsonSchema.safeParse(rawUnknown);
  if (!result.success) {
    if (result.error.issues.some((iss) => iss.message === NATIVE_BACKUP_MSG)) {
      throw new RangeError(NATIVE_BACKUP_MSG);
    }
    throw result.error;
  }
  const parsed = result.data;
  if (parsed.schemaVersion === 2) {
    // V1 historically ignored extra fields. A richer backup must never silently shed its data.
    const rejectExtraFields = (input: unknown, supported: unknown): void => {
      if (!input || typeof input !== 'object') return;
      for (const [key, child] of Object.entries(input)) {
        if (!supported || typeof supported !== 'object' || !Object.hasOwn(supported, key)) {
          throw new RangeError('This backup contains fields this version cannot restore. Open it in its original app.');
        }
        rejectExtraFields(child, (supported as Record<string, unknown>)[key]);
      }
    };
    rejectExtraFields(rawUnknown, parsed);
  }

  const jobs: Job[] = parsed.jobs.map((j) => ({
    id: j.id,
    name: j.name,
    employer: j.employer,
    employerGroupId: j.employerGroupId,
    facility: j.facility,
    role: j.role,
    employmentType: j.employmentType,
    colorSwatchId: j.colorSwatchId,
    colorHex: j.colorHex,
    state: j.state.toUpperCase(),
    rateHistory: j.rateHistory.map((r) => ({
      effectiveDate: r.effectiveDate,
      baseRateCents: parseDollarsToCents(r.baseRate),
      note: r.note,
    })),
    payPeriodCadence: j.payPeriodCadence,
    payPeriodAnchorDate: j.payPeriodAnchorDate,
    paydayOffsetDays: j.paydayOffsetDays,
    workweekStartDay: j.workweekStartDay,
    overtimePolicy: j.overtimePolicy,
    breakWindowPolicy: j.breakWindowPolicy,
    archived: j.archived,
    payRules: j.payRules.map(
      (r): PayRule => ({
        id: r.id,
        name: r.name,
        kind: r.kind,
        tagKey: r.tagKey,
        rateCentsPerHour: r.ratePerHour !== undefined ? parseDollarsToCents(r.ratePerHour) : undefined,
        multiplierBps: r.multiplier !== undefined ? parseMultiplierToBps(r.multiplier) : undefined,
        flatCents: r.flatAmount !== undefined ? parseDollarsToCents(r.flatAmount) : undefined,
        daysOfWeek: r.daysOfWeek,
        windowStartMin: r.windowStartMin,
        windowEndMin: r.windowEndMin,
        spanStartDay: r.spanStartDay,
        spanEndDay: r.spanEndDay,
        windowMode: r.windowMode,
        holidayDates: r.holidayDates,
        stacking: r.stacking,
        exclusionGroup: r.exclusionGroup,
        includeInRegularRate: r.includeInRegularRate,
        effectiveDate: r.effectiveDate,
        sourceNote: r.sourceNote,
      })
    ),
  }));

  const paychecks: PaycheckRecord[] = parsed.paychecks.map((p) => ({
    id: p.id,
    jobId: p.jobId,
    periodStart: p.periodStart,
    periodEnd: p.periodEnd,
    payday: p.payday,
    amountType: p.amountType,
    actualCents: parseSignedDollarsToCents(p.actualAmount),
    notes: p.notes,
    createdAt: p.createdAt,
  }));

  const perJobDeductions: Record<string, JobDeductionSettings> = Object.create(null) as Record<
    string,
    JobDeductionSettings
  >;
  for (const [jobId, ded] of Object.entries(parsed.netProfile.perJobDeductions)) {
    if (FORBIDDEN_PROTO_KEYS.has(jobId) || jobId.length > 80) continue;
    perJobDeductions[jobId] = {
      preTaxRetirementBps: ded.preTaxRetirementBps,
      preTaxFixedPerPeriodCents: parseDollarsToCents(ded.preTaxFixedPerPeriod),
      postTaxFixedPerPeriodCents: parseDollarsToCents(ded.postTaxFixedPerPeriod),
    };
  }

  const shifts: Shift[] = parsed.shifts.map((s) => {
    const tzDelta = s.timeZoneID !== undefined
      ? (resolveZonedDstDelta(s.date, s.startTime, s.endTime, s.timeZoneID) ?? 0)
      : 0;
    const dstAdj = s.dstAdjustmentMinutes ?? (tzDelta !== 0 ? tzDelta : undefined);
    const shift: Shift = {
      id: s.id,
      jobId: s.jobId,
      date: s.date,
      startTime: s.startTime,
      endTime: s.endTime,
      unpaidBreakMinutes: s.unpaidBreakMinutes,
      tags: s.tags,
      status: s.status,
    };
    if (s.timedBreaks && s.timedBreaks.length > 0) shift.timedBreaks = s.timedBreaks;
    if (dstAdj !== undefined) shift.dstAdjustmentMinutes = dstAdj;
    if (s.notes !== undefined) shift.notes = s.notes;
    return shift;
  });

  const restored: AppStateData = {
    schemaVersion: parsed.schemaVersion,
    revision: parsed.revision ?? 0,
    theme: parsed.theme,
    defaultState: parsed.defaultState.toUpperCase(),
    isDemoData: parsed.isDemoData,
    jobs,
    shifts,
    paychecks,
    netProfile: {
      enabled: parsed.netProfile.enabled,
      filingStatus: parsed.netProfile.filingStatus,
      federalWithholdingBps: parsed.netProfile.federalWithholdingBps,
      stateWithholdingBps: parsed.netProfile.stateWithholdingBps,
      includeFica: parsed.netProfile.includeFica,
      perJobDeductions,
    },
  };
  if (parsed.corrections && parsed.corrections.length > 0) {
    restored.corrections = parsed.corrections;
  }
  if (parsed.historicalEstimates && parsed.historicalEstimates.length > 0) {
    restored.historicalEstimates = parsed.historicalEstimates;
  }
  return restored;
}

export function exportAppStateJsonString(state: AppStateData): string {
  return JSON.stringify(serializeAppState(state), null, 2);
}

export function importAppStateJsonString(jsonText: string): AppStateData {
  if (jsonText.length > 5_000_000) {
    throw new RangeError('Backup file exceeds 5 MB safety limit.');
  }
  const raw: unknown = JSON.parse(jsonText);
  return deserializeAppState(raw);
}
