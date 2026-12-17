export type BreakWindowPolicy = 'non_window_first' | 'proportional' | 'midpoint';
export type WindowMatchMode = 'exact_overlap' | 'majority_shift';
export type OvertimePolicy = 'flsa_40' | 'healthcare_8_80' | 'california_daily' | 'none';
export type PayPeriodCadence = 'weekly' | 'biweekly' | 'semimonthly' | 'monthly';
export type PayRuleKind =
  | 'time_window'
  | 'tag_hourly'
  | 'tag_multiplier'
  | 'holiday_date'
  | 'flat_shift';
export type StackingMode = 'stack' | 'replace_lower_in_group';
export type ShiftStatus = 'worked' | 'scheduled' | 'cancelled';
export type ViewBasis = 'pay_period' | 'earned_month' | 'paid_month';
export type ThemeId = 'lotus-dawn' | 'lavender-lotus' | 'jade-pond' | 'moonlit-lotus';

export interface RateHistoryEntry {
  effectiveDate: string; // YYYY-MM-DD
  baseRateCents: bigint; // exact integer cents per hour, e.g. 4000n = $40.00
  note?: string;
}

export interface PayRule {
  id: string;
  name: string;
  kind: PayRuleKind;
  /** Lowercase canonical key used when matching shift tags (e.g., "charge", "preceptor", "flip") */
  tagKey?: string;
  /** Exact integer cents per hour for additive hourly rules (e.g., 400n = $4.00/hr) */
  rateCentsPerHour?: bigint;
  /** Multiplier in basis points (10000n = 1.0x, 15000n = 1.5x total pay => +0.5x premium) */
  multiplierBps?: bigint;
  /** Flat amount in cents per shift for flat_shift rules */
  flatCents?: bigint;
  /** 0 = Sunday .. 6 = Saturday; omitted means any day */
  daysOfWeek?: number[];
  /** Start minute of day 0..1439 (e.g. 1140 = 19:00) */
  windowStartMin?: number;
  /** End minute of day 0..1440 (e.g. 420 = 07:00 wraps midnight; 1440 = 24:00) */
  windowEndMin?: number;
  /** Optional continuous multi-day weekly span (e.g. Fri 19:00 -> Mon 07:00: spanStartDay=5, spanEndDay=1) */
  spanStartDay?: number;
  spanEndDay?: number;
  windowMode?: WindowMatchMode;
  /** Specific YYYY-MM-DD dates for holiday_date rules */
  holidayDates?: string[];
  stacking: StackingMode;
  exclusionGroup?: string;
  /** Whether this pay part is included in the FLSA 29 CFR 778.207 regular rate */
  includeInRegularRate: boolean;
  effectiveDate?: string;
  sourceNote?: string;
}

export interface Job {
  id: string;
  name: string;
  employer: string;
  /** Jobs sharing an employerGroupId pool overtime together; different employers stay isolated */
  employerGroupId: string;
  facility: string;
  role: string;
  employmentType: string;
  colorSwatchId: string;
  colorHex: string;
  state: string; // 2-letter US code, default "IA"
  rateHistory: RateHistoryEntry[];
  payPeriodCadence: PayPeriodCadence;
  /** Anchor YYYY-MM-DD date representing the start of a known pay period */
  payPeriodAnchorDate: string;
  /** Days after pay period end when paycheck is paid (e.g., 5 = paid Friday after Sunday end) */
  paydayOffsetDays: number;
  /** 0 = Sun, 1 = Mon (default 1 = Monday 00:00..Sunday 24:00) */
  workweekStartDay: number;
  overtimePolicy: OvertimePolicy;
  breakWindowPolicy: BreakWindowPolicy;
  payRules: PayRule[];
  archived?: boolean;
}

export interface ShiftTag {
  tagKey: string; // normalized lowercase key e.g. "charge", "flip", "preceptor"
  label: string;
  /** Minutes qualifying for this tag; omitted means entire paid shift duration */
  minutes?: number;
}

export interface Shift {
  id: string;
  jobId: string;
  date: string; // YYYY-MM-DD (shift start date)
  startTime: string; // HH:MM
  endTime: string; // HH:MM (<= startTime rolls over to next calendar day)
  unpaidBreakMinutes: number;
  /** Actual unpaid intervals in elapsed minutes from shift start, including explicit DST adjustments. */
  timedBreaks?: { offsetMinutes: number; minutes: number }[];
  tags: ShiftTag[];
  status: ShiftStatus;
  /** Optional explicit DST delta in minutes (e.g., -60 spring-forward, +60 fall-back) */
  dstAdjustmentMinutes?: number;
  notes?: string;
}

export interface PayComponentLine {
  id: string;
  ruleId: string | null;
  category: 'base' | 'differential' | 'tag' | 'incentive' | 'overtime' | 'holiday' | 'unset_rule';
  label: string;
  minutes: bigint;
  /** Display rate in cents/hr (or null for flat/weighted/unset items where exact rate is shown in explanation) */
  rateCentsPerHour: bigint | null;
  amountCents: bigint;
  status: 'calculated' | 'rule_not_set';
  explanation: string;
  sourceNote?: string;
  shiftIds: string[];
}

