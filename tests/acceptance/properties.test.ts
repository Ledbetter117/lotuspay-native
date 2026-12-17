import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  calculatePeriodSummary,
  computeWallElapsedMinutes,
  createDemoState,
  deserializeAppState,
  serializeAppState,
  type Shift,
} from '../../src/engine';

const VALID_DATES = [
  '2026-11-16',
  '2026-11-17',
  '2026-11-18',
  '2026-11-19',
  '2026-11-20',
  '2026-11-21',
  '2026-11-22',
];

const timeArb = fc
  .tuple(fc.integer({ min: 0, max: 23 }), fc.constantFrom(0, 15, 30, 45))
  .map(([h, m]) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);

const shiftArb = fc
  .record({
    idx: fc.integer({ min: 1, max: 99999 }),
    jobId: fc.constantFrom('job-a-icu', 'job-b-agency', 'job-c-er'),
    date: fc.constantFrom(...VALID_DATES),
    startTime: timeArb,
    endTime: timeArb,
    unpaidBreakMinutes: fc.constantFrom(0, 15, 30, 45, 60),
    status: fc.constantFrom<'worked' | 'scheduled' | 'cancelled'>('worked', 'worked', 'scheduled', 'cancelled'),
    includeCharge: fc.boolean(),
  })
  .map(
    (r): Shift => ({
      id: `fc-${r.idx}-${r.date}-${r.startTime}`,
      jobId: r.jobId,
      date: r.date,
      startTime: r.startTime,
      endTime: r.endTime,
      unpaidBreakMinutes: Math.min(r.unpaidBreakMinutes, computeWallElapsedMinutes(r.startTime, r.endTime)),
      status: r.status,
      tags: r.includeCharge && r.jobId === 'job-b-agency' ? [{ tagKey: 'charge', label: 'Charge', minutes: 120 }] : [],
    })
  );

describe('Property-Based Pay Invariants (fast-check)', () => {
  const demo = createDemoState();

  it('guarantees exact cent conservation (combined == sum of jobs == sum of components) across randomized schedules', () => {
    fc.assert(
      fc.property(fc.array(shiftArb, { minLength: 0, maxLength: 14 }), (shifts) => {
        // Deduplicate IDs cleanly
        const uniqueShifts = shifts.map((s, i) => ({ ...s, id: `p-${i}` }));
        const summary = calculatePeriodSummary(demo.jobs, uniqueShifts, {
          basis: 'pay_period',
          windowStart: '2026-11-16',
          windowEnd: '2026-11-22',
        });

        let sumJobs = 0n;
        for (const job of summary.jobs) {
          expect(job.grossCents >= 0n).toBe(true);
          expect(job.paidMinutes >= 0n).toBe(true);
          let sumComps = 0n;
          for (const c of job.components) {
            expect(c.amountCents >= 0n).toBe(true);
            sumComps += c.amountCents;
          }
          expect(sumComps).toBe(job.grossCents);
          sumJobs += job.grossCents;
        }
        expect(sumJobs).toBe(summary.combinedGrossCents);
      }),
      { numRuns: 100 }
    );
  });

  it('guarantees adding an unknown tag NEVER alters combined gross and ALWAYS marks incomplete', () => {
    fc.assert(
      fc.property(fc.array(shiftArb, { minLength: 1, maxLength: 8 }), (shifts) => {
        const worked = shifts.map((s, i) => ({ ...s, id: `u-${i}`, status: 'worked' as const }));
        const base = calculatePeriodSummary(demo.jobs, worked, {
          basis: 'pay_period',
          windowStart: '2026-11-16',
          windowEnd: '2026-11-22',
        });
        const mutated = worked.map((s, i) =>
          i === 0
            ? { ...s, tags: [...s.tags, { tagKey: 'unknown_unconfigured_bonus', label: 'Mystery Bonus' }] }
            : s
        );
        const after = calculatePeriodSummary(demo.jobs, mutated, {
          basis: 'pay_period',
          windowStart: '2026-11-16',
          windowEnd: '2026-11-22',
        });
        expect(after.combinedGrossCents).toBe(base.combinedGrossCents);
        expect(after.incomplete).toBe(true);
      }),
      { numRuns: 60 }
    );
  });

  it('guarantees JSON serialization/deserialization round-trip preserves exact cent totals identically', () => {
    fc.assert(
      fc.property(fc.array(shiftArb, { minLength: 0, maxLength: 10 }), (shifts) => {
        const uniqueShifts = shifts.map((s, i) => ({ ...s, id: `rt-${i}` }));
        const state = { ...demo, shifts: uniqueShifts };
        const roundTripped = deserializeAppState(serializeAppState(state));
        const before = calculatePeriodSummary(state.jobs, state.shifts, {
          basis: 'pay_period',
          windowStart: '2026-11-16',
          windowEnd: '2026-11-22',
        });
        const after = calculatePeriodSummary(roundTripped.jobs, roundTripped.shifts, {
          basis: 'pay_period',
          windowStart: '2026-11-16',
          windowEnd: '2026-11-22',
        });
        expect(after.combinedGrossCents).toBe(before.combinedGrossCents);
        expect(after.combinedPaidMinutes).toBe(before.combinedPaidMinutes);
      }),
      { numRuns: 50 }
    );
  });
});
