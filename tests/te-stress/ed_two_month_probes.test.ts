import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  calculatePeriodSummary,
  calculateShift,
  comparePaycheck,
  formatCents,
  formatMinutesAsHours,
  importAppStateJsonString,
  type AppStateData,
  type Job,
  type Shift,
} from '../../src/engine';

const fixtureRaw = readFileSync(
  resolve(process.cwd(), 'tests/te-stress/ed_2month_fixture.json'),
  'utf8'
);

describe('2-Month ED Evaluation Adversarial T&E Stress Probes (Zero-Defect Verification)', () => {
  const state: AppStateData = importAppStateJsonString(fixtureRaw);

  it('PROBE 1: Full 2-month ED schedule summary (July + August Earned vs July/Aug/Sep Paid exact cent conservation)', () => {
    const originalJuly = calculatePeriodSummary(state.jobs, state.shifts, { basis: 'earned_month', yearMonth: '2026-07' });
    expect(originalJuly.jobs.find(j => j.jobId === 'hosp-travel')!.breakTimeNeededShiftIds).toContain('ed-20-m1a');
    const unresolved = calculatePeriodSummary(state.jobs, state.shifts, {
      basis: 'pay_period', windowStart: '2026-07-01', windowEnd: '2026-08-31',
    });
    const travel = unresolved.jobs.find(j => j.jobId === 'hosp-travel')!;
    expect(travel.breakTimeNeededShiftIds).toEqual(['ed-20-m1a']);
    // All legal break placements leave the four-hour 0.5x premium intact. The 1x tier varies.
    expect(travel.components.filter(c => c.category === 'overtime' && c.shiftIds.includes('ed-25-m2a'))
      .map(c => [c.minutes, c.amountCents])).toEqual([[240n, 17941n]]);
    const rural = unresolved.jobs.find(j => j.jobId === 'hosp-rural')!;
    // Exact weighted OT is 273,787.5 eligible cents × 630 / (2 × 3,480) = 24,782.489... cents.
    expect(rural.components.find(c => c.category === 'overtime' && c.shiftIds.includes('ed-22-m1b'))!.amountCents).toBe(24782n);
    expect(unresolved.combinedGrossCents).toBe(2729672n);
    // Supply the July 31 overnight break for this conservation check; keep the original legacy fixture above.
    const shifts = state.shifts.map(s => s.id === 'ed-20-m1a'
      ? { ...s, timedBreaks: [{ offsetMinutes: 300, minutes: s.unpaidBreakMinutes }] } : s);
    const earnedJul = calculatePeriodSummary(state.jobs, shifts, {
      basis: 'earned_month',
      yearMonth: '2026-07',
      netProfile: state.netProfile,
    });
    const earnedAug = calculatePeriodSummary(state.jobs, shifts, {
      basis: 'earned_month',
      yearMonth: '2026-08',
      netProfile: state.netProfile,
    });
    const fullTwoMonth = calculatePeriodSummary(state.jobs, shifts, {
      basis: 'pay_period',
      windowStart: '2026-07-01',
      windowEnd: '2026-08-31',
      netProfile: state.netProfile,
    });

    const paidJul = calculatePeriodSummary(state.jobs, shifts, {
      basis: 'paid_month',
      yearMonth: '2026-07',
      netProfile: state.netProfile,
    });
    const paidAug = calculatePeriodSummary(state.jobs, shifts, {
      basis: 'paid_month',
      yearMonth: '2026-08',
      netProfile: state.netProfile,
    });
    const paidSep = calculatePeriodSummary(state.jobs, shifts, {
      basis: 'paid_month',
      yearMonth: '2026-09',
      netProfile: state.netProfile,
    });

    const sumEarned = earnedJul.combinedGrossCents + earnedAug.combinedGrossCents;
    const sumPaid =
      paidJul.combinedGrossCents + paidAug.combinedGrossCents + paidSep.combinedGrossCents;

    console.log('\n[TE-PROBE-1] 2-Month ED Schedule Summary:');
    console.log(
      '  Earned July 2026 :',
      formatCents(earnedJul.combinedGrossCents),
      `(${formatMinutesAsHours(earnedJul.combinedPaidMinutes)}h, overlaps=${earnedJul.overlapWarnings.length}, incomplete=${earnedJul.incomplete})`
    );
    console.log(
      '  Earned Aug  2026 :',
      formatCents(earnedAug.combinedGrossCents),
      `(${formatMinutesAsHours(earnedAug.combinedPaidMinutes)}h, sched=+${formatCents(earnedAug.combinedScheduledForecastCents)}, overlaps=${earnedAug.overlapWarnings.length})`
    );
    console.log('  Full 62-day gross:', formatCents(fullTwoMonth.combinedGrossCents));
    console.log(
      '  Paid Jul/Aug/Sep :',
      formatCents(paidJul.combinedGrossCents),
      '/',
      formatCents(paidAug.combinedGrossCents),
      '/',
      formatCents(paidSep.combinedGrossCents),
      '=> Sum:',
      formatCents(sumPaid)
    );

    // Strict cent conservation across ALL views
    expect(sumEarned).toBe(fullTwoMonth.combinedGrossCents);
    expect(sumPaid).toBe(fullTwoMonth.combinedGrossCents);

    for (const s of [earnedJul, earnedAug, fullTwoMonth, paidJul, paidAug, paidSep]) {
      let jobSum = 0n;
      for (const j of s.jobs) {
        let compSum = 0n;
        for (const c of j.components) compSum += c.amountCents;
        expect(compSum, `${s.basisLabel} ${j.jobName} component sum`).toBe(j.grossCents);
        jobSum += j.grossCents;
      }
      expect(jobSum, `${s.basisLabel} combined job sum`).toBe(s.combinedGrossCents);
    }
  });

  it('PROBE 2 [TKT-003 FIXED]: Standard hospital weekend window "Fri 19:00 – Mon 07:00" works accurately in a SINGLE continuous weekly-span rule', () => {
    const hosp = state.jobs[0]!;
    const singleRuleJob: Job = {
      ...hosp,
      payRules: [
        {
          id: 'wknd-fri-mon',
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
    const satDayShift: Shift = {
      id: 'sat-day',
      jobId: hosp.id,
      date: '2026-07-11', // Saturday 07:00-19:00 -> ALL 12h (720m) inside Fri 19:00–Mon 07:00!
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const friEarlyMorningShift: Shift = {
      id: 'fri-am',
      jobId: hosp.id,
      date: '2026-07-10', // Friday 00:00-07:00 -> BEFORE weekend starts at Fri 19:00 -> 0m!
      startTime: '00:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const satCalc = calculateShift(satDayShift, singleRuleJob);
    const friCalc = calculateShift(friEarlyMorningShift, singleRuleJob);
    const satWkndMins = satCalc.components.find((c) => c.category === 'differential')?.minutes ?? 0n;
    const friWkndMins = friCalc.components.find((c) => c.category === 'differential')?.minutes ?? 0n;
    expect(satWkndMins).toBe(720n);
    expect(friWkndMins).toBe(0n);
  });

  it('PROBE 3 [TKT-004 FIXED]: Case-insensitive duplicate shift tags on same shift deduplicate cleanly without double-paying', () => {
    const city = state.jobs.find((j) => j.id === 'hosp-city')!;
    const dupTagShift: Shift = {
      id: 'dup-tag',
      jobId: city.id,
      date: '2026-07-08',
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [
        { tagKey: 'charge', label: 'Charge', minutes: 240 },
        { tagKey: 'CHARGE', label: 'Charge', minutes: 240 },
      ],
      status: 'worked',
    };
    const calc = calculateShift(dupTagShift, city);
    const chargeLines = calc.components.filter((c) => c.label === 'Charge RN');
    expect(chargeLines).toHaveLength(1);
    expect(chargeLines[0]!.amountCents).toBe(1000n);
  });

  it('PROBE 4 [TKT-006 & TKT-007 FIXED]: Check My Pay catches 1.5x OT 30-min meal deductions AND custom 2-week pay_period scales weekly fixed deductions 2x', () => {
    const rural = state.jobs.find((j) => j.id === 'hosp-rural')!;
    const otShift: Shift = {
      id: 'rural-ot-meal',
      jobId: rural.id,
      date: '2026-07-07',
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const with30mBreak = calculatePeriodSummary(
      [rural],
      [{ ...otShift, unpaidBreakMinutes: 30 }],
      { basis: 'pay_period', windowStart: '2026-07-06', windowEnd: '2026-07-19' }
    );
    const cmpOtMeal = comparePaycheck({
      job: rural,
      allJobs: [rural],
      allShifts: [otShift],
      periodStart: '2026-07-06',
      periodEnd: '2026-07-19',
      amountType: 'gross',
      actualCents: with30mBreak.combinedGrossCents,
    });
    const caughtOtMeal = cmpOtMeal.likelyCauses.some((c) => c.title.includes('30-min meal'));
    expect(caughtOtMeal).toBe(true);

    // Case 4b: 2-week custom pay_period on weekly job ($85/wk pre-tax fixed + 6% ret)
    // Gross = 24 * $44.75 = $1,074.00; 6% ret = $64.44; 2x $85 fixed = $170.00 -> $234.44 (23444n)!
    const city = state.jobs.find((j) => j.id === 'hosp-city')!;
    const cityShifts: Shift[] = [
      { id: 'c1', jobId: city.id, date: '2026-07-06', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'c2', jobId: city.id, date: '2026-07-13', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    ];
    const twoWeekSummary = calculatePeriodSummary([city], cityShifts, {
      basis: 'pay_period',
      windowStart: '2026-07-05',
      windowEnd: '2026-07-18',
      netProfile: state.netProfile,
    });
    expect(twoWeekSummary.jobs[0]!.netBreakdown!.preTaxDeductionsCents).toBe(23444n);
  });

  it('PROBE 5: Identical startTime === endTime ("07:00"–"07:00") calculates a 24-hour shift cleanly (paired with explicit UI warning)', () => {
    const travel = state.jobs.find((j) => j.id === 'hosp-travel')!;
    const sameTimeShift: Shift = {
      id: 'same-time',
      jobId: travel.id,
      date: '2026-07-10',
      startTime: '07:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const calc = calculateShift(sameTimeShift, travel);
    expect(calc.paidMinutes).toBe(1440n);
  });

  it('PROBE 6: Overnight shift ending on July 4th holiday (2026-07-03 19:00 -> 2026-07-04 07:30) + exact adjacency vs true overlap', () => {
    const rural = state.jobs.find((j) => j.id === 'hosp-rural')!;
    const jul3Night: Shift = {
      id: 'jul3-night',
      jobId: rural.id,
      date: '2026-07-03',
      startTime: '19:00',
      endTime: '07:30',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked',
    };
    const jul3Calc = calculateShift(jul3Night, rural);
    expect(jul3Calc.components.find((c) => c.category === 'holiday')?.minutes).toBe(450n);
    expect(jul3Calc.components.find((c) => c.label.includes('Weekend'))?.minutes).toBe(450n);

    const adjacentShifts: Shift[] = [
      { id: 'adj1', jobId: 'hosp-rural', date: '2026-07-10', startTime: '19:00', endTime: '07:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'adj2', jobId: 'hosp-city', date: '2026-07-11', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    ];
    expect(
      calculatePeriodSummary(state.jobs, adjacentShifts, {
        basis: 'pay_period',
        windowStart: '2026-07-06',
        windowEnd: '2026-07-12',
      }).overlapWarnings
    ).toHaveLength(0);

    const overlapShifts: Shift[] = [
      { id: 'ov1', jobId: 'hosp-rural', date: '2026-07-10', startTime: '19:00', endTime: '07:30', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
      { id: 'ov2', jobId: 'hosp-city', date: '2026-07-11', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    ];
    expect(
      calculatePeriodSummary(state.jobs, overlapShifts, {
        basis: 'pay_period',
        windowStart: '2026-07-06',
        windowEnd: '2026-07-12',
      }).overlapWarnings
    ).toHaveLength(1);
  });

  it('PROBE 7: Non-stacking exclusion group vs Holiday rule interaction on Travel ED', () => {
    const travel = state.jobs.find((j) => j.id === 'hosp-travel')!;
    const travelCombo: Shift = {
      id: 'trav-combo',
      jobId: travel.id,
      date: '2026-07-03',
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [{ tagKey: 'flip', label: 'Flip' }],
      status: 'worked',
    };
    const tc = calculateShift(travelCombo, travel);
    expect(tc.components.find((c) => c.label.includes('Night'))).toBeUndefined();
    expect(tc.components.find((c) => c.label.includes('Flip'))?.amountCents).toBe(26400n);
    expect(tc.components.find((c) => c.category === 'holiday')?.minutes).toBe(420n);
  });
});
