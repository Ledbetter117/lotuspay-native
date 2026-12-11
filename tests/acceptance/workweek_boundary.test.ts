import { describe, expect, it } from 'vitest';
import { calculatePeriodSummary, comparePaycheck, createDemoState, exportAppStateJsonString,
  importAppStateJsonString, type Job, type Shift } from '../../src/engine';

const job: Job = { ...createDemoState().jobs[0]!, payRules: [], overtimePolicy: 'flsa_40',
  breakWindowPolicy: 'non_window_first', workweekStartDay: 1 };
const shift = (date: string, startTime: string, endTime: string, extra: Partial<Shift> = {}): Shift =>
  ({ id: date + startTime, date, jobId: job.id, startTime, endTime, status: 'worked',
    unpaidBreakMinutes: 0, tags: [], ...extra });
const forty = ['16', '17', '18', '19'].map(day => shift('2026-11-' + day, '08:00', '18:00'));
const overnight = shift('2026-11-22', '20:00', '08:00');
const options = { basis: 'earned_month' as const, yearMonth: '2026-11' };
const sum = (shifts: Shift[], jobs = [job]) => calculatePeriodSummary(jobs, shifts, options);

describe('An overnight entry keeps one identity across payroll boundaries', () => {
  it('keeps conflicting pooled OT incomplete through job reordering, archiving, import and paycheck comparison', () => {
    const a = { ...job, id: 'policy-a', name: 'First job', overtimePolicy: 'none' as const };
    const b = { ...job, id: 'policy-b', name: 'Second job' };
    const work = [...forty, shift('2026-11-20', '08:00', '18:00')].map(s => ({ ...s, jobId: b.id }));
    const state = createDemoState();
    for (const jobs of [[a, b], [b, a], [{ ...a, archived: true }, b], [a, { ...b, archived: true }]]) {
      const stored = importAppStateJsonString(exportAppStateJsonString({ ...state, jobs, shifts: work, paychecks: [] }));
      const report = sum(stored.shifts, stored.jobs);
      const row = report.jobs.find(j => j.jobId === b.id)!;
      expect(report.incomplete).toBe(true);
      expect(row.overtimePoolConflict).toMatch(/overtime policy/i);
      expect(report.combinedGrossCents).toBe(200000n);
      expect(row.components.some(c => c.category === 'overtime')).toBe(false);
      const check = comparePaycheck({ job: b, allJobs: jobs, allShifts: work, amountType: 'gross',
        periodStart: '2026-11-16', periodEnd: '2026-11-22', actualCents: 200000n });
      expect(check.expectedCents).toBeNull();
      expect(check.differenceCents).toBeNull();
      expect(check.knownGrossCents).toBe(200000n);
    }
    const separate = { ...a, employerGroupId: 'different' };
    expect(sum(work, [separate, b]).combinedGrossCents).toBe(220000n);
    const matched = { ...a, overtimePolicy: b.overtimePolicy, payPeriodAnchorDate: '2026-11-19' };
    expect(sum(work, [matched, b]).combinedGrossCents).toBe(220000n);
    expect(sum(work, [matched, b]).incomplete).toBe(false);
    expect(sum(work, [{ ...matched, workweekStartDay: 0 }, b]).incomplete).toBe(true);
    const h = { ...b, overtimePolicy: 'healthcare_8_80' as const, payPeriodAnchorDate: '2026-11-16' };
    const pool = { ...h, id: a.id, payPeriodAnchorDate: '2026-11-30', archived: true };
    expect(sum(work, [pool, h]).incomplete).toBe(false);
    expect(sum(work, [{ ...pool, payPeriodAnchorDate: '2026-11-23' }, h]).incomplete).toBe(true);
  });
  it('allocates four hours to the closing week, matching the independently entered split', () => {
    expect(sum(forty).combinedGrossCents).toBe(160000n);
    const split = [shift('2026-11-22', '20:00', '00:00'), shift('2026-11-23', '00:00', '08:00')];
    for (const parts of [[overnight], split]) {
      const result = sum([...forty, ...parts]);
      expect(result.combinedGrossCents).toBe(216000n);
      expect(result.jobs[0]!.overtimeMinutes).toBe(240n);
    }
    const other = { ...job, id: 'other', employerGroupId: 'separate' };
    expect(sum([...forty, { ...overnight, jobId: other.id }], [job, other]).combinedGrossCents).toBe(208000n);
    const paid = (yearMonth: string) => calculatePeriodSummary([job], [...forty, overnight], { basis: 'paid_month', yearMonth });
    expect(paid('2026-11').combinedGrossCents).toBe(184000n);
    expect(paid('2026-12').combinedGrossCents).toBe(32000n);
  });

  it.each([[120, 213000n, 210n], [360, 214000n, 240n]] as const)(
    'deducts an observed half-hour at elapsed minute %i once', (offsetMinutes, cents, overtime) => {
      const withBreak = { ...overnight, unpaidBreakMinutes: 30, timedBreaks: [{ offsetMinutes, minutes: 30 }] };
      const result = sum([...forty, withBreak]);
      expect(result.incomplete).toBe(false);
      expect(result.combinedGrossCents).toBe(cents);
      expect(result.combinedPaidMinutes).toBe(3090n);
      expect(result.jobs[0]!.overtimeMinutes).toBe(overtime);
    });

  it('reports the known subtotal and affected source shift only when break timing matters', () => {
    const untimed = { ...overnight, unpaidBreakMinutes: 30 };
    const result = sum([...forty, untimed]);
    expect(result.incomplete).toBe(true);
    expect(result.combinedGrossCents).toBe(206000n);
    expect(result.jobs[0]!.breakTimeNeededShiftIds).toEqual([overnight.id]);
    const other = { ...job, id: 'other', employerGroupId: 'separate' };
    const otherWeek = [...forty, shift('2026-11-20', '08:00', '10:00')].map(s =>
      ({ ...s, jobId: other.id, id: 'other-' + s.id }));
    expect(sum([...forty, untimed, ...otherWeek], [job, other]).jobs[1]!.grossCents).toBe(172000n);
    const only = sum([untimed]);
    expect(only.incomplete).toBe(false);
    expect(only.combinedGrossCents).toBe(46000n);
    const compare = comparePaycheck({ job, allJobs: [job], allShifts: [...forty, untimed],
      periodStart: '2026-11-16', periodEnd: '2026-11-29', amountType: 'gross', actualCents: 206000n });
    expect(compare.incompleteExpected).toBe(true);
    expect(compare.summaryText).toMatch(/break time needed/i);
  });

  it('assigns rate changes and actual window premiums to their earned dates and preserves one flat amount', () => {
    const rateJob: Job = { ...job, overtimePolicy: 'none',
      rateHistory: [...job.rateHistory, { effectiveDate: '2026-11-23', baseRateCents: 5000n }],
      payRules: [
        { id: 'monday', name: 'Monday night', kind: 'time_window', effectiveDate: '2026-11-23',
          windowStartMin: 0, windowEndMin: 240, rateCentsPerHour: 500n, stacking: 'stack', includeInRegularRate: true },
        { id: 'flat', name: 'Charge', kind: 'flat_shift', tagKey: 'charge', flatCents: 3000n,
          stacking: 'stack', includeInRegularRate: true },
      ] };
    const entry = { ...overnight, tags: [{ tagKey: 'charge', label: 'Charge' }] };
    const result = sum([entry], [rateJob]);
    expect(result.combinedGrossCents).toBe(61000n);
    const halves = ['2026-11-22', '2026-11-23'].map(date =>
      calculatePeriodSummary([rateJob], [entry], { basis: 'pay_period', windowStart: date, windowEnd: date }));
    expect(halves[0]!.combinedPaidMinutes).toBe(240n);
    expect(halves[1]!.combinedPaidMinutes).toBe(480n);
    expect(halves[0]!.combinedGrossCents + halves[1]!.combinedGrossCents).toBe(61000n);
    expect(result.jobs[0]!.shiftCalculations).toHaveLength(1);
  });

  it('completes two fully overtime weeks if every possible allocation pays the same combined cent total', () => {
    const followingForty = ['23', '24', '25', '26'].map(day => shift('2026-11-' + day, '09:00', '19:00'));
    const held = { ...overnight, unpaidBreakMinutes: 30 };
    const rows = [...forty, ...followingForty];
    expect(sum([...rows, held]).incomplete).toBe(false);
    expect(sum([...rows, held]).combinedGrossCents).toBe(389000n);
    // Each individual period still needs the break time.
    const closing = calculatePeriodSummary([job], [...rows, held], { basis: 'pay_period',
      windowStart: '2026-11-16', windowEnd: '2026-11-22' });
    expect(closing.incomplete).toBe(true);
  });

  it.each(['california_daily', 'healthcare_8_80'] as const)('uses civil workdays for %s', overtimePolicy => {
    const daily = { ...job, overtimePolicy };
    const single = sum([overnight], [daily]);
    expect(single.combinedGrossCents).toBe(48000n);
    expect(single.jobs[0]!.overtimeMinutes).toBe(0n);
    const earlier = shift('2026-11-22', '10:00', '18:00');
    const lateBreak = { ...overnight, unpaidBreakMinutes: 30, timedBreaks: [{ offsetMinutes: 360, minutes: 30 }] };
    expect(sum([earlier, lateBreak], [daily]).combinedGrossCents).toBe(86000n);
  });

  it('rounds the sum of California hourly and flat-bonus premium fractions once', () => {
    const ca: Job = { ...job, overtimePolicy: 'california_daily',
      rateHistory: [{ effectiveDate: '2026-01-01', baseRateCents: 32n }],
      payRules: [{ id: 'flat', tagKey: 'bonus', name: 'Flat', kind: 'flat_shift',
        flatCents: 80n, includeInRegularRate: true, stacking: 'stack' }] };
    const entry = shift('2026-11-16', '08:00', '16:01', { tags: [{ tagKey: 'bonus', label: 'Bonus' }] });
    const result = sum([entry], [ca]);
    expect(result.jobs[0]!.components.find(c => c.category === 'overtime')!.amountCents).toBe(1n);
    expect(result.combinedGrossCents).toBe(338n);
  });

  it('retains the full weekly premium when an early untimed shift straddles a report cutoff before the OT threshold', () => {
    const early = shift('2026-11-30', '19:00', '07:00', { unpaidBreakMinutes: 30 });
    const later = ['01', '02', '03', '04'].map(day => shift('2026-12-' + day, '09:00', '19:00'));
    const dec = calculatePeriodSummary([job], [early, ...later], { basis: 'earned_month', yearMonth: '2026-12' });
    expect(dec.incomplete).toBe(true);
    expect(dec.jobs[0]!.overtimeMinutes).toBe(690n);
    expect(dec.jobs[0]!.components.filter(c => c.category === 'overtime').map(c => c.amountCents)).toEqual([23000n]);
  });

  it('preserves old exports, round-trips timed offsets, rejects malformed or overlapping break intervals', () => {
    const state = { ...createDemoState(), jobs: [job], shifts: [overnight], paychecks: [] };
    expect(JSON.parse(exportAppStateJsonString(state)).schemaVersion).toBe(1);
    const timedBreaks = [{ offsetMinutes: 60, minutes: 15 }, { offsetMinutes: 300, minutes: 15 }];
    const rich = exportAppStateJsonString({ ...state, shifts: [{ ...overnight, unpaidBreakMinutes: 30, timedBreaks }] });
    expect(JSON.parse(rich).schemaVersion).toBe(2);
    expect(importAppStateJsonString(rich).shifts[0]!.timedBreaks).toEqual(timedBreaks);
    for (const o of [50, 70, 720, -1, 15.5]) {
      const wire = JSON.parse(rich);
      wire.shifts[0].timedBreaks[1].offsetMinutes = o;
      expect(() => importAppStateJsonString(JSON.stringify(wire))).toThrow();
    }
    const differentSum = JSON.parse(rich);
    differentSum.shifts[0].unpaidBreakMinutes = 31;
    expect(() => importAppStateJsonString(JSON.stringify(differentSum))).toThrow();
    for (const field of ['timeZoneID', 'futurePayBasis']) {
      const unsupported = JSON.parse(rich);
      unsupported.shifts[0][field] = 'native-only';
      expect(() => importAppStateJsonString(JSON.stringify(unsupported))).toThrow();
    }
    const unmarked = JSON.parse(rich);
    delete unmarked.format;
    expect(() => importAppStateJsonString(JSON.stringify(unmarked))).toThrow();
  });
});
