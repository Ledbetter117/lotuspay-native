import { describe, expect, it } from 'vitest';
import {
  calculatePeriodSummary,
  comparePaycheck,
  type Job,
  type PeriodSummary,
  type Shift,
} from '../../src/engine';

/**
 * Frozen acceptance oracle checker that takes ANY pay calculator implementation
 * and verifies all 6 core clinical invariants. Used to prove our test oracle
 * genuinely FAILS on every historical bug class (planted-mutant self-test!).
 */
interface OracleVerdict {
  passed: boolean;
  failedChecks: string[];
}

type CalcFn = (
  jobs: Job[],
  shifts: Shift[],
  windowStart: string,
  windowEnd: string
) => PeriodSummary;

type CompareFn = (
  job: Job,
  allJobs: Job[],
  allShifts: Shift[],
  actualCents: bigint
) => { expectedCents: bigint; differenceCents: bigint; topCauseTitle: string };

function runCanonicalOracle(calcFn: CalcFn, compareFn: CompareFn): OracleVerdict {
  const failedChecks: string[] = [];

  const jobA: Job = {
    id: 'job-a',
    name: 'Job A',
    employer: 'Riverside Health',
    employerGroupId: 'emp-a',
    facility: 'ICU',
    role: 'RN',
    employmentType: 'FT',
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
        name: 'Night',
        kind: 'time_window',
        rateCentsPerHour: 400n,
        windowStartMin: 1140,
        windowEndMin: 420,
        stacking: 'stack',
        includeInRegularRate: true,
      },
      {
        id: 'a-wknd',
        name: 'Weekend',
        kind: 'time_window',
        rateCentsPerHour: 250n,
        daysOfWeek: [0, 6],
        windowStartMin: 0,
        windowEndMin: 1440,
        stacking: 'stack',
        includeInRegularRate: true,
      },
    ],
  };

  const jobB: Job = {
    id: 'job-b',
    name: 'Job B',
    employer: 'Agency',
    employerGroupId: 'emp-b',
    facility: 'Float',
    role: 'RN',
    employmentType: 'PRN',
    colorSwatchId: 'pond-jade',
    colorHex: '#0F766E',
    state: 'IA',
    rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 5500n }],
    payPeriodCadence: 'weekly',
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

  const jobC: Job = {
    id: 'job-c',
    name: 'Job C',
    employer: 'Regional',
    employerGroupId: 'emp-c',
    facility: 'ER',
    role: 'RN',
    employmentType: 'FT',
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
        name: 'Night',
        kind: 'time_window',
        rateCentsPerHour: 500n,
        windowStartMin: 1140,
        windowEndMin: 420,
        stacking: 'stack',
        includeInRegularRate: true,
      },
    ],
  };

  // Check 1: Fri->Sat overnight + multi-job combined = $1,494.75
  const weekShifts: Shift[] = [
    { id: 'a1', jobId: 'job-a', date: '2026-11-16', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    { id: 'a2', jobId: 'job-a', date: '2026-11-20', startTime: '19:00', endTime: '07:30', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    { id: 'b1', jobId: 'job-b', date: '2026-11-21', startTime: '08:00', endTime: '16:30', unpaidBreakMinutes: 30, tags: [{ tagKey: 'charge', label: 'Charge', minutes: 240 }], status: 'worked' },
  ];
  const s1 = calcFn([jobA, jobB], weekShifts, '2026-11-16', '2026-11-22');
  if (s1.combinedGrossCents !== 149475n) {
    failedChecks.push(`combined_week_expected_149475_got_${s1.combinedGrossCents}`);
  }

  // Check 2: Unset flip tag must mark incomplete and keep $1,494.75
  const unsetShifts = weekShifts.map((s) =>
    s.id === 'b1' ? { ...s, tags: [...s.tags, { tagKey: 'flip', label: 'Flip' }] } : s
  );
  const s2 = calcFn([jobA, jobB], unsetShifts, '2026-11-16', '2026-11-22');
  if (!s2.incomplete || s2.combinedGrossCents !== 149475n) {
    failedChecks.push('unset_flip_incomplete_flag');
  }

  // Check 3: 1.5x flip multiplier must yield $720.00 (no base double-count)
  const jobAFlip: Job = {
    ...jobA,
    payRules: [
      ...jobA.payRules,
      { id: 'f15', name: 'Flip', kind: 'tag_multiplier', tagKey: 'flip', multiplierBps: 15000n, stacking: 'stack', includeInRegularRate: true },
    ],
  };
  const s3 = calcFn(
    [jobAFlip],
    [{ id: 'af', jobId: 'job-a', date: '2026-11-16', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [{ tagKey: 'flip', label: 'Flip' }], status: 'worked' }],
    '2026-11-16',
    '2026-11-22'
  );
  if (s3.combinedGrossCents !== 72000n) {
    failedChecks.push(`flip_15x_expected_72000_got_${s3.combinedGrossCents}`);
  }

  // Check 4: FLSA 29 CFR 778.207 weighted OT on Job C = $2,860.00
  const shiftsC: Shift[] = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19'].map((date, idx) => ({
    id: `c${idx}`,
    jobId: 'job-c',
    date,
    startTime: '19:00',
    endTime: '07:00',
    unpaidBreakMinutes: 0,
    tags: [],
    status: 'worked',
  }));
  const s4 = calcFn([jobC], shiftsC, '2026-11-16', '2026-11-22');
  if (s4.combinedGrossCents !== 286000n) {
    failedChecks.push(`flsa_ot_expected_286000_got_${s4.combinedGrossCents}`);
  }

  // Check 5: Separate employers must NEVER pool OT (36h Job A + 12h Job B = 0h OT)
  const sepShifts: Shift[] = [
    { id: 'x1', jobId: 'job-a', date: '2026-11-16', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    { id: 'x2', jobId: 'job-a', date: '2026-11-17', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    { id: 'x3', jobId: 'job-a', date: '2026-11-18', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
    { id: 'x4', jobId: 'job-b', date: '2026-11-19', startTime: '07:00', endTime: '19:00', unpaidBreakMinutes: 0, tags: [], status: 'worked' },
  ];
  const s5 = calcFn([jobA, jobB], sepShifts, '2026-11-16', '2026-11-22');
  const pooledOt = s5.jobs.reduce((acc, j) => acc + j.overtimeMinutes, 0n);
  if (pooledOt !== 0n) {
    failedChecks.push(`employer_isolation_violated_ot_${pooledOt}`);
  }

  // Check 6: Check My Pay sign (-$8.00) and Charge attribution
  const cmp = compareFn(jobB, [jobB], [weekShifts[2]!], 44000n);
  if (cmp.expectedCents !== 44800n || cmp.differenceCents !== -800n || !cmp.topCauseTitle.toLowerCase().includes('charge')) {
    failedChecks.push(`check_my_pay_mismatch_${cmp.differenceCents}`);
  }

  return { passed: failedChecks.length === 0, failedChecks };
}

const realCalc: CalcFn = (jobs, shifts, windowStart, windowEnd) =>
  calculatePeriodSummary(jobs, shifts, { basis: 'pay_period', windowStart, windowEnd });

const realCompare: CompareFn = (job, allJobs, allShifts, actualCents) => {
  const res = comparePaycheck({
    job,
    allJobs,
    allShifts,
    periodStart: '2026-11-16',
    periodEnd: '2026-11-22',
    amountType: 'gross',
    actualCents,
  });
  return {
    expectedCents: res.expectedCents!,
    differenceCents: res.differenceCents!,
    topCauseTitle: res.likelyCauses[0]?.title ?? '',
  };
};

describe('Planted-Mutant Self-Test (Proves Oracle Can Fail on Every Historical Bug Class)', () => {
  it('PASSES on the real production pay engine', () => {
    const verdict = runCanonicalOracle(realCalc, realCompare);
    expect(verdict.failedChecks).toEqual([]);
    expect(verdict.passed).toBe(true);
  });

  it('FAILS on Mutant 1: drops Saturday weekend overlap on Fri→Sat overnight shift', () => {
    const mutant: CalcFn = (jobs, shifts, ws, we) => {
      const stripped = jobs.map((j) => ({
        ...j,
        payRules: j.payRules.filter((r) => !r.daysOfWeek?.includes(6)),
      }));
      return realCalc(stripped, shifts, ws, we);
    };
    const verdict = runCanonicalOracle(mutant, realCompare);
    expect(verdict.passed).toBe(false);
    expect(verdict.failedChecks.some((c) => c.startsWith('combined_week'))).toBe(true);
  });

  it('FAILS on Mutant 2: excludes night differential from FLSA OT weighted regular rate', () => {
    const mutant: CalcFn = (jobs, shifts, ws, we) => {
      const stripped = jobs.map((j) => ({
        ...j,
        payRules: j.payRules.map((r) => ({ ...r, includeInRegularRate: false })),
      }));
      return realCalc(stripped, shifts, ws, we);
    };
    const verdict = runCanonicalOracle(mutant, realCompare);
    expect(verdict.passed).toBe(false);
    expect(verdict.failedChecks.some((c) => c.startsWith('flsa_ot'))).toBe(true);
  });

  it('FAILS on Mutant 3: double-counts base pay on 1.5x Flip multiplier', () => {
    const mutant: CalcFn = (jobs, shifts, ws, we) => {
      const broken = jobs.map((j) => ({
        ...j,
        payRules: j.payRules.map((r) =>
          r.kind === 'tag_multiplier' && r.multiplierBps ? { ...r, multiplierBps: r.multiplierBps + 10000n } : r
        ),
      }));
      return realCalc(broken, shifts, ws, we);
    };
    const verdict = runCanonicalOracle(mutant, realCompare);
    expect(verdict.passed).toBe(false);
    expect(verdict.failedChecks.some((c) => c.startsWith('flip_15x'))).toBe(true);
  });

  it('FAILS on Mutant 4: silently ignores unset Flip rule instead of marking incomplete', () => {
    const mutant: CalcFn = (jobs, shifts, ws, we) => {
      const res = realCalc(jobs, shifts, ws, we);
      return { ...res, incomplete: false };
    };
    const verdict = runCanonicalOracle(mutant, realCompare);
    expect(verdict.passed).toBe(false);
    expect(verdict.failedChecks).toContain('unset_flip_incomplete_flag');
  });

  it('FAILS on Mutant 5: pools overtime across separate employers', () => {
    const mutant: CalcFn = (jobs, shifts, ws, we) => {
      const pooled = jobs.map((j) => ({ ...j, employerGroupId: 'WRONG_GLOBAL_POOL' }));
      return realCalc(pooled, shifts, ws, we);
    };
    const verdict = runCanonicalOracle(mutant, realCompare);
    expect(verdict.passed).toBe(false);
    expect(verdict.failedChecks.some((c) => c.startsWith('employer_isolation'))).toBe(true);
  });

  it('FAILS on Mutant 6: inverts Check My Pay sign (+$8 instead of -$8)', () => {
    const mutantCompare: CompareFn = (job, allJobs, allShifts, actualCents) => {
      const res = realCompare(job, allJobs, allShifts, actualCents);
      return { ...res, differenceCents: -res.differenceCents };
    };
    const verdict = runCanonicalOracle(realCalc, mutantCompare);
    expect(verdict.passed).toBe(false);
    expect(verdict.failedChecks.some((c) => c.startsWith('check_my_pay'))).toBe(true);
  });
});