export interface ShiftCalculation {
  shiftId: string;
  jobId: string;
  date: string;
  status: ShiftStatus;
  elapsedMinutes: bigint;
  unpaidBreakMinutes: bigint;
  paidMinutes: bigint;
  baseRateCents: bigint;
  grossBeforeOtCents: bigint;
  incomplete: boolean;
  breakTimeNeeded?: boolean;
  tagTimeNeeded?: boolean;
  baseRateNeeded?: boolean;
  missingRuleTags: string[];
  components: PayComponentLine[];
}

export interface JobPeriodSummary {
  jobId: string;
  jobName: string;
  employer: string;
  facility: string;
  role: string;
  colorHex: string;
  paidMinutes: bigint;
  regularMinutes: bigint | null;
  overtimeMinutes: bigint;
  grossCents: bigint;
  scheduledForecastCents: bigint;
  scheduledMinutes: bigint;
  incomplete: boolean;
  missingRuleTags: string[];
  breakTimeNeededShiftIds: string[];
  tagTimeNeededShiftIds?: string[];
  baseRateNeededShiftIds?: string[];
  forecastBreakTimeNeededShiftIds: string[];
  overtimePoolConflict?: string;
  components: PayComponentLine[];
  shiftCalculations: ShiftCalculation[];
  estimatedNetCents: bigint | null;
  netMissingInputs: string[];
  netBreakdown: NetEstimateBreakdown | null;
  payPeriodsIncluded: PayPeriodWindow[];
  archived?: boolean;
}

export interface PayPeriodWindow {
  startDate: string; // YYYY-MM-DD inclusive
  endDate: string; // YYYY-MM-DD inclusive
  paydayDate: string; // YYYY-MM-DD
}

export interface OverlapWarning {
  shiftIdA: string;
  shiftIdB: string;
  date: string;
  message: string;
}

export interface PeriodSummary {
  basis: ViewBasis;
  basisLabel: string;
  windowStart: string;
  windowEnd: string;
  combinedGrossCents: bigint;
  combinedScheduledForecastCents: bigint;
  combinedPaidMinutes: bigint;
  combinedEstimatedNetCents: bigint | null;
  incomplete: boolean;
  missingRuleCount: number;
  overlapWarnings: OverlapWarning[];
  overlapOverflowCount?: number;
  jobs: JobPeriodSummary[];
  /** Precomputed shift calculations keyed by shiftId (worked + scheduled) for O(1) UI rendering */
  shiftCalcById: Record<string, ShiftCalculation>;
}

export interface JobDeductionSettings {
  preTaxRetirementBps: number; // e.g., 500 = 5.00%
  preTaxFixedPerPeriodCents: bigint; // health/dental/vision/HSA per paycheck
  postTaxFixedPerPeriodCents: bigint; // union dues, parking, etc.
}

export interface NetProfile {
  enabled: boolean;
  filingStatus: 'single' | 'married_joint' | 'head_of_household';
  federalWithholdingBps: number; // e.g., 1200 = 12.00%
  stateWithholdingBps: number; // e.g., 380 = 3.80% (Iowa 2026 reference)
  includeFica: boolean; // 7.65% (6.2% SS + 1.45% Medicare)
  perJobDeductions: Record<string, JobDeductionSettings>;
}

export interface NetEstimateBreakdown {
  grossCents: bigint;
  preTaxDeductionsCents: bigint;
  taxableCents: bigint;
  federalWithholdingCents: bigint;
  stateWithholdingCents: bigint;
  ficaCents: bigint;
  postTaxDeductionsCents: bigint;
  estimatedNetCents: bigint;
  missingInputs: string[];
}

export interface PaycheckRecord {
  id: string;
  jobId: string;
  periodStart: string;
  periodEnd: string;
  payday: string;
  amountType: 'gross' | 'net';
  actualCents: bigint;
  notes?: string;
  createdAt: string;
}

export interface DiscrepancyCause {
  rank: number;
  title: string;
  detail: string;
  estimatedImpactCents: bigint | null;
  confidence: 'strong_match' | 'plausible' | 'check_next';
}

export interface PaycheckComparison {
  jobId: string;
  jobName: string;
  periodStart: string;
  periodEnd: string;
  amountType: 'gross' | 'net';
  expectedCents: bigint | null;
  knownGrossCents?: bigint;
  actualCents: bigint;
  /** actualCents - expectedCents (negative means paycheck is lower than expected) */
  differenceCents: bigint | null;
  incompleteExpected: boolean;
  summaryText: string;
  likelyCauses: DiscrepancyCause[];
}

export interface HistoricalEstimateRecord {
  id: string;
  employerGroupId: string;
  periodStart: string;
  periodEnd: string;
  shiftIDs: string[];
  amountCents: number;
  origin: string;
  ruleVersion: string;
}

export interface PayCorrectionRecord {
  id: string;
  employerGroupId: string;
  periodStart: string;
  periodEnd: string;
  shiftIDs: string[];
  oldCents: number;
  newCents: number;
  reason: string;
  origin: string;
  oldRuleVersion: string;
  newRuleVersion: string;
}

export interface AppStateData {
  schemaVersion: 1 | 2;
  revision?: number;
  theme: ThemeId;
  defaultState: string; // "IA"
  jobs: Job[];
  shifts: Shift[];
  paychecks: PaycheckRecord[];
  netProfile: NetProfile;
  isDemoData: boolean;
  historicalEstimates?: HistoricalEstimateRecord[];
  corrections?: PayCorrectionRecord[];
}
