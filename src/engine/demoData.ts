import { DEFAULT_STATE_CODE } from './states';
import type { AppStateData, Job, Shift } from './types';

export const DEMO_DEFAULT_WEEK_START = '2026-11-16';
export const DEMO_DEFAULT_WEEK_END = '2026-11-22';
export const DEMO_DEFAULT_MONTH = '2026-11';

export function createDemoJobs(): Job[] {
  return [
    {
      id: 'job-a-icu',
      name: 'Riverside ICU',
      employer: 'Riverside Regional Medical',
      employerGroupId: 'emp-riverside',
      facility: 'Riverside ICU',
      role: 'Staff RN · ICU',
      employmentType: 'Full-Time',
      colorSwatchId: 'petal-rose',
      colorHex: '#C82D75',
      state: DEFAULT_STATE_CODE,
      rateHistory: [
        {
          effectiveDate: '2026-01-01',
          baseRateCents: 4000n,
          note: '2026 RN Staff Base',
        },
      ],
      payPeriodCadence: 'weekly',
      payPeriodAnchorDate: '2026-11-16',
      paydayOffsetDays: 5, // Paid Friday Nov 27 for Nov 16–22
      workweekStartDay: 1, // Monday
      overtimePolicy: 'flsa_40',
      breakWindowPolicy: 'non_window_first',
      payRules: [
        {
          id: 'rule-a-night',
          name: 'Night differential',
          kind: 'time_window',
          rateCentsPerHour: 400n,
          windowStartMin: 19 * 60,
          windowEndMin: 7 * 60,
          windowMode: 'exact_overlap',
          stacking: 'stack',
          includeInRegularRate: true,
          sourceNote: 'Sample Hospital RN Handbook — 19:00–07:00',
        },
        {
          id: 'rule-a-weekend',
          name: 'Weekend differential',
          kind: 'time_window',
          rateCentsPerHour: 250n,
          daysOfWeek: [0, 6], // Sunday & Saturday
          windowStartMin: 0,
          windowEndMin: 1440,
          windowMode: 'exact_overlap',
          stacking: 'stack',
          includeInRegularRate: true,
          sourceNote: 'Saturday & Sunday midnight-to-midnight',
        },
      ],
    },
    {
      id: 'job-b-agency',
      name: 'Midwest Agency',
      employer: 'Midwest Nurse Staffing',
      employerGroupId: 'emp-midwest-agency',
      facility: 'Per-Diem Float',
      role: 'Agency RN',
      employmentType: 'PRN / Agency',
      colorSwatchId: 'pond-jade',
      colorHex: '#0F766E',
      state: DEFAULT_STATE_CODE,
      rateHistory: [
        {
          effectiveDate: '2026-01-01',
          baseRateCents: 5500n,
          note: 'Agency flat hourly rate',
        },
      ],
      payPeriodCadence: 'biweekly',
      payPeriodAnchorDate: '2026-11-16',
      paydayOffsetDays: 5, // Nov 16–29 paid Fri Dec 4 (demonstrates Earned vs Paid!)
      workweekStartDay: 1,
      overtimePolicy: 'flsa_40',
      breakWindowPolicy: 'non_window_first',
      payRules: [
        {
          id: 'rule-b-charge',
          name: 'Charge RN',
          kind: 'tag_hourly',
          tagKey: 'charge',
          rateCentsPerHour: 200n,
          stacking: 'stack',
          includeInRegularRate: true,
          sourceNote: 'Agency charge assignment add-on',
        },
      ],
    },
    {
      id: 'job-c-er',
      name: 'Regional ER',
      employer: 'Iowa Regional Health',
      employerGroupId: 'emp-regional-health',
      facility: 'Regional Emergency Dept',
      role: 'PRN RN · Emergency',
      employmentType: 'PRN',
      colorSwatchId: 'lotus-orchid',
      colorHex: '#7C3AED',
      state: DEFAULT_STATE_CODE,
      rateHistory: [
        {
          effectiveDate: '2026-01-01',
          baseRateCents: 5000n,
          note: 'ER PRN base rate',
        },
      ],
      payPeriodCadence: 'weekly',
      payPeriodAnchorDate: '2026-11-09',
      paydayOffsetDays: 5, // Nov 9–15 paid Fri Nov 20
      workweekStartDay: 1,
      overtimePolicy: 'flsa_40',
      breakWindowPolicy: 'non_window_first',
      payRules: [
        {
          id: 'rule-c-night',
          name: 'Night differential',
          kind: 'time_window',
          rateCentsPerHour: 500n,
          windowStartMin: 19 * 60,
          windowEndMin: 7 * 60,
          windowMode: 'exact_overlap',
          stacking: 'stack',
          includeInRegularRate: true,
          sourceNote: 'Included in FLSA weighted regular rate (29 CFR § 778.207)',
        },
      ],
    },
  ];
}

