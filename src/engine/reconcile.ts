import { calculatePeriodSummary } from './calculator';
import { formatCents, rateMinutesToCents, roundHalfUpDiv } from './money';
import type {
  DiscrepancyCause,
  Job,
  NetProfile,
  PaycheckComparison,
  Shift,
} from './types';

export interface ComparePaycheckInput {
  job: Job;
  allJobs: Job[];
  allShifts: Shift[];
  periodStart: string;
  periodEnd: string;
  amountType: 'gross' | 'net';
  actualCents: bigint;
  netProfile?: NetProfile;
}

/**
 * "Check my pay" reconciliation engine.
 * - Compares Gross-vs-Gross or Net-vs-Net for the same job and period (including archived jobs!).
 * - Computes exact signed difference: actualCents - expectedCents (negative = paycheck lower than expected).
 * - Ranks plain-language likely causes without mutating expected pay or declaring employer error.
 */
export function comparePaycheck(input: ComparePaycheckInput): PaycheckComparison {
  const summary = calculatePeriodSummary(input.allJobs, input.allShifts, {
    basis: 'pay_period',
    windowStart: input.periodStart,
    windowEnd: input.periodEnd,
    netProfile: input.netProfile,
    forceIncludeJobId: input.job.id,
  });

  const jobSummary = summary.jobs.find((j) => j.jobId === input.job.id);
  const netNotEnabled = input.amountType === 'net' && !input.netProfile?.enabled;

  if (jobSummary?.overtimePoolConflict && jobSummary.paidMinutes > 0n) {
    return {
      jobId: input.job.id, jobName: input.job.name, periodStart: input.periodStart, periodEnd: input.periodEnd,
      amountType: input.amountType, actualCents: input.actualCents, expectedCents: null, differenceCents: null,
      knownGrossCents: jobSummary.grossCents, incompleteExpected: true,
      summaryText: `Overtime settings needed. ${jobSummary.overtimePoolConflict}`, likelyCauses: [],
    };
  }
  if (jobSummary?.breakTimeNeededShiftIds.length) {
    const ids = new Set(jobSummary.breakTimeNeededShiftIds);
    const dates = [...new Set(input.allShifts.filter(s => ids.has(s.id)).map(s => `${s.date} ${s.startTime}`))].join(', ');
    return {
      jobId: input.job.id, jobName: input.job.name, periodStart: input.periodStart, periodEnd: input.periodEnd,
      amountType: input.amountType, actualCents: input.actualCents, expectedCents: null, differenceCents: null,
      knownGrossCents: jobSummary.grossCents, incompleteExpected: true,
      summaryText: `Break time needed for ${dates}. Edit the shift in Overview and add the unpaid break time to compare your paycheck.`,
      likelyCauses: [],
    };
  }

  if (jobSummary?.tagTimeNeededShiftIds?.length) {
    const ids = new Set(jobSummary.tagTimeNeededShiftIds);
    const dates = [...new Set(input.allShifts.filter(s => ids.has(s.id)).map(s => `${s.date} ${s.startTime}`))].join(', ');
    return {
      jobId: input.job.id, jobName: input.job.name, periodStart: input.periodStart, periodEnd: input.periodEnd,
      amountType: input.amountType, actualCents: input.actualCents, expectedCents: null, differenceCents: null,
      knownGrossCents: jobSummary.grossCents, incompleteExpected: true,
      summaryText: `Tag time needed for ${dates}. Overnight partial tags need full shift or day-specific timing to compare your paycheck.`,
      likelyCauses: [],
    };
  }
  if (jobSummary?.baseRateNeededShiftIds?.length) {
    const ids = new Set(jobSummary.baseRateNeededShiftIds);
    const dates = [...new Set(input.allShifts.filter(s => ids.has(s.id)).map(s => s.date))].join(', ');
    return {
      jobId: input.job.id, jobName: input.job.name, periodStart: input.periodStart, periodEnd: input.periodEnd,
      amountType: input.amountType, actualCents: input.actualCents, expectedCents: null, differenceCents: null,
      knownGrossCents: jobSummary.grossCents, incompleteExpected: true,
      summaryText: `Base rate needed for ${dates}. Add an effective base rate covering these shift dates in Jobs.`,
      likelyCauses: [],
    };
  }

  if (netNotEnabled) {
    return {
      jobId: input.job.id,
      jobName: input.job.name,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      amountType: 'net',
      expectedCents: null,
      actualCents: input.actualCents,
      differenceCents: null,
      incompleteExpected: true,
      summaryText:
        'Optional take-home estimation is currently turned off. Enable Estimated Take-Home in Profile to compare Net vs. Net, or switch to Gross vs. Gross.',
      likelyCauses: [
        {
          rank: 1,
          title: 'Take-home profile not enabled',
          detail:
            'Turn on Optional Take-Home Estimate in Profile (with your federal/state withholding and deductions) to generate an expected net figure.',
          estimatedImpactCents: null,
          confidence: 'check_next',
        },
      ],
    };
  }

  if (input.amountType === 'net' && jobSummary?.estimatedNetCents === null) {
    const tagList = jobSummary.missingRuleTags.join(', ');
    return {
      jobId: input.job.id,
      jobName: input.job.name,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      amountType: 'net',
      expectedCents: null,
      knownGrossCents: jobSummary.grossCents,
      actualCents: input.actualCents,
      differenceCents: null,
      incompleteExpected: true,
      summaryText: tagList
        ? `Set the missing ${tagList} rule to complete gross pay before comparing Net vs. Net.`
        : 'Complete unresolved shift inputs before comparing Net vs. Net.',
      likelyCauses: [],
    };
  }

  const expectedCents =
    input.amountType === 'net'
      ? (jobSummary?.estimatedNetCents ?? 0n)
      : (jobSummary?.grossCents ?? 0n);

  const differenceCents = input.actualCents - expectedCents;
  const absDiff = differenceCents < 0n ? -differenceCents : differenceCents;
  const incompleteExpected = jobSummary?.incomplete ?? false;

  const causes: DiscrepancyCause[] = [];

  if (differenceCents === 0n) {
    return {
      jobId: input.job.id,
      jobName: input.job.name,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      amountType: input.amountType,
      expectedCents,
      actualCents: input.actualCents,
      differenceCents: 0n,
      incompleteExpected,
      summaryText: incompleteExpected
        ? `Your paycheck matches the known subtotal. Set the missing ${jobSummary!.missingRuleTags.join(', ')} rule to finish this comparison.`
        : 'Your paycheck matches your expected estimate to the penny. Keep your pay stub for your records.',
      likelyCauses: [],
    };
  }

  const components = jobSummary?.components ?? [];
  const isGrossMode = input.amountType === 'gross';

  // 1. Exact single pay component match
  if (differenceCents < 0n) {
    for (const comp of components) {
      if (comp.status !== 'calculated' || comp.category === 'base') continue;
      if (comp.amountCents === absDiff) {
        causes.push({
          rank: 0,
          title: `${comp.label} (${formatCents(comp.amountCents)})`,
          detail: isGrossMode
            ? `Matches the ${formatCents(differenceCents)} difference exactly. Check whether ${comp.label} was coded on your timecard or paid on a separate line.`
            : `Your gross ${comp.label} line is ${formatCents(comp.amountCents)}, close to the net difference (tax withholding would also shift net slightly).`,
          estimatedImpactCents: -comp.amountCents,
          confidence: isGrossMode ? 'strong_match' : 'plausible',
        });
      }
    }

    // 2. Pair of components summing to absDiff
    if (causes.length === 0) {
      const nonBase = components.filter((c) => c.status === 'calculated' && c.category !== 'base');
      for (let i = 0; i < nonBase.length; i++) {
        for (let j = i + 1; j < nonBase.length; j++) {
          const a = nonBase[i]!;
          const b = nonBase[j]!;
          if (a.amountCents + b.amountCents === absDiff) {
            causes.push({
              rank: 0,
              title: `${a.label} + ${b.label} (${formatCents(absDiff)})`,
              detail: `Combined total of ${a.label} (${formatCents(a.amountCents)}) and ${b.label} (${formatCents(b.amountCents)}) equals ${formatCents(absDiff)}.`,
              estimatedImpactCents: -absDiff,
              confidence: isGrossMode ? 'strong_match' : 'plausible',
            });
          }
        }
      }
    }
  }

  // 3. Unset rule(s) when actual paycheck differs from incomplete estimate
  if (incompleteExpected && jobSummary) {
    const tagList = jobSummary.missingRuleTags.join(', ');
    causes.push({
      rank: 0,
      title: `Unset pay rule: ${tagList}`,
      detail:
        differenceCents > 0n
          ? `Your paycheck is ${formatCents(differenceCents, { showPlus: true })} higher than the incomplete estimate. Adding the ${tagList} rule on ${input.job.name} may explain this amount.`
          : `Your estimate is currently incomplete because ${tagList} has no rule set yet on ${input.job.name}.`,
      estimatedImpactCents: null,
      confidence: differenceCents > 0n ? 'strong_match' : 'plausible',
    });
  }

  // 4. Automatic 30-minute meal break deduction check (handles ALL base rates + 1.5x OT shifts! TKT-006)
  const workedCalcs = jobSummary?.shiftCalculations ?? [];
  if (isGrossMode && differenceCents < 0n && workedCalcs.length > 0) {
    const zeroBreakShifts = workedCalcs.filter((s) => s.unpaidBreakMinutes === 0n);
    if (zeroBreakShifts.length > 0) {
      const candidateUnits: Array<{ unitCents: bigint; label: string; rateNote: string }> = [];
      const seenRates = new Set<bigint>();
      for (const s of zeroBreakShifts) {
        if (!seenRates.has(s.baseRateCents)) {
          seenRates.add(s.baseRateCents);
          candidateUnits.push({
            unitCents: rateMinutesToCents(s.baseRateCents, 30n),
            label: `${formatCents(s.baseRateCents)}/hr base`,
            rateNote: `at ${formatCents(s.baseRateCents)}/hr`,
          });
        }
      }
      // If job accrued overtime, a 30m meal break cuts overtime hours (1.5x weighted regular rate)!
      if (jobSummary && jobSummary.overtimeMinutes > 0n && jobSummary.paidMinutes > 0n) {
        const straightGross = workedCalcs.reduce((acc, s) => acc + s.grossBeforeOtCents, 0n);
        const avgRegularRate = roundHalfUpDiv(straightGross * 60n, jobSummary.paidMinutes);
        const otMealUnit = roundHalfUpDiv(avgRegularRate * 3n, 4n); // 0.5h * 1.5x = 3/4 hr of weighted regular rate
        if (otMealUnit > 0n) {
          candidateUnits.push({
            unitCents: otMealUnit,
            label: `1.5× OT rate (~${formatCents(avgRegularRate)}/hr reg)`,
            rateNote: `at 1.5× overtime (~${formatCents(otMealUnit)} per 30m)`,
          });
        }
      }

      let bestMatch: {
        multiple: bigint;
        expectedDeduction: bigint;
        dist: bigint;
        rateNote: string;
      } | null = null;

      for (const cand of candidateUnits) {
        if (cand.unitCents <= 0n) continue;
        const nearestMultiple = roundHalfUpDiv(absDiff, cand.unitCents);
        if (nearestMultiple < 1n || nearestMultiple > BigInt(zeroBreakShifts.length)) continue;
        const expectedDeduction = nearestMultiple * cand.unitCents;
        const dist =
          absDiff >= expectedDeduction
            ? absDiff - expectedDeduction
            : expectedDeduction - absDiff;
        const tolerance = cand.label.includes('1.5×') ? 150n : 50n;
        if (dist <= tolerance && (!bestMatch || dist < bestMatch.dist)) {
          bestMatch = {
            multiple: nearestMultiple,
            expectedDeduction,
            dist,
            rateNote: cand.rateNote,
          };
        }
      }

      if (bestMatch) {
        causes.push({
          rank: 0,
          title: `Automatic 30-min meal deduction (${bestMatch.multiple} shift${bestMatch.multiple === 1n ? '' : 's'})`,
          detail: `${bestMatch.multiple} × 30 min ${bestMatch.rateNote} is ~${formatCents(bestMatch.expectedDeduction)}. Check whether your timeclock auto-deducted a meal break on a shift logged with 0m break.`,
          estimatedImpactCents: -bestMatch.expectedDeduction,
          confidence: bestMatch.dist <= 25n ? 'strong_match' : 'plausible',
        });
      }
    }
  }

  // 5. Overtime regular-rate differential exclusion check (uses weighted average base rate across all worked shifts!)
  const otLines = components.filter((c) => c.category === 'overtime');
  if (isGrossMode && differenceCents < 0n && otLines.length > 0 && workedCalcs.length > 0) {
    let totalBaseCents = 0n;
    let totalWorkedMins = 0n;
    for (const sc of workedCalcs) {
      totalWorkedMins += sc.paidMinutes;
      const b = sc.components.find((c) => c.category === 'base');
      if (b) totalBaseCents += b.amountCents;
    }
    if (totalWorkedMins > 0n) {
      const avgBaseRate = roundHalfUpDiv(totalBaseCents * 60n, totalWorkedMins);
      let totalWeightedOtCents = 0n;
      let totalBaseOnlyOtCents = 0n;
      for (const line of otLines) {
        totalWeightedOtCents += line.amountCents;
        const isDoubleTime = line.label.toLowerCase().includes('double');
        totalBaseOnlyOtCents += isDoubleTime
          ? rateMinutesToCents(avgBaseRate, line.minutes)
          : roundHalfUpDiv(avgBaseRate * line.minutes, 120n);
      }
      const diffBetweenWeightedAndBase = totalWeightedOtCents - totalBaseOnlyOtCents;
      if (diffBetweenWeightedAndBase > 0n) {
        const delta =
          absDiff > diffBetweenWeightedAndBase
            ? absDiff - diffBetweenWeightedAndBase
            : diffBetweenWeightedAndBase - absDiff;
        if (delta <= 100n) {
          causes.push({
            rank: 0,
            title: 'Overtime rate may have excluded differentials',
            detail: `Calculating overtime on base rate alone instead of the FLSA weighted regular rate reduces OT by ~${formatCents(diffBetweenWeightedAndBase)}. Check the OT rate line on your pay stub.`,
            estimatedImpactCents: -diffBetweenWeightedAndBase,
            confidence: 'plausible',
          });
        }
      }
    }
  }

  // 6. Net-to-Net specific withholding / deduction reminder
  if (input.amountType === 'net') {
    causes.push({
      rank: 0,
      title: 'Withholding or benefit deduction difference',
      detail:
        'Net take-home is an estimate. Check federal/state withholding percentages, health/dental premiums, 401(k)/403(b) contributions, or post-tax items on your itemized stub.',
      estimatedImpactCents: null,
      confidence: 'plausible',
    });
  }

  // 7. Period cutoff / rounding / unlogged hours fallback (neutral wording — never accuses employer!)
  causes.push({
    rank: 0,
    title: 'Pay-period cutoff, rounding, or unlogged premium',
    detail:
      differenceCents < 0n
        ? 'Check your timecard for shift clock-in/out rounding, a shift landing in the next pay period, or a differential rule whose hours differ from your stub.'
        : 'Check whether your paycheck includes a retro adjustment, bonus, PTO/callback hours, or a differential rate higher than what is saved in your job rules.',
    estimatedImpactCents: null,
    confidence: 'check_next',
  });

  const confOrder: Record<DiscrepancyCause['confidence'], number> = {
    strong_match: 0,
    plausible: 1,
    check_next: 2,
  };
  causes.sort((a, b) => confOrder[a.confidence] - confOrder[b.confidence]);
  const ranked = causes.slice(0, 5).map((c, idx) => ({ ...c, rank: idx + 1 }));

  const direction = differenceCents < 0n ? 'lower than' : 'higher than';
  const summaryText = `Your paycheck (${formatCents(input.actualCents)}) is ${formatCents(absDiff)} ${direction} your expected ${input.amountType} estimate (${formatCents(expectedCents)}). Review the items below against your itemized pay stub.`;

  return {
    jobId: input.job.id,
    jobName: input.job.name,
    periodStart: input.periodStart,
    periodEnd: input.periodEnd,
    amountType: input.amountType,
    expectedCents,
    actualCents: input.actualCents,
    differenceCents,
    incompleteExpected,
    summaryText,
    likelyCauses: ranked,
  };
}
