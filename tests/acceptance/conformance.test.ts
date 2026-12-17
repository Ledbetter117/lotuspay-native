import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  calculatePeriodSummary,
  createDemoState,
  deserializeAppState,
  estimateJobNetPay,
  exportAppStateJsonString,
  getPayPeriodsPaidInMonth,
  importAppStateJsonString,
  parseDollarsToCents,
  parseHoursToMinutes,
  parseSignedDollarsToCents,
  sanitizeCurrencyInput,
  type AppStateData,
  type Job,
  type NetProfile,
  type Shift,
} from '../../src/engine';

interface WireEngineVector {
  id: string;
  finding: string;
  from: string;
  through: string;
  jobs: unknown[];
  shifts: unknown[];
  expected: {
    grossCents: number;
    isComplete: boolean;
    perJobCents: Record<string, number>;
    issueKind?: 'break' | 'tag';
  };
}

interface WireReportVector {
  id: string;
  finding: string;
  fixturePath?: string;
  basis: 'earned' | 'paid' | 'period';
  yearMonth?: string;
  windowStart?: string;
  windowEnd?: string;
  onDate: string;
  jobs?: unknown[];
  shifts?: unknown[];
  expectedGrossTotal: number;
  expectedPaydays?: string[];
  expectedRows: Array<{
    jobId: string;
    gross: number;
    forecast: number;
    net: number | null;
  }>;
}

interface WireBackupVector {
  id: string;
  finding: string;
  expectTsValid: boolean;
  expectTsErrorContains?: string;
  expectSwiftValid: boolean;
  expectSwiftV1ExportValid?: boolean;
  payload: unknown;
}

interface ConformanceFile {
  engineVectors: WireEngineVector[];
  reportVectors: WireReportVector[];
  wireVectors: WireBackupVector[];
}

const repoRoot = process.cwd();
const vectors: ConformanceFile = JSON.parse(
  readFileSync(resolve(repoRoot, 'conformance/vectors.json'), 'utf8')
) as ConformanceFile;

function decodeWireJobsAndShifts(jobs: unknown[], shifts: unknown[]): { jobs: Job[]; shifts: Shift[] } {
  const wire = {
    schemaVersion: 1,
    theme: 'lotus-dawn',
    defaultState: 'IA',
    isDemoData: false,
    jobs,
    shifts,
    paychecks: [],
    netProfile: {
      enabled: false,
      filingStatus: 'single',
      federalWithholdingBps: 1200,
      stateWithholdingBps: 380,
      includeFica: true,
      perJobDeductions: {},
    },
  };
  const state = deserializeAppState(wire);
  return { jobs: state.jobs, shifts: state.shifts };
}

