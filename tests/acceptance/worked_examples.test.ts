import { describe, expect, it } from 'vitest';
import {
  calculatePeriodSummary,
  calculateShift,
  comparePaycheck,
  createDemoState,
  exportAppStateJsonString,
  formatCents,
  getStateInfo,
  importAppStateJsonString,
  parseDollarsToCents,
  REFERENCE_STATE_TAX_YEAR,
  type Job,
  type NetProfile,
  type Shift,
} from '../../src/engine';
import { buildSafeDiagnosticSummary } from '../../src/storage/diagnostics';

function makeJobA(): Job {
  return {
    id: 'job-a',
    name: 'Job A (ICU)',
    employer: 'Riverside Health',
    employerGroupId: 'emp-a',
    facility: 'ICU',
    role: 'RN',
    employmentType: 'Full-Time',
    colorSwatchId: 'petal-rose',
    colorHex: '#C82D75',
    state: 'IA',
    rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 4000n }],
    payPeriodCadence: 'weekly',
    payPeriodAnchorDate: '2026-11-16',
    paydayOffsetDays: 5,
    workweekStartDay: 1,
    overtimePolicy: 'flsa_40',
    breakWindowPolicy: 'non_window_first',
    payRules: [
      {
        id: 'a-night',
        name: 'Night differential',
        kind: 'time_window',
        rateCentsPerHour: 400n,
        windowStartMin: 19 * 60,
        windowEndMin: 7 * 60,
        windowMode: 'exact_overlap',
        stacking: 'stack',
        includeInRegularRate: true,
      },
      {
        id: 'a-weekend',
        name: 'Weekend differential',
        kind: 'time_window',
        rateCentsPerHour: 250n,
        daysOfWeek: [0, 6],
        windowStartMin: 0,
        windowEndMin: 1440,
        windowMode: 'exact_overlap',
        stacking: 'stack',
        includeInRegularRate: true,
      },
    ],
  };
}

function makeJobB(): Job {
  return {
    id: 'job-b',
    name: 'Job B (Agency)',
    employer: 'Midwest Staffing',
    employerGroupId: 'emp-b',
    facility: 'Agency',
    role: 'Agency RN',
    employmentType: 'PRN',
    colorSwatchId: 'pond-jade',
    colorHex: '#0F766E',
    state: 'IA',
    rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 5500n }],
    payPeriodCadence: 'biweekly',
    payPeriodAnchorDate: '2026-11-16',
    paydayOffsetDays: 5,
    workweekStartDay: 1,
    overtimePolicy: 'flsa_40',
    breakWindowPolicy: 'non_window_first',
    payRules: [
      {
        id: 'b-charge',
        name: 'Charge',
        kind: 'tag_hourly',
        tagKey: 'charge',
        rateCentsPerHour: 200n,
        stacking: 'stack',
        includeInRegularRate: true,
      },
    ],
  };
}

function makeJobC(): Job {
  return {
    id: 'job-c',
    name: 'Job C (ER)',
    employer: 'Regional Health',
    employerGroupId: 'emp-c',
    facility: 'ER',
    role: 'ER RN',
    employmentType: 'Full-Time',
    colorSwatchId: 'lotus-orchid',
    colorHex: '#7C3AED',
    state: 'IA',
    rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 5000n }],
    payPeriodCadence: 'weekly',
    payPeriodAnchorDate: '2026-11-16',
    paydayOffsetDays: 5,
    workweekStartDay: 1,
    overtimePolicy: 'flsa_40',
    breakWindowPolicy: 'non_window_first',
    payRules: [
      {
        id: 'c-night',
        name: 'Night differential',
        kind: 'time_window',
        rateCentsPerHour: 500n,
        windowStartMin: 19 * 60,
        windowEndMin: 7 * 60,
        windowMode: 'exact_overlap',
        stacking: 'stack',
        includeInRegularRate: true,
      },
    ],
  };
}

