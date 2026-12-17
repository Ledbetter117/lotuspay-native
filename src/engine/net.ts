import { applyBpsToCents, roundHalfUpDiv } from './money';
import type { NetEstimateBreakdown, NetProfile } from './types';

const FICA_BPS = 765; // 6.2% Social Security (up to annual OASDI cap) + 1.45% Medicare

/**
 * Optional net take-home estimator.
 * Strictly opt-in: never runs unless netProfile.enabled is true.
 * Accepts exact rational period scaling via periodScaleNum / periodScaleDen (default 1/1)
 * so partial-month or multi-week views prorate fixed per-paycheck deductions accurately.
 */
export function estimateJobNetPay(
  grossCents: bigint,
  jobId: string,
  netProfile: NetProfile,
  periodScaleNum: bigint | number = 1n,
  periodScaleDen: bigint | number = 1n
): NetEstimateBreakdown | null {
  if (!netProfile.enabled) {
    return null;
  }

  const missingInputs: string[] = [];
  if (netProfile.federalWithholdingBps < 0) {
    missingInputs.push('Federal withholding %');
  }
  if (netProfile.stateWithholdingBps < 0) {
    missingInputs.push('State withholding %');
  }

  // Zero-gross periods have zero withholding & zero paycheck deductions (never show phantom negative deductions!)
  if (grossCents <= 0n) {
    return {
      grossCents: 0n,
      preTaxDeductionsCents: 0n,
      taxableCents: 0n,
      federalWithholdingCents: 0n,
      stateWithholdingCents: 0n,
      ficaCents: 0n,
      postTaxDeductionsCents: 0n,
      estimatedNetCents: 0n,
      missingInputs,
    };
  }

  const hasOwnDed = Object.prototype.hasOwnProperty.call(netProfile.perJobDeductions, jobId);
  const jobDed = hasOwnDed ? netProfile.perJobDeductions[jobId] : undefined;

  const num =
    typeof periodScaleNum === 'bigint'
      ? periodScaleNum
      : Number.isFinite(periodScaleNum)
        ? BigInt(Math.max(0, Math.round(periodScaleNum)))
        : 0n;
  const den =
    typeof periodScaleDen === 'bigint'
      ? periodScaleDen
      : Number.isFinite(periodScaleDen)
        ? BigInt(Math.max(1, Math.round(periodScaleDen)))
        : 1n;

  const scaleFixed = (perPeriodCents: bigint): bigint =>
    perPeriodCents > 0n && num > 0n && den > 0n ? roundHalfUpDiv(perPeriodCents * num, den) : 0n;

  const preTaxRetirementCents = jobDed
    ? applyBpsToCents(grossCents, jobDed.preTaxRetirementBps)
    : 0n;
  const preTaxFixedCents = jobDed ? scaleFixed(jobDed.preTaxFixedPerPeriodCents) : 0n;
  const rawPreTax = preTaxRetirementCents + preTaxFixedCents;
  const preTaxDeductionsCents = rawPreTax > grossCents ? grossCents : rawPreTax;

  const taxableCents = grossCents > preTaxDeductionsCents ? grossCents - preTaxDeductionsCents : 0n;
  const federalWithholdingCents = applyBpsToCents(taxableCents, netProfile.federalWithholdingBps);
  const stateWithholdingCents = applyBpsToCents(taxableCents, netProfile.stateWithholdingBps);
  // Section 125 fixed pre-tax benefits (health/dental/HSA) are typically FICA-exempt; 401k/403b remain FICA-taxable.
  const ficaBaseCents = grossCents > preTaxFixedCents ? grossCents - preTaxFixedCents : 0n;
  const ficaCents = netProfile.includeFica ? applyBpsToCents(ficaBaseCents, FICA_BPS) : 0n;

  const rawPostTax = jobDed ? scaleFixed(jobDed.postTaxFixedPerPeriodCents) : 0n;
  const subtotalBeforePost =
    preTaxDeductionsCents + federalWithholdingCents + stateWithholdingCents + ficaCents;
  const remainingAfterTaxes = grossCents > subtotalBeforePost ? grossCents - subtotalBeforePost : 0n;
  const postTaxDeductionsCents =
    rawPostTax > remainingAfterTaxes ? remainingAfterTaxes : rawPostTax;

  const estimatedNetCents = remainingAfterTaxes - postTaxDeductionsCents;

  return {
    grossCents,
    preTaxDeductionsCents,
    taxableCents,
    federalWithholdingCents,
    stateWithholdingCents,
    ficaCents,
    postTaxDeductionsCents,
    estimatedNetCents,
    missingInputs,
  };
}