describe('Shared Cross-Engine Conformance Suite (conformance/vectors.json)', () => {
  describe('Engine pay-math vectors (TS <-> Swift PayCore)', () => {
    for (const vec of vectors.engineVectors) {
      it(`[${vec.finding}] ${vec.id}`, () => {
        const { jobs, shifts } = decodeWireJobsAndShifts(vec.jobs, vec.shifts);
        const summary = calculatePeriodSummary(jobs, shifts, {
          basis: 'pay_period',
          windowStart: vec.from,
          windowEnd: vec.through,
        });

        expect(summary.combinedGrossCents).toBe(BigInt(vec.expected.grossCents));
        expect(!summary.incomplete).toBe(vec.expected.isComplete);

        for (const row of summary.jobs) {
          const expectedJobGross = BigInt(vec.expected.perJobCents[row.jobId] ?? 0);
          expect(row.grossCents, `${vec.id} job=${row.jobId}`).toBe(expectedJobGross);
        }
        for (const [jobId, expectedCents] of Object.entries(vec.expected.perJobCents)) {
          const row = summary.jobs.find((j) => j.jobId === jobId);
          expect(row?.grossCents ?? 0n, `${vec.id} expected job=${jobId}`).toBe(BigInt(expectedCents));
        }

        if (vec.expected.issueKind === 'break') {
          const breakIds = summary.jobs.flatMap((j) => j.breakTimeNeededShiftIds);
          expect(breakIds.length, `${vec.id} breakTimeNeededShiftIds`).toBeGreaterThan(0);
        } else if (vec.expected.issueKind === 'tag') {
          const tagIds = summary.jobs.flatMap((j) => j.tagTimeNeededShiftIds ?? []);
          expect(tagIds.length, `${vec.id} tagTimeNeededShiftIds`).toBeGreaterThan(0);
        }
      });
    }
  });

  describe('Report vectors (TS <-> Swift LotusReports)', () => {
    for (const vec of vectors.reportVectors) {
      it(`[${vec.finding}] ${vec.id}`, () => {
        let jobs: Job[];
        let shifts: Shift[];
        let netProfile: NetProfile | undefined;

        if (vec.fixturePath) {
          const state = importAppStateJsonString(readFileSync(resolve(repoRoot, vec.fixturePath), 'utf8'));
          jobs = state.jobs;
          shifts = state.shifts;
          netProfile = state.netProfile;
        } else {
          const decoded = decodeWireJobsAndShifts(vec.jobs ?? [], vec.shifts ?? []);
          jobs = decoded.jobs;
          shifts = decoded.shifts;
        }

        const basis =
          vec.basis === 'paid'
            ? ('paid_month' as const)
            : vec.basis === 'earned'
              ? ('earned_month' as const)
              : ('pay_period' as const);

        const summary = calculatePeriodSummary(jobs, shifts, {
          basis,
          yearMonth: vec.yearMonth,
          windowStart: vec.windowStart,
          windowEnd: vec.windowEnd,
          netProfile,
        });

        expect(summary.combinedGrossCents).toBe(BigInt(vec.expectedGrossTotal));
        for (const expRow of vec.expectedRows) {
          const actual = summary.jobs.find((j) => j.jobId === expRow.jobId);
          expect(actual, `${vec.id} row ${expRow.jobId}`).toBeDefined();
          expect(actual!.grossCents, `${vec.id} ${expRow.jobId} gross`).toBe(BigInt(expRow.gross));
          expect(actual!.scheduledForecastCents, `${vec.id} ${expRow.jobId} forecast`).toBe(BigInt(expRow.forecast));
          expect(actual!.estimatedNetCents, `${vec.id} ${expRow.jobId} net`).toBe(
            expRow.net === null ? null : BigInt(expRow.net)
          );
        }

        if (vec.expectedPaydays) {
          const windows = getPayPeriodsPaidInMonth(jobs[0]!, vec.yearMonth!);
          expect(windows.map((w) => w.paydayDate)).toEqual(vec.expectedPaydays);
        }
      });
    }
  });

  describe('Wire & backup contract vectors (TS schema.ts <-> Swift Backup)', () => {
    for (const vec of vectors.wireVectors) {
      it(`[${vec.finding}] ${vec.id}`, () => {
        const raw = JSON.stringify(vec.payload);
        if (vec.expectTsValid) {
          const parsed = importAppStateJsonString(raw);
          const reexported = exportAppStateJsonString(parsed);
          const reparsed = importAppStateJsonString(reexported);
          expect(reparsed.jobs.length).toBe(parsed.jobs.length);
          expect(reparsed.shifts.length).toBe(parsed.shifts.length);
        } else if (vec.expectTsErrorContains) {
          expect(() => importAppStateJsonString(raw)).toThrow(vec.expectTsErrorContains);
        } else {
          expect(() => importAppStateJsonString(raw)).toThrow();
        }
      });
    }
  });

  describe('TypeScript engine hardening regressions (LP-37, LP-41, LP-43, LP-44, LP-48)', () => {
    it('[LP-44] Zod v4 jitless mode is active to prevent CSP eval violations', () => {
      expect(z.config().jitless).toBe(true);
    });

    it('[LP-37] serializeAppState strips empty timedBreaks: [] so v1 export is self-importable', () => {
      const demo: AppStateData = {
        ...createDemoState(),
        shifts: createDemoState().shifts.map((s, idx) => (idx === 0 ? { ...s, timedBreaks: [] } : s)),
      };
      const exported = exportAppStateJsonString(demo);
      const raw = JSON.parse(exported) as { schemaVersion: number; shifts: Array<{ timedBreaks?: unknown }> };
      expect(raw.schemaVersion).toBe(1);
      expect(raw.shifts[0]!.timedBreaks).toBeUndefined();
      const restored = importAppStateJsonString(exported);
      expect(restored.shifts.length).toBe(demo.shifts.length);
    });

    it('[LP-41] Unsupported native v2 backup throws friendly guidance instead of raw Zod JSON', () => {
      const nativeFuture = {
        ...JSON.parse(exportAppStateJsonString(createDemoState())),
        schemaVersion: 2,
        format: 'lotuspay-native-v99',
      };
      try {
        importAppStateJsonString(JSON.stringify(nativeFuture));
        expect.fail('Expected native backup error');
      } catch (err) {
        expect(err).toBeInstanceOf(RangeError);
        expect((err as Error).message).toBe('Open this native backup in the iPhone app.');
      }
    });

    it('[LP-43] estimateJobNetPay honors numeric periodScaleNum === 0 and parseHoursToMinutes caps whole digits', () => {
      const profile: NetProfile = {
        enabled: true,
        filingStatus: 'single',
        federalWithholdingBps: 1200,
        stateWithholdingBps: 380,
        includeFica: true,
        perJobDeductions: {
          'job-1': { preTaxRetirementBps: 500, preTaxFixedPerPeriodCents: 10000n, postTaxFixedPerPeriodCents: 5000n },
        },
      };
      const fromNum = estimateJobNetPay(100000n, 'job-1', profile, 0, 1);
      const fromBig = estimateJobNetPay(100000n, 'job-1', profile, 0n, 1n);
      expect(fromNum).toEqual(fromBig);
      expect(fromNum!.preTaxDeductionsCents).toBe(5000n);
      expect(fromNum!.postTaxDeductionsCents).toBe(0n);

      expect(parseHoursToMinutes('12.5')).toBe(750n);
      expect(() => parseHoursToMinutes('9'.repeat(500))).toThrow(RangeError);
    });

    it('[LP-48] sanitizeCurrencyInput accepts Unicode minus and leading dot while strictly rejecting mistyped commas', () => {
      expect(sanitizeCurrencyInput('−$8.00')).toBe('-8.00');
      expect(parseSignedDollarsToCents(sanitizeCurrencyInput('−$8.00'))).toBe(-800n);
      expect(sanitizeCurrencyInput('−$1,494.75')).toBe('-1494.75');
      expect(sanitizeCurrencyInput('.50')).toBe('0.50');
      expect(sanitizeCurrencyInput('$.50')).toBe('0.50');
      expect(sanitizeCurrencyInput('−$.50')).toBe('-0.50');
      expect(parseDollarsToCents(sanitizeCurrencyInput('$.50'))).toBe(50n);
      expect(parseSignedDollarsToCents(sanitizeCurrencyInput('−$.50'))).toBe(-50n);
      expect(() => parseDollarsToCents(sanitizeCurrencyInput('40,50'))).toThrow(RangeError);
      expect(() => parseDollarsToCents(sanitizeCurrencyInput('1,2,3'))).toThrow(RangeError);
    });
  });
});