describe('Canonical Multi-Employer Nursing Pay Worked Examples', () => {
  it('Fixture 1 & 2: Job A day shift ($480.00), Fri→Sat overnight ($566.75), Job B Sat+Charge ($448.00), combined week ($1,494.75)', () => {
    const jobA = makeJobA();
    const jobB = makeJobB();

    const shiftA1: Shift = {
      id: 'a1',
      jobId: 'job-a',
      date: '2026-11-16', // Mon
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const shiftA2: Shift = {
      id: 'a2',
      jobId: 'job-a',
      date: '2026-11-20', // Fri 19:00 -> Sat 07:30
      startTime: '19:00',
      endTime: '07:30',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const shiftB1: Shift = {
      id: 'b1',
      jobId: 'job-b',
      date: '2026-11-21', // Sat 08:00 -> 16:30, 30m break, 4h charge
      startTime: '08:00',
      endTime: '16:30',
      unpaidBreakMinutes: 30,
      tags: [{ tagKey: 'charge', label: 'Charge', minutes: 240 }],
      status: 'worked',
    };

    const calcA1 = calculateShift(shiftA1, jobA);
    expect(calcA1.paidMinutes).toBe(720n);
    expect(calcA1.grossBeforeOtCents).toBe(48000n); // $480.00
    expect(calcA1.components.find((c) => c.label.includes('Night'))).toBeUndefined();

    const calcA2 = calculateShift(shiftA2, jobA);
    expect(calcA2.paidMinutes).toBe(750n); // 12.5h
    expect(calcA2.components.find((c) => c.category === 'base')?.amountCents).toBe(50000n); // $500.00
    expect(calcA2.components.find((c) => c.label.includes('Night'))?.minutes).toBe(720n); // 12h
    expect(calcA2.components.find((c) => c.label.includes('Night'))?.amountCents).toBe(4800n); // $48.00
    expect(calcA2.components.find((c) => c.label.includes('Weekend'))?.minutes).toBe(450n); // 7.5h
    expect(calcA2.components.find((c) => c.label.includes('Weekend'))?.amountCents).toBe(1875n); // $18.75
    expect(calcA2.grossBeforeOtCents).toBe(56675n); // $566.75

    const calcB1 = calculateShift(shiftB1, jobB);
    expect(calcB1.paidMinutes).toBe(480n); // 8h
    expect(calcB1.grossBeforeOtCents).toBe(44800n); // $440 + $8 = $448.00

    const summary = calculatePeriodSummary([jobA, jobB], [shiftA1, shiftA2, shiftB1], {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });

    const sumA = summary.jobs.find((j) => j.jobId === 'job-a')!;
    const sumB = summary.jobs.find((j) => j.jobId === 'job-b')!;
    expect(sumA.grossCents).toBe(104675n); // $1,046.75
    expect(sumB.grossCents).toBe(44800n); // $448.00
    expect(summary.combinedGrossCents).toBe(149475n); // $1,494.75
    expect(summary.incomplete).toBe(false);
  });

  it('Fixture 3: Unset Flip tag on Job B marks incomplete ("rule not set, not included") and keeps week at $1,494.75', () => {
    const jobA = makeJobA();
    const jobB = makeJobB();
    const shifts: Shift[] = [
      { id: 'a1', jobId: 'job-a', date: '2026-11-16', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'a2', jobId: 'job-a', date: '2026-11-20', startTime: '19:00', endTime: '07:30', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      {
        id: 'b1',
        jobId: 'job-b',
        date: '2026-11-21',
        startTime: '08:00',
        endTime: '16:30',
        unpaidBreakMinutes: 30,
        tags: [
          { tagKey: 'charge', label: 'Charge', minutes: 240 },
          { tagKey: 'flip', label: 'Flip' },
        ],
        status: 'worked',
      },
    ];

    const summary = calculatePeriodSummary([jobA, jobB], shifts, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });

    const sumB = summary.jobs.find((j) => j.jobId === 'job-b')!;
    expect(summary.incomplete).toBe(true);
    expect(sumB.incomplete).toBe(true);
    expect(sumB.missingRuleTags).toContain('Flip');
    const unsetLine = sumB.components.find((c) => c.status === 'rule_not_set');
    expect(unsetLine).toBeDefined();
    expect(unsetLine!.label.toLowerCase()).toContain('rule not set, not included');
    expect(unsetLine!.amountCents).toBe(0n);
    expect(sumB.grossCents).toBe(44800n);
    expect(summary.combinedGrossCents).toBe(149475n); // Rest of total unchanged!
  });

  it('Fixture 4: Configured Flip pay on Job A — both +$20/hr ($720.00) and 1.5× base ($720.00, NOT double-counted!)', () => {
    const shiftMon: Shift = {
      id: 'a-flip',
      jobId: 'job-a',
      date: '2026-11-16',
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [{ tagKey: 'flip', label: 'Flip' }],
      status: 'worked',
    };

    // 4a: +$20.00/hr additive flip rule
    const jobAPlus20 = makeJobA();
    jobAPlus20.payRules.push({
      id: 'a-flip-20',
      name: 'Flip pay (+$20/hr)',
      kind: 'tag_hourly',
      tagKey: 'flip',
      rateCentsPerHour: 2000n,
      stacking: 'stack',
      includeInRegularRate: true,
    });
    const resPlus20 = calculateShift(shiftMon, jobAPlus20);
    expect(resPlus20.incomplete).toBe(false);
    expect(resPlus20.grossBeforeOtCents).toBe(72000n); // $480 + $240 = $720.00

    // 4b: 1.5× base multiplier flip rule (total 1.5× = $40 base + $20 extra = $60/hr -> $720.00, NOT $1,200!)
    const jobAMult15 = makeJobA();
    jobAMult15.payRules.push({
      id: 'a-flip-15x',
      name: 'Flip pay (1.5× base)',
      kind: 'tag_multiplier',
      tagKey: 'flip',
      multiplierBps: 15000n,
      stacking: 'stack',
      includeInRegularRate: true,
    });
    const resMult15 = calculateShift(shiftMon, jobAMult15);
    expect(resMult15.incomplete).toBe(false);
    expect(resMult15.grossBeforeOtCents).toBe(72000n); // $480 + $240 = $720.00
  });

  it('Fixture 5: Job C FLSA 29 CFR 778.207 weighted regular-rate overtime (48h nights -> $2,860.00)', () => {
    const jobC = makeJobC();
    const shifts: Shift[] = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19'].map((date, idx) => ({
      id: `c-${idx}`,
      jobId: 'job-c',
      date,
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    }));

    const summary = calculatePeriodSummary([jobC], shifts, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });

    const sumC = summary.jobs[0]!;
    expect(sumC.paidMinutes).toBe(2880n); // 48h
    expect(sumC.overtimeMinutes).toBe(480n); // 8h OT
    const baseLine = sumC.components.find((c) => c.category === 'base')!;
    const nightLine = sumC.components.find((c) => c.category === 'differential')!;
    const otLine = sumC.components.find((c) => c.category === 'overtime')!;
    expect(baseLine.amountCents).toBe(240000n); // $2,400.00
    expect(nightLine.amountCents).toBe(24000n); // $240.00
    expect(otLine.amountCents).toBe(22000n); // 8 * 0.5 * $55 = $220.00
    expect(sumC.grossCents).toBe(286000n); // $2,860.00
    expect(otLine.explanation).toContain('$55.00/hr');
  });

  it('Fixture 6: Check My Pay ($440.00 on Job B vs $448.00 expected -> −$8.00, names Charge $8.00, never mutates expected)', () => {
    const jobB = makeJobB();
    const shiftB: Shift = {
      id: 'b1',
      jobId: 'job-b',
      date: '2026-11-21',
      startTime: '08:00',
      endTime: '16:30',
      unpaidBreakMinutes: 30,
      tags: [{ tagKey: 'charge', label: 'Charge', minutes: 240 }],
      status: 'worked',
    };

    const result = comparePaycheck({
      job: jobB,
      allJobs: [jobB],
      allShifts: [shiftB],
      periodStart: '2026-11-16',
      periodEnd: '2026-11-22',
      amountType: 'gross',
      actualCents: parseDollarsToCents('440.00'),
    });

    expect(result.expectedCents).toBe(44800n);
    expect(result.actualCents).toBe(44000n);
    expect(result.differenceCents).toBe(-800n);
    expect(formatCents(result.differenceCents!)).toBe('−$8.00');
    expect(result.likelyCauses[0]?.title).toContain('Charge');
    expect(result.likelyCauses[0]?.title).toContain('$8.00');
    expect(result.summaryText.toLowerCase()).not.toContain('employer error');
  });
});

