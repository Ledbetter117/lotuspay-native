import React, { useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Settings, X } from 'lucide-react';
import {
  formatCents,
  formatDateRange,
  formatDateShort,
  formatMinutesAsHours,
  type JobPeriodSummary,
} from '../engine';
import { useDialogFocusTrap } from './useDialogFocusTrap';

interface JobDetailModalProps {
  jobSummary: JobPeriodSummary;
  onClose: () => void;
  onEditJobRules: (jobId: string) => void;
}

export const JobDetailModal: React.FC<JobDetailModalProps> = ({
  jobSummary,
  onClose,
  onEditJobRules,
}) => {
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  useDialogFocusTrap(dialogRef, closeBtnRef, onClose);

  const toggle = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const hasBaseRateNeeded = (jobSummary.baseRateNeededShiftIds?.length ?? 0) > 0;
  const hasTagTimeNeeded = (jobSummary.tagTimeNeededShiftIds?.length ?? 0) > 0;
  const hasWorkedSubtotalBlocker =
    jobSummary.breakTimeNeededShiftIds.length > 0 ||
    hasTagTimeNeeded ||
    hasBaseRateNeeded ||
    Boolean(jobSummary.overtimePoolConflict && jobSummary.paidMinutes > 0n);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="job-detail-title"
      data-testid="job-detail-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="lotus-card max-h-[90dvh] w-full max-w-xl overflow-y-auto rounded-b-none p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:rounded-3xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span
              className="mt-1.5 h-4 w-4 shrink-0 rounded-full"
              style={{ backgroundColor: jobSummary.colorHex }}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <h2
                id="job-detail-title"
                className="font-display break-words [overflow-wrap:anywhere] text-xl font-bold"
              >
                {jobSummary.jobName}
                {jobSummary.archived ? ' (Archived)' : ''}
              </h2>
              <p
                className="break-words [overflow-wrap:anywhere] text-xs"
                style={{ color: 'var(--lotus-ink-muted)' }}
              >
                {jobSummary.employer} · {jobSummary.role}
              </p>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close pay breakdown"
            className="lotus-btn-secondary touch-target inline-flex shrink-0 items-center justify-center px-2.5"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Summary Strip */}
        <div className="lotus-card-muted mt-4 grid grid-cols-2 gap-3 p-4">
          <div>
            <p className="text-xs font-medium" style={{ color: 'var(--lotus-ink-muted)' }}>
              {hasWorkedSubtotalBlocker ? 'Known gross subtotal' : 'Gross pay (estimate)'}
            </p>
            <p
              className="font-display tabular-nums mt-0.5 text-2xl font-extrabold"
              data-testid="job-detail-gross"
            >
              {formatCents(jobSummary.grossCents)}
            </p>
            {jobSummary.scheduledForecastCents > 0n && (
              <p className="mt-1 text-xs font-semibold" style={{ color: 'var(--lotus-secondary)' }}>
                +{formatCents(jobSummary.scheduledForecastCents)} {jobSummary.forecastBreakTimeNeededShiftIds.length || jobSummary.overtimePoolConflict ? 'known scheduled subtotal' : 'scheduled forecast'}
              </p>
            )}
          </div>
          <div className="text-right">
            <p className="text-xs font-medium" style={{ color: 'var(--lotus-ink-muted)' }}>
              Paid hours
            </p>
            <p className="font-display tabular-nums mt-0.5 text-xl font-bold">
              {formatMinutesAsHours(jobSummary.paidMinutes)} hrs
            </p>
            {jobSummary.overtimeMinutes > 0n && (
              <p className="text-xs font-semibold" style={{ color: 'var(--lotus-primary)' }}>
                Includes {formatMinutesAsHours(jobSummary.overtimeMinutes)}h overtime
              </p>
            )}
          </div>
        </div>

        {jobSummary.payPeriodsIncluded.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {jobSummary.payPeriodsIncluded.map((p) => (
              <span
                key={`${p.startDate}-${p.paydayDate}`}
                className="rounded-full px-2.5 py-0.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--lotus-surface-muted)',
                  color: 'var(--lotus-ink-muted)',
                }}
              >
                Period {formatDateRange(p.startDate, p.endDate)} · Payday {formatDateShort(p.paydayDate)}
              </span>
            ))}
          </div>
        )}

        {/* Incomplete Rule Callout */}
        {jobSummary.overtimePoolConflict && (
          <div role="alert" className="lotus-card-muted mt-4 p-3 text-sm">
            <p>{jobSummary.overtimePoolConflict}</p>
            <button type="button" className="lotus-btn-secondary touch-target mt-2 px-3 text-xs"
              onClick={() => { onClose(); onEditJobRules(jobSummary.jobId); }}>Edit overtime settings</button>
          </div>
        )}
        {(jobSummary.breakTimeNeededShiftIds.length > 0 || jobSummary.forecastBreakTimeNeededShiftIds.length > 0) && (
          <p role="alert" className="lotus-card-muted mt-4 p-3 text-sm">
            Break time needed. Open the flagged shift in Overview and add its unpaid break time.
          </p>
        )}
        {hasBaseRateNeeded && (
          <div role="alert" className="lotus-card-muted mt-4 p-3 text-sm" data-testid="job-detail-base-rate-alert">
            <p className="font-bold">Base rate needed</p>
            <p className="mt-0.5 text-xs">
              One or more shifts occurred before this job&apos;s earliest effective base rate. Add an effective base rate covering those dates in Jobs &amp; Rules to complete this total.
            </p>
            <button
              type="button"
              className="lotus-btn-secondary touch-target mt-2 px-3 text-xs"
              onClick={() => {
                onClose();
                onEditJobRules(jobSummary.jobId);
              }}
            >
              Add base rate
            </button>
          </div>
        )}
        {hasTagTimeNeeded && (
          <div role="alert" className="lotus-card-muted mt-4 p-3 text-sm" data-testid="job-detail-tag-time-alert">
            <p className="font-bold">Tag time needed</p>
            <p className="mt-0.5 text-xs">
              One or more overnight shifts carry partial tag hours whose timing across midnight affects pay. Open the flagged shift in Overview to review full-shift or day-specific tag timing.
            </p>
          </div>
        )}
        {jobSummary.missingRuleTags.length > 0 && (
          <div
            role="alert"
            className="mt-4 flex items-start justify-between gap-3 rounded-2xl border p-3.5"
            style={{
              backgroundColor: 'var(--lotus-warning-bg)',
              borderColor: 'var(--lotus-warning-border)',
              color: 'var(--lotus-warning-ink)',
            }}
          >
            <div className="flex items-start gap-2.5 text-xs">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-bold">Incomplete total: rule not set, not included</p>
                <p className="mt-0.5">
                  Missing rule for: <strong>{jobSummary.missingRuleTags.join(', ')}</strong>.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onEditJobRules(jobSummary.jobId);
              }}
              className="lotus-btn-primary shrink-0 px-3 py-2 text-xs"
            >
              Set rule
            </button>
          </div>
        )}

        {/* Layer 2 -> Layer 3 Progressive Pay Components */}
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="font-display text-sm font-bold">Pay parts that applied</h3>
            <span className="text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
              Tap any line to see why
            </span>
          </div>

          {jobSummary.components.length === 0 ? (
            <p
              className="rounded-xl p-4 text-center text-sm"
              style={{
                backgroundColor: 'var(--lotus-surface-muted)',
                color: 'var(--lotus-ink-muted)',
              }}
            >
              No worked shifts for this job in this period.
            </p>
          ) : (
            <div className="space-y-2">
              {jobSummary.components.map((comp) => {
                const isOpen = expandedIds.has(comp.id);
                const isUnset = comp.status === 'rule_not_set';
                const isFlat = !isUnset && comp.minutes === 0n;
                return (
                  <div
                    key={comp.id}
                    className="overflow-hidden rounded-2xl border"
                    style={{
                      borderColor: isUnset ? 'var(--lotus-warning-border)' : 'var(--lotus-border)',
                      backgroundColor: isUnset ? 'var(--lotus-warning-bg)' : 'var(--lotus-surface)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => toggle(comp.id)}
                      aria-expanded={isOpen}
                      className="touch-target flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                    >
                      <div className="min-w-0">
                        <p
                          className="text-sm font-semibold"
                          style={{ color: isUnset ? 'var(--lotus-warning-ink)' : 'var(--lotus-ink)' }}
                        >
                          {comp.label}
                        </p>
                        {!isUnset && (
                          <p className="mt-0.5 text-xs tabular-nums" style={{ color: 'var(--lotus-ink-muted)' }}>
                            {isFlat
                              ? `${comp.shiftIds.length} shift${comp.shiftIds.length === 1 ? '' : 's'} · flat bonus`
                              : `${formatMinutesAsHours(comp.minutes)} hrs${
                                  comp.rateCentsPerHour !== null
                                    ? ` × ${comp.category === 'base' ? '' : '+'}${formatCents(comp.rateCentsPerHour)}/hr`
                                    : ''
                                }`}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className="font-display tabular-nums text-sm font-bold"
                          style={{ color: isUnset ? 'var(--lotus-warning-ink)' : 'var(--lotus-ink)' }}
                        >
                          {isUnset ? 'Not included' : formatCents(comp.amountCents)}
                        </span>
                        {isOpen ? (
                          <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
                        )}
                      </div>
                    </button>

                    {isOpen && (
                      <div
                        className="border-t px-4 py-3 text-xs leading-relaxed"
                        style={{
                          borderColor: isUnset ? 'var(--lotus-warning-border)' : 'var(--lotus-border)',
                          backgroundColor: isUnset
                            ? 'var(--lotus-warning-bg)'
                            : 'var(--lotus-surface-muted)',
                          color: isUnset ? 'var(--lotus-warning-ink)' : 'var(--lotus-ink)',
                        }}
                      >
                        <p>{comp.explanation}</p>
                        {comp.sourceNote && (
                          <p className="mt-1.5 font-medium" style={{ color: 'var(--lotus-ink-muted)' }}>
                            Rule note: {comp.sourceNote}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Optional Net Breakdown when enabled */}
        {jobSummary.netBreakdown && (
          <div className="lotus-card-muted mt-5 p-4 text-xs">
            <h3 className="font-display text-sm font-bold">Estimated take-home breakdown</h3>
            <p className="mt-0.5" style={{ color: 'var(--lotus-ink-muted)' }}>
              Optional estimate based on your Profile settings (fixed deductions prorated to this
              window) — not tax advice.
            </p>
            <dl className="mt-3 space-y-1.5 tabular-nums">
              <div className="flex justify-between">
                <dt>Gross pay (estimate)</dt>
                <dd className="font-semibold">{formatCents(jobSummary.netBreakdown.grossCents)}</dd>
              </div>
              {jobSummary.netBreakdown.preTaxDeductionsCents > 0n && (
                <div className="flex justify-between">
                  <dt>Pre-tax deductions</dt>
                  <dd>−{formatCents(jobSummary.netBreakdown.preTaxDeductionsCents)}</dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt>Federal withholding</dt>
                <dd>−{formatCents(jobSummary.netBreakdown.federalWithholdingCents)}</dd>
              </div>
              <div className="flex justify-between">
                <dt>State withholding</dt>
                <dd>−{formatCents(jobSummary.netBreakdown.stateWithholdingCents)}</dd>
              </div>
              {jobSummary.netBreakdown.ficaCents > 0n && (
                <div className="flex justify-between">
                  <dt>FICA (Social Security &amp; Medicare)</dt>
                  <dd>−{formatCents(jobSummary.netBreakdown.ficaCents)}</dd>
                </div>
              )}
              {jobSummary.netBreakdown.postTaxDeductionsCents > 0n && (
                <div className="flex justify-between">
                  <dt>Post-tax deductions</dt>
                  <dd>−{formatCents(jobSummary.netBreakdown.postTaxDeductionsCents)}</dd>
                </div>
              )}
              <div
                className="flex justify-between border-t pt-2 text-sm font-bold"
                style={{ borderColor: 'var(--lotus-border)' }}
              >
                <dt>Estimated take-home</dt>
                <dd>{formatCents(jobSummary.netBreakdown.estimatedNetCents)}</dd>
              </div>
            </dl>
          </div>
        )}

        <div className="mt-5 flex flex-wrap justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              onEditJobRules(jobSummary.jobId);
            }}
            className="lotus-btn-secondary inline-flex max-w-full items-center gap-2 break-words [overflow-wrap:anywhere] px-4 py-2.5 text-left text-xs"
          >
            <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              Edit {jobSummary.jobName} rules
            </span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="lotus-btn-primary px-5 py-2.5 text-sm"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
