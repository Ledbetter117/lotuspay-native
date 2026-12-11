import { z } from 'zod';
import {
  centsToPlainDecimal,
  parseDollarsToCents,
  parseMultiplierToBps,
  parseSignedDollarsToCents,
} from './money';
import { isWithinPayrollYearRange, parseTimeToMinutes, validateTimedBreaks } from './dates';
import type { AppStateData, Job, JobDeductionSettings, PayRule, PaycheckRecord } from './types';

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
  }).strict()).min(1).max(480).optional(),
  timeZoneID: z.never().optional(),
  startFold: z.never().optional(),
  endFold: z.never().optional(),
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

export const appStateJsonSchema = z
  .object({
    schemaVersion: z.union([z.literal(1), z.literal(2)]),
    format: z.literal('lotuspay-web').optional(),
    corrections: z.never().optional(),
    historicalEstimates: z.never().optional(),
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
    if (val.schemaVersion === 2 && val.format !== 'lotuspay-web') {
      ctx.addIssue({ code: 'custom', message: 'Open this native backup in the iPhone app.' });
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
      if (s.timedBreaks) {
        const timingError = val.schemaVersion === 1 ? 'Timed breaks require a version 2 backup.' :
          validateTimedBreaks(s);
        if (timingError) ctx.addIssue({ code: 'custom', message: timingError, path: ['shifts', i, 'timedBreaks'] });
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
  for (const [jobId, ded] of Object.entries(state.netProfile.perJobDeductions)) {
    if (FORBIDDEN_PROTO_KEYS.has(jobId) || jobId.length > 80) continue;
    perJobDeductions[jobId] = {
      preTaxRetirementBps: ded.preTaxRetirementBps,
      preTaxFixedPerPeriod: centsToPlainDecimal(ded.preTaxFixedPerPeriodCents),
      postTaxFixedPerPeriod: centsToPlainDecimal(ded.postTaxFixedPerPeriodCents),
    };
  }

  return {
    ...(state.shifts.some(s => s.timedBreaks?.length)
      ? { schemaVersion: 2 as const, format: 'lotuspay-web' as const }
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
    shifts: state.shifts,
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
  const parsed = appStateJsonSchema.parse(rawUnknown);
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

  return {
    schemaVersion: parsed.schemaVersion,
    revision: parsed.revision ?? 0,
    theme: parsed.theme,
    defaultState: parsed.defaultState.toUpperCase(),
    isDemoData: parsed.isDemoData,
    jobs,
    shifts: parsed.shifts,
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