describe('Extended Multi-Employer Nursing Pay Scenarios', () => {
  it('Never pools overtime across separate employers, but DOES pool overtime within shared employerGroupId', () => {
    const jobA = makeJobA();
    const jobB = makeJobB();
    const separateShifts: Shift[] = [
      { id: 's1', jobId: 'job-a', date: '2026-11-16', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 's2', jobId: 'job-a', date: '2026-11-17', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 's3', jobId: 'job-a', date: '2026-11-18', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 's4', jobId: 'job-b', date: '2026-11-19', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    ];
    const sepSummary = calculatePeriodSummary([jobA, jobB], separateShifts, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    expect(sepSummary.jobs.every((j) => j.overtimeMinutes === 0n)).toBe(true);

    // Same employer group (ICU + Float Pool at Riverside Health): 36h + 12h = 48h -> 8h OT
    const jobFloat: Job = {
      ...makeJobB(),
      id: 'job-float',
      name: 'Riverside Float',
      employer: 'Riverside Health',
      employerGroupId: 'emp-a', // SAME employer group as Job A!
      rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 4000n }],
    };
    const pooledShifts = separateShifts.map((s) =>
      s.jobId === 'job-b' ? { ...s, jobId: 'job-float' } : s
    );
    const pooledSummary = calculatePeriodSummary([jobA, jobFloat], pooledShifts, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    const totalOtMins = pooledSummary.jobs.reduce((acc, j) => acc + j.overtimeMinutes, 0n);
    expect(totalOtMins).toBe(480n); // 8h OT
    // 48h @ $40 straight = $1,920 + 8h * $20 OT = $160 -> $2,080.00
    expect(pooledSummary.combinedGrossCents).toBe(208000n);
  });

  it('FLSA § 7(j) Healthcare 8-and-80 credits daily >8h OT against the 80h 14-day threshold (no pyramiding)', () => {
    const job880: Job = {
      ...makeJobA(),
      id: 'job-880',
      overtimePolicy: 'healthcare_8_80',
      payPeriodCadence: 'biweekly',
      payPeriodAnchorDate: '2026-11-16',
      payRules: [],
    };
    // 7 shifts of 12h in 14 days = 84h total -> 7 * 4h = 28h daily OT, straight = 56h (<= 80h) -> 28h total OT (NOT 32h!)
    const dates = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
    const shifts: Shift[] = dates.map((d, i) => ({
      id: `h-${i}`,
      jobId: 'job-880',
      date: d,
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    }));
    const res = calculatePeriodSummary([job880], shifts, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-29',
    });
    const j = res.jobs[0]!;
    expect(j.paidMinutes).toBe(5040n); // 84h
    expect(j.overtimeMinutes).toBe(1680n); // 28h OT
    // 84 * $40 = $3,360 + 28 * $20 = $560 -> $3,920.00
    expect(j.grossCents).toBe(392000n);
  });

  it('California daily OT computes >8h..12h @ 1.5x and >12h @ 2.0x accurately', () => {
    const jobCA: Job = {
      ...makeJobA(),
      id: 'job-ca',
      state: 'CA',
      overtimePolicy: 'california_daily',
      payRules: [],
    };
    // One 14-hour shift (07:00–21:00, 0m break) at $40/hr:
    // Base 14h = $560 + 4h * $20 (1.5x premium) = $80 + 2h * $40 (2.0x premium) = $80 -> $720.00
    const shift: Shift = {
      id: 'ca-1',
      jobId: 'job-ca',
      date: '2026-11-16',
      startTime: '07:00',
      endTime: '21:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const res = calculatePeriodSummary([jobCA], [shift], {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    expect(res.jobs[0]!.grossCents).toBe(72000n);
  });

  it('DST spring-forward (-60m) and fall-back (+60m) adjust both paid hours and overnight differentials accurately', () => {
    const jobA = makeJobA();
    const springShift: Shift = {
      id: 'dst-spring',
      jobId: 'job-a',
      date: '2026-03-07', // Sat night into Sun morning spring forward
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
      dstAdjustmentMinutes: -60,
    };
    const springCalc = calculateShift(springShift, jobA);
    expect(springCalc.paidMinutes).toBe(660n); // 11h actual
    // 11h * ($40 base + $4 night + $2.50 weekend) = 11 * $46.50 = $511.50
    expect(springCalc.grossBeforeOtCents).toBe(51150n);

    const fallShift: Shift = {
      id: 'dst-fall',
      jobId: 'job-a',
      date: '2026-10-31', // Sat night into Sun morning fall back
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
      dstAdjustmentMinutes: 60,
    };
    const fallCalc = calculateShift(fallShift, jobA);
    expect(fallCalc.paidMinutes).toBe(780n); // 13h actual
    // 13h * $46.50 = $604.50
    expect(fallCalc.grossBeforeOtCents).toBe(60450n);
  });

  it('Applies mid-period effective-dated base rate raise cleanly', () => {
    const job = makeJobA();
    job.payRules = [];
    job.rateHistory = [
      { effectiveDate: '2026-01-01', baseRateCents: 4000n },
      { effectiveDate: '2026-11-19', baseRateCents: 4500n, note: 'Annual RN step raise' },
    ];
    const shifts: Shift[] = [
      { id: 'r1', jobId: 'job-a', date: '2026-11-16', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'r2', jobId: 'job-a', date: '2026-11-20', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    ];
    const res = calculatePeriodSummary([job], shifts, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    // 12*$40 ($480) + 12*$45 ($540) = $1,020.00
    expect(res.combinedGrossCents).toBe(102000n);
    expect(res.jobs[0]!.components.filter((c) => c.category === 'base')).toHaveLength(2);
  });

  it('Supports all 3 break-window policies (with 30m break + adjacent windows), majority-shift mode, and non-stacking exclusion groups', () => {
    // 1. Adjacent Evening (15:00-23:00, +$3) + Night (23:00-07:00, +$5) on 19:00-07:00 shift with 30m break (11.5h paid):
    // Union of adjacent windows must NEVER exceed 11.5h paid!
    const adjacentRules = [
      {
        id: 'eve',
        name: 'Evening',
        kind: 'time_window' as const,
        rateCentsPerHour: 300n,
        windowStartMin: 15 * 60,
        windowEndMin: 23 * 60,
        stacking: 'stack' as const,
        includeInRegularRate: true,
      },
      {
        id: 'ngt',
        name: 'Night',
        kind: 'time_window' as const,
        rateCentsPerHour: 500n,
        windowStartMin: 23 * 60,
        windowEndMin: 7 * 60,
        stacking: 'stack' as const,
        includeInRegularRate: true,
      },
    ];
    const shift30m: Shift = {
      id: 'adj-30m',
      jobId: 'job-a',
      date: '2026-11-16',
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 30,
      tags: [],
      status: 'worked',
    };

    for (const policy of ['non_window_first', 'midpoint', 'proportional'] as const) {
      const jPol: Job = { ...makeJobA(), breakWindowPolicy: policy, payRules: adjacentRules };
      const cPol = calculateShift(shift30m, jPol);
      const eveMins = cPol.components.find((c) => c.label === 'Evening')?.minutes ?? 0n;
      const ngtMins = cPol.components.find((c) => c.label === 'Night')?.minutes ?? 0n;
      expect(cPol.paidMinutes).toBe(690n); // 11.5h
      if (policy === 'non_window_first') {
        // Both windows occupy the same priority tier at different rates. Its duration cannot assign the break.
        expect(cPol.breakTimeNeeded).toBe(true);
        const timed = calculateShift({ ...shift30m, timedBreaks: [{ offsetMinutes: 120, minutes: 30 }] }, jPol);
        expect(timed.components.filter(c => c.category === 'differential').reduce((v, c) => v + c.minutes, 0n)).toBe(690n);
      } else expect(eveMins + ngtMins, `policy=${policy}`).toBe(690n);
    }

    // 2. Single Evening window (15:00-23:00) on 07:00-19:30 shift with 30m break:
    // non_window_first takes 30m from day hours (07-15) -> full 4.5h Evening;
    // midpoint takes 30m at 13:00-13:30 (also non-window) -> 4.5h;
    // proportional scales 270 * (720 / 750) = 259m!
    const dayEveShift: Shift = {
      id: 'day-eve',
      jobId: 'job-a',
      date: '2026-11-16',
      startTime: '07:00',
      endTime: '19:30',
      unpaidBreakMinutes: 30,
      tags: [],
      status: 'worked',
    };
    const nwfCalc = calculateShift(dayEveShift, { ...makeJobA(), breakWindowPolicy: 'non_window_first', payRules: [adjacentRules[0]!] });
    const propCalc = calculateShift(dayEveShift, { ...makeJobA(), breakWindowPolicy: 'proportional', payRules: [adjacentRules[0]!] });
    expect(nwfCalc.components.find((c) => c.label === 'Evening')?.minutes).toBe(270n);
    expect(propCalc.components.find((c) => c.label === 'Evening')?.minutes).toBe(259n);

    const jobMaj: Job = {
      ...makeJobA(),
      payRules: [
        {
          id: 'night-maj',
          name: 'Night majority',
          kind: 'time_window',
          rateCentsPerHour: 400n,
          windowStartMin: 19 * 60,
          windowEndMin: 7 * 60,
          windowMode: 'majority_shift',
          stacking: 'stack',
          includeInRegularRate: true,
        },
      ],
    };
    // 15:00–03:00 (12h, 8h in night >= 50%) -> ALL 12 paid hours get night diff ($48)
    const shiftMaj: Shift = {
      id: 'maj',
      jobId: 'job-a',
      date: '2026-11-16',
      startTime: '15:00',
      endTime: '03:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const majCalc = calculateShift(shiftMaj, jobMaj);
    expect(majCalc.components.find((c) => c.label === 'Night majority')?.minutes).toBe(720n);
    expect(majCalc.grossBeforeOtCents).toBe(52800n); // $480 + $48

    // Non-stacking exclusion group: higher rule ($20/hr flip) replaces lower ($4/hr night)
    const jobExcl: Job = {
      ...makeJobA(),
      payRules: [
        {
          id: 'r-low',
          name: 'Night diff',
          kind: 'time_window',
          rateCentsPerHour: 400n,
          windowStartMin: 19 * 60,
          windowEndMin: 7 * 60,
          stacking: 'replace_lower_in_group',
          exclusionGroup: 'premium',
          includeInRegularRate: true,
        },
        {
          id: 'r-high',
          name: 'Flip incentive',
          kind: 'tag_hourly',
          tagKey: 'flip',
          rateCentsPerHour: 2000n,
          stacking: 'replace_lower_in_group',
          exclusionGroup: 'premium',
          includeInRegularRate: true,
        },
      ],
    };
    const shiftExcl: Shift = {
      id: 'excl',
      jobId: 'job-a',
      date: '2026-11-16',
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [{ tagKey: 'flip', label: 'Flip' }],
      status: 'worked',
    };
    const exclCalc = calculateShift(shiftExcl, jobExcl);
    expect(exclCalc.grossBeforeOtCents).toBe(72000n); // $480 + $240 (NOT $480 + $240 + $48!)
  });

  it('Covers CA 7th consecutive workday, holiday_date, flat_shift, exact net cents, earned_month multi-period deductions, scheduled OT forecast, and schema hardening', () => {
    // 1. CA 7th consecutive workday: 6 days x 6h (36h straight) + 7th day 10h (8h @ 1.5x + 2h @ 2.0x)
    const jobCA: Job = { ...makeJobA(), id: 'ca7', state: 'CA', overtimePolicy: 'california_daily', payRules: [] };
    const caShifts: Shift[] = [
      '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21',
    ].map((d, i) => ({
      id: `ca6-${i}`, jobId: 'ca7', date: d, startTime: '08:00', endTime: '14:00', unpaidBreakMinutes: 0, tags: [], status: 'worked',
    }));
    caShifts.push({
      id: 'ca-day7', jobId: 'ca7', date: '2026-11-22', startTime: '08:00', endTime: '18:00', unpaidBreakMinutes: 0, tags: [], status: 'worked',
    });
    const caRes = calculatePeriodSummary([jobCA], caShifts, {
      basis: 'pay_period', windowStart: '2026-11-16', windowEnd: '2026-11-22',
    });
    // 46h straight ($1,840) + 8h * $20 ($160) + 2h * $40 ($80) = $2,080.00
    expect(caRes.combinedGrossCents).toBe(208000n);

    // 2. holiday_date (1.5x) + flat_shift ($150 bonus)
    const jobHol: Job = {
      ...makeJobA(),
      payRules: [
        { id: 'hol', name: 'Thanksgiving', kind: 'holiday_date', holidayDates: ['2026-11-26'], multiplierBps: 15000n, stacking: 'stack', includeInRegularRate: true },
        { id: 'cb', name: 'Call-back flat', kind: 'flat_shift', tagKey: 'callback', flatCents: 15000n, stacking: 'stack', includeInRegularRate: true },
      ],
    };
    const holShift: Shift = {
      id: 'h1', jobId: 'job-a', date: '2026-11-26', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0,
      tags: [{ tagKey: 'callback', label: 'Call-back' }], status: 'worked',
    };
    // 12*$40 ($480) + 12*$20 ($240) + $150 flat = $870.00
    expect(calculateShift(holShift, jobHol).grossBeforeOtCents).toBe(87000n);

    // 3. Scheduled forecast includes overtime when a 4th 12h scheduled shift crosses 40h
    const jobPlain: Job = { ...makeJobA(), payRules: [] };
    const schedOtShifts: Shift[] = [
      { id: 'w1', jobId: 'job-a', date: '2026-11-16', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'w2', jobId: 'job-a', date: '2026-11-17', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'w3', jobId: 'job-a', date: '2026-11-18', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'sc4', jobId: 'job-a', date: '2026-11-19', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'scheduled' },
    ];
    const schedRes = calculatePeriodSummary([jobPlain], schedOtShifts, {
      basis: 'pay_period', windowStart: '2026-11-16', windowEnd: '2026-11-22',
    });
    expect(schedRes.combinedGrossCents).toBe(144000n); // Worked: 36h * $40 = $1,440 (untouched!)
    // Scheduled 4th shift adds 12h * $40 ($480) + 8h * $20 OT ($160) = $640.00!
    expect(schedRes.combinedScheduledForecastCents).toBe(64000n);

    // 4. Exact net pay cent calculation + earned_month multi-period deduction scaling
    const netProf: NetProfile = {
      enabled: true,
      filingStatus: 'single',
      federalWithholdingBps: 1000, // 10%
      stateWithholdingBps: 500, // 5%
      includeFica: true, // 7.65%
      perJobDeductions: {
        'job-a': { preTaxRetirementBps: 500, preTaxFixedPerPeriodCents: 10000n, postTaxFixedPerPeriodCents: 2000n },
      },
    };
    // Single shift $1,000 gross (25h * $40):
    // preTaxRet = $50, preTaxFixed = $100 -> preTax = $150 -> taxable = $850
    // fed = $85, state = $42.50, fica = 7.65% of ($1000 - $100 = $900) = $68.85, postTax = $20
    // net = $1000 - ($150 + $85 + $42.50 + $68.85 + $20) = $633.65 (63365n)!
    const job1k: Job = { ...makeJobA(), payRules: [], rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 10000n }] };
    const shift10h: Shift = { id: 'n1', jobId: 'job-a', date: '2026-11-16', startTime: '07:00', endTime: '17:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' };
    const netRes = calculatePeriodSummary([job1k], [shift10h], {
      basis: 'pay_period', windowStart: '2026-11-16', windowEnd: '2026-11-22', netProfile: netProf,
    });
    expect(netRes.combinedEstimatedNetCents).toBe(63365n);

    // earned_month for weekly job in Nov 2026 spans 6 distinct Mon-Sun weeks (Nov 1 Sun + 4 full weeks + Nov 30 Mon) -> preTaxFixed scales > 1x!
    const netMonth = calculatePeriodSummary([job1k], [shift10h], {
      basis: 'earned_month', yearMonth: '2026-11', netProfile: netProf,
    });
    expect(netMonth.jobs[0]!.netBreakdown!.preTaxDeductionsCents).toBeGreaterThan(15000n);

    // 5. Reconcile net mode when disabled flags incompleteExpected cleanly (never compares against $0 silently!)
    const netOffCmp = comparePaycheck({
      job: job1k, allJobs: [job1k], allShifts: [shift10h],
      periodStart: '2026-11-16', periodEnd: '2026-11-22', amountType: 'net', actualCents: 60000n,
    });
    expect(netOffCmp.incompleteExpected).toBe(true);

    // 6. Schema rejects startTime: "24:00" and strips __proto__ keys cleanly
    const demoJson = JSON.parse(exportAppStateJsonString(createDemoState()));
    expect(() =>
      importAppStateJsonString(
        JSON.stringify({
          ...demoJson,
          shifts: [{ ...demoJson.shifts[0], startTime: '24:00' }],
        })
      )
    ).toThrow();
    const withProto = importAppStateJsonString(
      JSON.stringify({
        ...demoJson,
        netProfile: {
          ...demoJson.netProfile,
          perJobDeductions: JSON.parse('{"__proto__":{"preTaxRetirementBps":500,"preTaxFixedPerPeriod":"10.00","postTaxFixedPerPeriod":"0.00"}}'),
        },
      })
    );
    expect(Object.prototype.hasOwnProperty.call(withProto.netProfile.perJobDeductions, '__proto__')).toBe(false);
  });

  it('Separates Earned in Month vs Paid in Month AND preserves full workweek OT across a month boundary', () => {
    const jobA = makeJobA(); // Weekly paid +5d (Nov 16–22 paid Fri Nov 27)
    const jobB = makeJobB(); // Biweekly Nov 16–29 paid +5d = Fri Dec 4!
    const shifts: Shift[] = [
      { id: 'm1', jobId: 'job-a', date: '2026-11-16', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'm2', jobId: 'job-b', date: '2026-11-21', startTime: '08:00', endTime: '16:30', unpaidBreakMinutes: 30, tags: [{ tagKey: 'charge', label: 'Charge', minutes: 240 }], status: 'worked' },
    ];

    const earnedNov = calculatePeriodSummary([jobA, jobB], shifts, {
      basis: 'earned_month',
      yearMonth: '2026-11',
    });
    const paidNov = calculatePeriodSummary([jobA, jobB], shifts, {
      basis: 'paid_month',
      yearMonth: '2026-11',
    });
    const paidDec = calculatePeriodSummary([jobA, jobB], shifts, {
      basis: 'paid_month',
      yearMonth: '2026-12',
    });

    expect(earnedNov.basisLabel).toBe('Earned in November 2026');
    expect(earnedNov.combinedGrossCents).toBe(92800n); // $480 + $448
    expect(paidNov.basisLabel).toBe('Paid in November 2026');
    expect(paidNov.combinedGrossCents).toBe(48000n); // Only Job A paid in Nov (Nov 27); Job B paid Dec 4!
    expect(paidDec.combinedGrossCents).toBe(44800n); // Job B arrives on Dec 4 payday!

    // Workweek straddling Nov 30 (Mon) -> Dec 1..3 (Tue..Thu): 4 x 12h = 48h -> 8h OT belongs to Dec 3 shift!
    const jobC = makeJobC();
    const straddleShifts: Shift[] = [
      { id: 'st1', jobId: 'job-c', date: '2026-11-30', startTime: '19:00', endTime: '07:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'st2', jobId: 'job-c', date: '2026-12-01', startTime: '19:00', endTime: '07:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'st3', jobId: 'job-c', date: '2026-12-02', startTime: '19:00', endTime: '07:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'st4', jobId: 'job-c', date: '2026-12-03', startTime: '19:00', endTime: '07:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    ];
    const earnedDec = calculatePeriodSummary([jobC], straddleShifts, {
      basis: 'earned_month',
      yearMonth: '2026-12',
    });
    // December includes seven hours of the November 30 overnight shift at $55/hour, plus eight OT hours.
    expect(earnedDec.jobs[0]!.overtimeMinutes).toBe(480n);
    expect(earnedDec.jobs[0]!.grossCents).toBe(258500n);
  });

  it('Separates worked vs scheduled shifts, skips cancelled shifts, detects overlaps, and handles optional net', () => {
    const jobA = makeJobA();
    const jobB = makeJobB();
    const shifts: Shift[] = [
      { id: 'w1', jobId: 'job-a', date: '2026-11-16', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'sc1', jobId: 'job-a', date: '2026-11-17', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'scheduled' },
      { id: 'cn1', jobId: 'job-a', date: '2026-11-18', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'cancelled' },
      { id: 'ov1', jobId: 'job-b', date: '2026-11-16', startTime: '15:00', endTime: '23:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    ];

    const netEnabled: NetProfile = {
      enabled: true,
      filingStatus: 'single',
      federalWithholdingBps: 1200,
      stateWithholdingBps: 380,
      includeFica: true,
      perJobDeductions: {},
    };

    const resOff = calculatePeriodSummary([jobA, jobB], shifts, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    expect(resOff.combinedEstimatedNetCents).toBeNull();
    expect(resOff.jobs[0]!.grossCents).toBe(48000n);
    expect(resOff.jobs[0]!.scheduledForecastCents).toBe(48000n);
    expect(resOff.overlapWarnings).toHaveLength(1);

    const resOn = calculatePeriodSummary([jobA, jobB], shifts, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
      netProfile: netEnabled,
    });
    expect(resOn.combinedEstimatedNetCents).not.toBeNull();
    expect(resOn.combinedEstimatedNetCents!).toBeLessThan(resOn.combinedGrossCents);
    expect(resOn.combinedEstimatedNetCents!).toBeGreaterThan(0n);
  });

  it('Round-trips full AppStateData through Zod JSON export/import and rejects malformed backups', () => {
    const demo = createDemoState();
    const json = exportAppStateJsonString(demo);
    const restored = importAppStateJsonString(json);
    expect(restored.jobs).toHaveLength(demo.jobs.length);
    expect(restored.shifts).toHaveLength(demo.shifts.length);
    expect(restored.jobs[0]!.rateHistory[0]!.baseRateCents).toBe(4000n);

    expect(() => importAppStateJsonString('{"schemaVersion": 99}')).toThrow();
    expect(() => importAppStateJsonString('not-json')).toThrow();
    expect(() =>
      importAppStateJsonString(
        JSON.stringify({ ...JSON.parse(json), jobs: [{ ...JSON.parse(json).jobs[0], rateHistory: [{ effectiveDate: '2026-02-30', baseRate: '40.00' }] }] })
      )
    ).toThrow();
  });
});

describe('Hardening & Regulatory Precision Suite (FLSA, 8-and-80, CA § 510/§ 556, Alvarado)', () => {
  it('TKT-003: Supports continuous weekly span (Fri 19:00 -> Mon 07:00) accurately in a single rule', () => {
    const job: Job = {
      ...makeJobA(),
      payRules: [
        {
          id: 'wknd-span',
          name: 'Weekend (Fri 19:00–Mon 07:00)',
          kind: 'time_window',
          rateCentsPerHour: 300n,
          spanStartDay: 5,
          spanEndDay: 1,
          windowStartMin: 19 * 60,
          windowEndMin: 7 * 60,
          stacking: 'stack',
          includeInRegularRate: true,
        },
      ],
    };
    const cases: Array<{ date: string; start: string; end: string; expectedMins: bigint }> = [
      { date: '2026-07-10', start: '00:00', end: '07:00', expectedMins: 0n }, // Fri early AM -> 0
      { date: '2026-07-10', start: '19:00', end: '07:00', expectedMins: 720n }, // Fri 19 -> Sat 07 -> 12h
      { date: '2026-07-11', start: '07:00', end: '19:00', expectedMins: 720n }, // Sat day -> 12h
      { date: '2026-07-12', start: '19:00', end: '07:30', expectedMins: 720n }, // Sun 19 -> Mon 07:30 -> 12h (stops at Mon 07:00)
      { date: '2026-07-13', start: '07:00', end: '19:00', expectedMins: 0n }, // Mon day -> 0
    ];
    for (const c of cases) {
      const sh: Shift = {
        id: `sp-${c.date}-${c.start}`,
        jobId: job.id,
        date: c.date,
        startTime: c.start,
        endTime: c.end,
        unpaidBreakMinutes: 0,
        tags: [],
        status: 'worked',
      };
      const calc = calculateShift(sh, job);
      const mins = calc.components.find((x) => x.category === 'differential')?.minutes ?? 0n;
      expect(mins, `${c.date} ${c.start}-${c.end}`).toBe(c.expectedMins);
    }
  });

  it('TKT-004 & RED-07: Deduplicates case-insensitive shift tags & treats empty daysOfWeek strictly as never-matching', () => {
    const job: Job = {
      ...makeJobB(),
      payRules: [
        ...makeJobB().payRules,
        {
          id: 'empty-days',
          name: 'Empty days rule',
          kind: 'time_window',
          rateCentsPerHour: 500n,
          daysOfWeek: [],
          windowStartMin: 0,
          windowEndMin: 1440,
          stacking: 'stack',
          includeInRegularRate: true,
        },
      ],
    };
    const sh: Shift = {
      id: 'dup-tag-1',
      jobId: job.id,
      date: '2026-11-21',
      startTime: '08:00',
      endTime: '16:30',
      unpaidBreakMinutes: 30,
      tags: [
        { tagKey: 'charge', label: 'Charge', minutes: 240 },
        { tagKey: 'CHARGE', label: 'Charge', minutes: 240 },
      ],
      status: 'worked',
    };
    const calc = calculateShift(sh, job);
    expect(calc.components.filter((c) => c.label === 'Charge')).toHaveLength(1);
    expect(calc.components.find((c) => c.label === 'Empty days rule')).toBeUndefined();
    expect(calc.grossBeforeOtCents).toBe(44800n);
  });

  it('RED-01/03/04/05/07: Schema rejects extreme years, prototype keys, duplicate IDs, dangling jobId, untrimmed dates, duplicate daysOfWeek', () => {
    const demoObj = JSON.parse(exportAppStateJsonString(createDemoState()));
    const badVariants: unknown[] = [
      // RED-01: extreme dates
      { ...demoObj, shifts: [{ ...demoObj.shifts[0], date: '9999-12-31' }] },
      { ...demoObj, shifts: [{ ...demoObj.shifts[0], date: '0100-01-01' }] },
      // RED-03: forbidden prototype keys as IDs or tags
      { ...demoObj, jobs: [{ ...demoObj.jobs[0], id: 'toString' }], shifts: [] },
      { ...demoObj, shifts: [{ ...demoObj.shifts[0], tags: [{ tagKey: '__proto__', label: 'Bad' }] }] },
      // RED-04: duplicate IDs & dangling shift.jobId
      { ...demoObj, jobs: [demoObj.jobs[0], demoObj.jobs[0]] },
      { ...demoObj, shifts: [demoObj.shifts[0], demoObj.shifts[0]] },
      { ...demoObj, shifts: [{ ...demoObj.shifts[0], jobId: 'non-existent-job' }] },
      // RED-05: untrimmed date / time
      { ...demoObj, shifts: [{ ...demoObj.shifts[0], date: ' 2026-11-16 ' }] },
      // RED-07: duplicate daysOfWeek
      {
        ...demoObj,
        jobs: [
          {
            ...demoObj.jobs[0],
            payRules: [{ ...demoObj.jobs[0].payRules[0], daysOfWeek: [6, 6] }],
          },
          ...demoObj.jobs.slice(1),
        ],
      },
    ];
    for (const bad of badVariants) {
      expect(() => importAppStateJsonString(JSON.stringify(bad))).toThrow();
    }
  });

  it('CS-10: Cross-month telescoped OT allocation has ZERO cent drift with repeating-decimal rates', () => {
    const job: Job = {
      ...makeJobA(),
      rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 4133n }], // $41.33/hr -> repeating decimal!
      payRules: [
        {
          id: 'night-odd',
          name: 'Night',
          kind: 'time_window',
          rateCentsPerHour: 317n, // $3.17/hr
          windowStartMin: 19 * 60,
          windowEndMin: 7 * 60,
          stacking: 'stack',
          includeInRegularRate: true,
        },
      ],
    };
    // Week straddling Nov 30 -> Dec 1..4 (5 shifts = 60h, 20h OT split across Nov 30 and Dec!)
    const shifts: Shift[] = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map(
      (date, i) => ({
        id: `drift-${i}`,
        jobId: job.id,
        date,
        startTime: i % 2 === 0 ? '19:00' : '07:00',
        endTime: i % 2 === 0 ? '07:00' : '19:00',
        unpaidBreakMinutes: 30,
        timedBreaks: [{ offsetMinutes: 240, minutes: 30 }],
        tags: [],
        status: 'worked',
      })
    );
    const nov = calculatePeriodSummary([job], shifts, { basis: 'earned_month', yearMonth: '2026-11' });
    const dec = calculatePeriodSummary([job], shifts, { basis: 'earned_month', yearMonth: '2026-12' });
    const full = calculatePeriodSummary([job], shifts, {
      basis: 'pay_period',
      windowStart: '2026-11-30',
      windowEnd: '2026-12-06',
    });
    expect(nov.combinedGrossCents + dec.combinedGrossCents).toBe(full.combinedGrossCents);
  });

  it('S2-BLUE #6: CA § 556 7th-day exemption (<=30h/wk & <=6h/day) and Alvarado flat-bonus OT math', () => {
    // 1. CA § 556 exemption: 7 consecutive days of 4h each = 28h/wk <= 30h & every day <= 6h -> 0 OT!
    const jobCA: Job = {
      ...makeJobA(),
      id: 'ca-exempt',
      state: 'CA',
      overtimePolicy: 'california_daily',
      payRules: [],
    };
    const shortWeek: Shift[] = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
      id: `s556-${d}`,
      jobId: 'ca-exempt',
      date: `2026-11-${16 + d}`,
      startTime: '08:00',
      endTime: '12:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    }));
    const exemptRes = calculatePeriodSummary([jobCA], shortWeek, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    expect(exemptRes.jobs[0]!.overtimeMinutes).toBe(0n);
    expect(exemptRes.combinedGrossCents).toBe(28n * 4000n);

    // 2. Alvarado flat-bonus OT: 1 shift 10h (8h non-OT + 2h 1.5x OT) @ $40/hr + $80 flat bonus
    // Non-flat regular rate = $40/hr -> 2h * 0.5 * $40 = $40.00
    // Alvarado flat bonus per non-OT hour = $80 / 8h = $10/hr -> 2h * 1.5 * $10 = $30.00
    // Total = $400 base + $80 flat + $70 OT = $550.00 (55000n)!
    const jobAlv: Job = {
      ...jobCA,
      id: 'ca-alv',
      payRules: [
        {
          id: 'flat-bonus',
          name: 'Bonus',
          kind: 'flat_shift',
          tagKey: 'bonus',
          flatCents: 8000n,
          stacking: 'stack',
          includeInRegularRate: true,
        },
      ],
    };
    const alvShift: Shift = {
      id: 'alv-1',
      jobId: 'ca-alv',
      date: '2026-11-16',
      startTime: '07:00',
      endTime: '17:00',
      unpaidBreakMinutes: 0,
      tags: [{ tagKey: 'bonus', label: 'Bonus' }],
      status: 'worked',
    };
    const alvRes = calculatePeriodSummary([jobAlv], [alvShift], {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    expect(alvRes.combinedGrossCents).toBe(55000n);
  });

  it('CS-05, CS-09 & S2-BLUE #8: Archived job history preserved, pooled OT normalized, and pooled scheduled OT projected', () => {
    const jobArchived: Job = { ...makeJobA(), archived: true, payRules: [] };
    const oldShift: Shift = {
      id: 'old-1',
      jobId: jobArchived.id,
      date: '2026-11-16',
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const hist = calculatePeriodSummary([jobArchived], [oldShift], {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    expect(hist.combinedGrossCents).toBe(48000n);
    expect(hist.jobs[0]!.archived).toBe(true);
    const cmpArchived = comparePaycheck({
      job: jobArchived,
      allJobs: [jobArchived],
      allShifts: [oldShift],
      periodStart: '2026-11-16',
      periodEnd: '2026-11-22',
      amountType: 'gross',
      actualCents: 48000n,
    });
    expect(cmpArchived.differenceCents).toBe(0n);

    // Pooled scheduled OT: 36h worked on Job A + 12h scheduled on Job Float (same employerGroupId) -> +$640 ($480 + $160 OT)!
    const j1: Job = { ...makeJobA(), payRules: [] };
    const j2: Job = {
      ...makeJobB(),
      id: 'job-float-2',
      employerGroupId: j1.employerGroupId,
      rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 4000n }],
      payRules: [],
    };
    const poolSched: Shift[] = [
      { id: 'pw1', jobId: j1.id, date: '2026-11-16', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'pw2', jobId: j1.id, date: '2026-11-17', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'pw3', jobId: j1.id, date: '2026-11-18', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'ps4', jobId: j2.id, date: '2026-11-19', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'scheduled' },
    ];
    const proj = calculatePeriodSummary([j1, j2], poolSched, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    expect(proj.combinedGrossCents).toBe(144000n);
    expect(proj.combinedScheduledForecastCents).toBe(64000n);
  });

  it('RED-02 & CS-15: Detects cross-boundary/paid_month overlaps and caps 1,000 stacked overlaps fast', () => {
    const jobA = makeJobA();
    const jobB = makeJobB();
    // Shift on windowEnd (Nov 22 19:00->Nov 23 07:00) overlaps Nov 23 06:00->18:00!
    const crossEdge: Shift[] = [
      { id: 'ce1', jobId: jobA.id, date: '2026-11-22', startTime: '19:00', endTime: '07:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'ce2', jobId: jobB.id, date: '2026-11-23', startTime: '06:00', endTime: '18:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    ];
    const edgeSum = calculatePeriodSummary([jobA, jobB], crossEdge, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    expect(edgeSum.overlapWarnings).toHaveLength(1);

    // 1,000 stacked overlapping shifts must finish fast and cap overlapWarnings at 50!
    const stacked: Shift[] = Array.from({ length: 1000 }, (_, i) => ({
      id: `stk-ov-${i}`,
      jobId: jobA.id,
      date: '2026-11-16',
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    }));
    const t0 = performance.now();
    const stackRes = calculatePeriodSummary([jobA], stacked, {
      basis: 'pay_period',
      windowStart: '2026-11-16',
      windowEnd: '2026-11-22',
    });
    expect(stackRes.overlapWarnings.length).toBe(50);
    expect(stackRes.overlapOverflowCount).toBeGreaterThan(0);
    const maxOverlapMs = process.env.CI ? 1500 : 300;
    expect(performance.now() - t0).toBeLessThan(maxOverlapMs);
  });

  it('P1-BLK-1: Boundary payroll dates (1900-01-01 & 2200-12-31) calculate across all 3 views without throwing, while partial spanStartDay is rejected', () => {
    const job = makeJobA();
    const boundaryShifts: Shift[] = [
      { id: 'b-min', jobId: job.id, date: '1900-01-01', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'b-max', jobId: job.id, date: '2200-12-31', startTime: '19:00', endTime: '07:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    ];
    for (const cfg of [
      { basis: 'pay_period' as const, windowStart: '1900-01-01', windowEnd: '1900-01-07' },
      { basis: 'paid_month' as const, yearMonth: '1900-01' },
      { basis: 'pay_period' as const, windowStart: '2200-12-25', windowEnd: '2200-12-31' },
      { basis: 'paid_month' as const, yearMonth: '2200-12' },
    ]) {
      const s = calculatePeriodSummary([job], boundaryShifts, cfg);
      expect(s.combinedGrossCents).toBeGreaterThanOrEqual(0n);
    }

    // Partial spanStartDay without spanEndDay rejected by schema
    const demoObj = JSON.parse(exportAppStateJsonString(createDemoState()));
    expect(() =>
      importAppStateJsonString(
        JSON.stringify({
          ...demoObj,
          jobs: [
            {
              ...demoObj.jobs[0],
              payRules: [{ ...demoObj.jobs[0].payRules[0], spanStartDay: 5 }],
            },
            ...demoObj.jobs.slice(1),
          ],
        })
      )
    ).toThrow();
  });

  it('Zero-PII Support Diagnostics never leaks hospital names, rates, shift notes, or dollar figures', () => {
    const demo = createDemoState();
    const diag = buildSafeDiagnosticSummary({
      state: demo,
      storageMode: 'indexeddb',
      isOnline: false,
      swReady: true,
      errorMessage: 'Unexpected mismatch near $1,494.75 total',
    });
    expect(diag).toContain('App version: v1.1.0');
    expect(diag).toContain('Counts only: 3 jobs');
    expect(diag).toContain('$[redacted]');
    expect(diag).not.toContain('Riverside');
    expect(diag).not.toContain('Midwest');
    expect(diag).not.toContain('1,494.75');
    expect(diag).not.toContain('ICU Pod B');
  });

  it('State metadata stamps reference tax year and flags AK/CO/NV statutory daily-OT notices', () => {
    expect(REFERENCE_STATE_TAX_YEAR).toBe(2026);
    for (const code of ['AK', 'CO', 'NV'] as const) {
      const info = getStateInfo(code);
      expect(info.defaultOvertimePolicy).toBe('flsa_40');
      expect(info.dailyOvertimeNotice).toBeTruthy();
      expect(info.dailyOvertimeNotice).toContain('FLSA');
    }
    expect(getStateInfo('CA').defaultOvertimePolicy).toBe('california_daily');
    expect(getStateInfo('CA').dailyOvertimeNotice).toBeUndefined();
    expect(getStateInfo('IA').dailyOvertimeNotice).toBeUndefined();
  });
});
