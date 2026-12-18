import { describe, expect, it } from 'vitest';
import {
  addDays,
  calculatePeriodSummary,
  calculateShift,
  comparePaycheck,
  createDemoState,
  exportAppStateJsonString,
  getPayPeriodForDate,
  importAppStateJsonString,
  US_STATES,
  type AppStateData,
  type Job,
  type NetProfile,
  type PaycheckRecord,
  type Shift,
} from '../../src/engine';

function buildSixEmployerYearDataset(): { jobs: Job[]; shifts: Shift[]; paychecks: PaycheckRecord[] } {
  const jobs: Job[] = [
    {
      id: 'st-icu',
      name: 'Riverside ICU',
      employer: 'Riverside Health',
      employerGroupId: 'grp-riverside',
      facility: 'ICU',
      role: 'Staff RN',
      employmentType: 'FT',
      colorSwatchId: 'petal-rose',
      colorHex: '#C82D75',
      state: 'IA',
      rateHistory: [
        { effectiveDate: '2026-01-01', baseRateCents: 4000n },
        { effectiveDate: '2026-07-01', baseRateCents: 4350n, note: 'Mid-year raise' },
      ],
      payPeriodCadence: 'weekly',
      payPeriodAnchorDate: '2026-01-05',
      paydayOffsetDays: 5,
      workweekStartDay: 1,
      overtimePolicy: 'flsa_40',
      breakWindowPolicy: 'non_window_first',
      payRules: [
        {
          id: 'r-icu-night',
          name: 'Night',
          kind: 'time_window',
          rateCentsPerHour: 425n,
          windowStartMin: 19 * 60,
          windowEndMin: 7 * 60,
          stacking: 'stack',
          includeInRegularRate: true,
        },
        {
          id: 'r-icu-wknd',
          name: 'Weekend',
          kind: 'time_window',
          rateCentsPerHour: 275n,
          daysOfWeek: [0, 6],
          windowStartMin: 0,
          windowEndMin: 1440,
          stacking: 'stack',
          includeInRegularRate: true,
        },
        {
          id: 'r-icu-flip',
          name: 'Flip 1.5x',
          kind: 'tag_multiplier',
          tagKey: 'flip',
          multiplierBps: 15000n,
          stacking: 'stack',
          includeInRegularRate: true,
        },
      ],
    },
    {
      id: 'st-float',
      name: 'Riverside Float Pool',
      employer: 'Riverside Health',
      employerGroupId: 'grp-riverside', // Intentionally pooled with Riverside ICU!
      facility: 'Float',
      role: 'Float RN',
      employmentType: 'PRN',
      colorSwatchId: 'lotus-orchid',
      colorHex: '#7C3AED',
      state: 'IA',
      rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 4600n }],
      payPeriodCadence: 'weekly',
      payPeriodAnchorDate: '2026-01-05',
      paydayOffsetDays: 5,
      workweekStartDay: 1,
      overtimePolicy: 'flsa_40',
      breakWindowPolicy: 'midpoint',
      payRules: [],
    },
    {
      id: 'st-880',
      name: 'Hospital 8-and-80',
      employer: 'Cedar Valley Health',
      employerGroupId: 'grp-cedar',
      facility: 'Med-Surg',
      role: 'RN',
      employmentType: 'PT',
      colorSwatchId: 'pond-jade',
      colorHex: '#0F766E',
      state: 'IA',
      rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 4400n }],
      payPeriodCadence: 'biweekly',
      payPeriodAnchorDate: '2026-01-05',
      paydayOffsetDays: 5,
      workweekStartDay: 1,
      overtimePolicy: 'healthcare_8_80',
      breakWindowPolicy: 'proportional',
      payRules: [
        {
          id: 'r-880-charge',
          name: 'Charge',
          kind: 'tag_hourly',
          tagKey: 'charge',
          rateCentsPerHour: 250n,
          stacking: 'stack',
          includeInRegularRate: true,
        },
      ],
    },
    {
      id: 'st-ca',
      name: 'California Travel',
      employer: 'Pacific Travel RN',
      employerGroupId: 'grp-pacific',
      facility: 'Telemetry',
      role: 'Travel RN',
      employmentType: 'Contract',
      colorSwatchId: 'lagoon-teal',
      colorHex: '#0369A1',
      state: 'CA',
      rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 6800n }],
      payPeriodCadence: 'semimonthly',
      payPeriodAnchorDate: '2026-01-01',
      paydayOffsetDays: 4,
      workweekStartDay: 0,
      overtimePolicy: 'california_daily',
      breakWindowPolicy: 'non_window_first',
      payRules: [
        {
          id: 'r-ca-hol',
          name: 'New Year / July 4',
          kind: 'holiday_date',
          holidayDates: ['2026-01-01', '2026-07-04', '2026-12-25', '2027-01-01'],
          multiplierBps: 15000n,
          stacking: 'stack',
          includeInRegularRate: true,
        },
      ],
    },
    {
      id: 'st-clinic',
      name: 'Outpatient Clinic',
      employer: 'Heartland Clinic',
      employerGroupId: 'grp-clinic',
      facility: 'Clinic',
      role: 'Clinic RN',
      employmentType: 'PRN',
      colorSwatchId: 'stamen-amber',
      colorHex: '#C26D0A',
      state: 'IA',
      rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 3900n }],
      payPeriodCadence: 'monthly',
      payPeriodAnchorDate: '2026-01-01',
      paydayOffsetDays: 5,
      workweekStartDay: 1,
      overtimePolicy: 'none',
      breakWindowPolicy: 'non_window_first',
      payRules: [
        {
          id: 'r-cl-flat',
          name: 'Call-back bonus',
          kind: 'flat_shift',
          tagKey: 'callback',
          flatCents: 12500n,
          stacking: 'stack',
          includeInRegularRate: true,
        },
      ],
    },
    {
      id: 'st-strike',
      name: 'Rapid Response High-Rate',
      employer: 'Crisis Staffing',
      employerGroupId: 'grp-crisis',
      facility: 'ICU Rapid',
      role: 'Crisis RN',
      employmentType: 'Agency',
      colorSwatchId: 'blossom-coral',
      colorHex: '#D9485F',
      state: 'TX',
      rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 25000n }], // $250/hr!
      payPeriodCadence: 'weekly',
      payPeriodAnchorDate: '2026-01-05',
      paydayOffsetDays: 3,
      workweekStartDay: 1,
      overtimePolicy: 'flsa_40',
      breakWindowPolicy: 'non_window_first',
      payRules: [
        {
          id: 'r-crisis-mult',
          name: 'Surge 2.5x',
          kind: 'tag_multiplier',
          tagKey: 'surge',
          multiplierBps: 25000n,
          stacking: 'stack',
          includeInRegularRate: true,
        },
      ],
    },
  ];

  const shifts: Shift[] = [];
  let sid = 0;
  // Generate 364 shifts across all 52 weeks of 2026 (7 shifts/week spread across the 6 employers)
  for (let week = 0; week < 52; week++) {
    const mon = addDays('2026-01-05', week * 7);
    // 2 Riverside ICU shifts (Mon day + Fri night)
    shifts.push({
      id: `yr-${++sid}`,
      jobId: 'st-icu',
      date: mon,
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 30,
      tags: week % 4 === 0 ? [{ tagKey: 'flip', label: 'Flip' }] : [],
      status: 'worked',
    });
    shifts.push({
      id: `yr-${++sid}`,
      jobId: 'st-icu',
      date: addDays(mon, 4),
      startTime: '19:00',
      endTime: '07:30',
      unpaidBreakMinutes: 30,
      tags: [],
      status: 'worked',
    });
    // 2 Riverside Float shifts (pools OT with Riverside ICU -> 47h/wk triggers FLSA weighted OT!)
    shifts.push({
      id: `yr-${++sid}`,
      jobId: 'st-float',
      date: addDays(mon, 1),
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 30,
      tags: [],
      status: 'worked',
    });
    shifts.push({
      id: `yr-${++sid}`,
      jobId: 'st-float',
      date: addDays(mon, 2),
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 30,
      tags: [],
      status: 'worked',
    });
    // 1 Hospital 8-and-80 shift (12h -> 4h daily OT)
    shifts.push({
      id: `yr-${++sid}`,
      jobId: 'st-880',
      date: addDays(mon, 3),
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 30,
      tags: [{ tagKey: 'charge', label: 'Charge', minutes: 240 }],
      status: 'worked',
    });
    // 1 California Travel shift (13h -> 4h @ 1.5x + 1h @ 2.0x)
    shifts.push({
      id: `yr-${++sid}`,
      jobId: 'st-ca',
      date: addDays(mon, 5),
      startTime: '07:00',
      endTime: '20:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    });
    // 1 Outpatient Clinic monthly shift
    shifts.push({
      id: `yr-${++sid}`,
      jobId: 'st-clinic',
      date: addDays(mon, 6),
      startTime: '08:00',
      endTime: '16:30',
      unpaidBreakMinutes: 30,
      tags: week % 3 === 0 ? [{ tagKey: 'callback', label: 'Call-back' }] : [],
      status: 'worked',
    });
  }

  const paychecks: PaycheckRecord[] = Array.from({ length: 50 }, (_, i) => {
    const start = addDays('2026-01-05', i * 7);
    const end = addDays(start, 6);
    return {
      id: `pchk-${i}`,
      jobId: 'st-icu',
      periodStart: start,
      periodEnd: end,
      payday: addDays(end, 5),
      amountType: 'gross',
      actualCents: 100000n,
      createdAt: '2026-12-04T00:00:00.000Z',
    };
  });

  return { jobs, shifts, paychecks };
}

describe('Dev & Stress Test Suite (Scale, Calendar Boundaries, Fuzzing, Cadences)', () => {
  it('computes 364 shifts across 6 employers × 24 monthly views (12 Earned + 12 Paid) in < 500ms with exact cent conservation', () => {
    const { jobs, shifts } = buildSixEmployerYearDataset();
    // Known break times make the allocation into independently queried calendar months determinate.
    for (const shift of shifts) if (shift.unpaidBreakMinutes && shift.endTime < shift.startTime) {
      shift.timedBreaks = [{ offsetMinutes: 300, minutes: shift.unpaidBreakMinutes }];
    }
    const netProfile: NetProfile = {
      enabled: true,
      filingStatus: 'single',
      federalWithholdingBps: 1400,
      stateWithholdingBps: 380,
      includeFica: true,
      perJobDeductions: {
        'st-icu': { preTaxRetirementBps: 600, preTaxFixedPerPeriodCents: 7500n, postTaxFixedPerPeriodCents: 1000n },
      },
    };

    const t0 = performance.now();
    let totalEarnedYear = 0n;
    let totalPaidYear = 0n;

    for (let m = 1; m <= 12; m++) {
      const ym = `2026-${String(m).padStart(2, '0')}`;
      const earned = calculatePeriodSummary(jobs, shifts, { basis: 'earned_month', yearMonth: ym, netProfile });
      const paid = calculatePeriodSummary(jobs, shifts, { basis: 'paid_month', yearMonth: ym, netProfile });

      for (const summary of [earned, paid]) {
        let sumJobs = 0n;
        for (const j of summary.jobs) {
          expect(j.grossCents >= 0n).toBe(true);
          let sumComps = 0n;
          for (const c of j.components) sumComps += c.amountCents;
          expect(sumComps).toBe(j.grossCents);
          sumJobs += j.grossCents;
        }
        expect(sumJobs).toBe(summary.combinedGrossCents);
      }

      totalEarnedYear += earned.combinedGrossCents;
      totalPaidYear += paid.combinedGrossCents;
    }

    const fullYear = calculatePeriodSummary(jobs, shifts, {
      basis: 'pay_period',
      windowStart: '2026-01-01',
      windowEnd: '2026-12-31',
      netProfile,
    });
    const elapsedMs = performance.now() - t0;
    // Exact full-year cent conservation: sum of all 12 Earned months must equal the exact 365-day year total!
    expect(totalEarnedYear).toBe(fullYear.combinedGrossCents);
    expect(totalEarnedYear).toBeGreaterThan(200_000_00n);
    expect(totalPaidYear).toBeGreaterThan(190_000_00n);
    const maxMs = process.env.CI ? 2500 : 500;
    expect(elapsedMs, `24 full-year summaries took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(maxMs);
  });

  it('handles leap year (2028-02-29), New Year midnight holiday rollover, zero-paid-minute shifts, and $250/hr strike surge rates', () => {
    const { jobs } = buildSixEmployerYearDataset();
    const caJob = jobs.find((j) => j.id === 'st-ca')!;
    const strikeJob = jobs.find((j) => j.id === 'st-strike')!;

    // 1. New Year Eve 2026-12-31 19:00 -> 2027-01-01 07:00 (7h fall on 2027-01-01 holiday @ 1.5x!)
    const nyeShift: Shift = {
      id: 'nye',
      jobId: 'st-ca',
      date: '2026-12-31',
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const nyeCalc = calculateShift(nyeShift, caJob);
    const holLine = nyeCalc.components.find((c) => c.category === 'holiday')!;
    expect(holLine.minutes).toBe(420n); // Exactly 7h on Jan 1, 2027!
    expect(holLine.amountCents).toBe(7n * 3400n); // 7 * 0.5 * $68 = $238.00

    // 2. Leap day 2028-02-28 19:00 -> 2028-02-29 07:00 + semimonthly Feb 16..29 period check
    const leapPeriod = getPayPeriodForDate(caJob, '2028-02-29');
    expect(leapPeriod.startDate).toBe('2028-02-16');
    expect(leapPeriod.endDate).toBe('2028-02-29');
    expect(leapPeriod.paydayDate).toBe('2028-03-04');

    // 3. Break equals full shift duration (0 paid minutes -> $0.00, no division by zero!)
    const zeroPaid: Shift = {
      id: 'zero-paid',
      jobId: 'st-ca',
      date: '2026-11-16',
      startTime: '08:00',
      endTime: '10:00',
      unpaidBreakMinutes: 120,
      tags: [],
      status: 'worked',
    };
    const zeroCalc = calculateShift(zeroPaid, caJob);
    expect(zeroCalc.paidMinutes).toBe(0n);
    expect(zeroCalc.grossBeforeOtCents).toBe(0n);

    // 4. High-rate $250/hr × 2.5x Surge over 6 × 12h = 72h workweek (32h OT) -> zero overflow!
    const strikeShifts: Shift[] = [0, 1, 2, 3, 4, 5].map((d) => ({
      id: `stk-${d}`,
      jobId: 'st-strike',
      date: addDays('2026-11-16', d),
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [{ tagKey: 'surge', label: 'Surge' }],
      status: 'worked',
    }));
    const strikeSum = calculatePeriodSummary([strikeJob], strikeShifts, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    // Regular rate = $250 * 2.5 = $625/hr; 72h straight = $45,000; 32h OT * 0.5 * $625 = $10,000 -> $55,000.00 exact!
    expect(strikeSum.combinedGrossCents).toBe(5_500_000n);
  });

  it('covers all 50 US states + DC (IA default), large backup round-trip, and rejects hostile fuzz payloads', () => {
    expect(US_STATES).toHaveLength(51);
    expect(US_STATES[0]!.code).toBe('IA');

    const { jobs, shifts, paychecks } = buildSixEmployerYearDataset();
    const bigState: AppStateData = {
      ...createDemoState(),
      theme: 'lavender-lotus',
      jobs,
      shifts,
      paychecks,
      isDemoData: false,
    };

    const json = exportAppStateJsonString(bigState);
    const restored = importAppStateJsonString(json);
    expect(restored.theme).toBe('lavender-lotus');
    expect(restored.jobs).toHaveLength(6);
    expect(restored.shifts).toHaveLength(364);
    expect(restored.paychecks).toHaveLength(50);

    // Hostile fuzz payloads must ALL throw cleanly
    const baseObj = JSON.parse(exportAppStateJsonString(createDemoState()));
    const hostilePayloads: string[] = [
      'x'.repeat(5_000_001), // > 5 MB safety limit
      JSON.stringify({ ...baseObj, theme: 'neon-red-console' }), // invalid theme
      JSON.stringify({ ...baseObj, netProfile: { ...baseObj.netProfile, federalWithholdingBps: 9000 } }), // > 60% cap
      JSON.stringify({ ...baseObj, netProfile: { ...baseObj.netProfile, stateWithholdingBps: 3000 } }), // > 20% cap
      JSON.stringify({ ...baseObj, jobs: [{ ...baseObj.jobs[0], rateHistory: [{ effectiveDate: '2026-01-01', baseRate: '1e4' }] }] }),
      JSON.stringify({ ...baseObj, jobs: [{ ...baseObj.jobs[0], rateHistory: [{ effectiveDate: '2026-01-01', baseRate: '40.001' }] }] }),
      JSON.stringify({ ...baseObj, jobs: [{ ...baseObj.jobs[0], rateHistory: [{ effectiveDate: '2026-01-01', baseRate: '-40.00' }] }] }),
      JSON.stringify({ ...baseObj, jobs: [{ ...baseObj.jobs[0], rateHistory: [{ effectiveDate: '2026-02-29', baseRate: '40.00' }] }] }), // 2026 not leap year!
      JSON.stringify({ ...baseObj, shifts: [{ ...baseObj.shifts[0], startTime: '24:00' }] }),
      JSON.stringify({ ...baseObj, shifts: [{ ...baseObj.shifts[0], unpaidBreakMinutes: 999 }] }),
    ];

    for (const payload of hostilePayloads) {
      expect(() => importAppStateJsonString(payload)).toThrow();
    }

    // Check My Pay symmetric meal deduction test ($19.90 shortfall vs $20.00 30m base -> caught!)
    const demo = createDemoState();
    const jobA = demo.jobs[0]!;
    const monShift = demo.shifts[0]!; // $480.00, 0m break, $40/hr -> 30m = $20.00
    const mealRes = comparePaycheck({
      job: jobA,
      allJobs: [jobA],
      allShifts: [monShift],
      periodStart: '2026-11-16',
      periodEnd: '2026-11-16',
      amountType: 'gross',
      actualCents: 46010n, // $19.90 below $480.00 (10 cents shy of $20!)
    });
    expect(mealRes.likelyCauses.some((c) => c.title.includes('30-min meal deduction'))).toBe(true);
  });
});