export function createDemoShifts(): Shift[] {
  return [
    // Current demo week (2026-11-16 .. 2026-11-22):
    // Job A = $480.00 + $566.75 = $1,046.75; Job B = $448.00; Combined = $1,494.75
    {
      id: 'shift-a-mon',
      jobId: 'job-a-icu',
      date: '2026-11-16',
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
      notes: 'Day shift — ICU Pod B',
    },
    {
      id: 'shift-a-fri-night',
      jobId: 'job-a-icu',
      date: '2026-11-20',
      startTime: '19:00',
      endTime: '07:30',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
      notes: 'Overnight Fri→Sat; stayed 30m for handoff',
    },
    {
      id: 'shift-b-sat',
      jobId: 'job-b-agency',
      date: '2026-11-21',
      startTime: '08:00',
      endTime: '16:30',
      unpaidBreakMinutes: 30,
      tags: [{ tagKey: 'charge', label: 'Charge', minutes: 240 }],
      status: 'worked',
      notes: '4h Charge coverage; 30m unpaid lunch',
    },
    // Scheduled (forecast only — separated from worked gross!)
    {
      id: 'shift-a-sun-sched',
      jobId: 'job-a-icu',
      date: '2026-11-22',
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'scheduled',
      notes: 'Upcoming Sunday day shift (forecast)',
    },
    // Previous week (2026-11-09 .. 2026-11-15):
    // Job C 48h night overtime example -> $2,400 base + $240 night + $220 OT = $2,860.00
    {
      id: 'shift-c-mon',
      jobId: 'job-c-er',
      date: '2026-11-09',
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    },
    {
      id: 'shift-c-tue',
      jobId: 'job-c-er',
      date: '2026-11-10',
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    },
    {
      id: 'shift-c-wed',
      jobId: 'job-c-er',
      date: '2026-11-11',
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    },
    {
      id: 'shift-c-thu',
      jobId: 'job-c-er',
      date: '2026-11-12',
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    },
  ];
}

export function createDemoState(): AppStateData {
  return {
    schemaVersion: 1,
    theme: 'lotus-dawn',
    defaultState: DEFAULT_STATE_CODE,
    jobs: createDemoJobs(),
    shifts: createDemoShifts(),
    paychecks: [],
    netProfile: {
      enabled: false,
      filingStatus: 'single',
      federalWithholdingBps: 1200, // 12.0% reference
      stateWithholdingBps: 380, // Iowa 3.8% flat reference
      includeFica: true,
      perJobDeductions: {
        'job-a-icu': {
          preTaxRetirementBps: 500, // 5% 403(b)
          preTaxFixedPerPeriodCents: 6500n, // $65 health/dental per week
          postTaxFixedPerPeriodCents: 0n,
        },
      },
    },
    isDemoData: true,
  };
}

export function createEmptyState(theme: AppStateData['theme'] = 'lotus-dawn'): AppStateData {
  return {
    schemaVersion: 1,
    theme,
    defaultState: DEFAULT_STATE_CODE,
    jobs: [],
    shifts: [],
    paychecks: [],
    netProfile: {
      enabled: false,
      filingStatus: 'single',
      federalWithholdingBps: 1200,
      stateWithholdingBps: 380,
      includeFica: true,
      perJobDeductions: {},
    },
    isDemoData: false,
  };
}
