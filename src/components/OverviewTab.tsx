import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Edit3,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  formatCents,
  formatClock12h,
  formatDateRange,
  formatDateShort,
  formatMinutesAsHours,
  type Job,
  type JobPeriodSummary,
  type PeriodSummary,
  type Shift,
  type ViewBasis,
} from '../engine';
import { LotusEmptyIllustration, LotusHeroWatermark } from './LotusArt';

interface OverviewTabProps {
  jobs: Job[];
  shifts: Shift[];
  summary: PeriodSummary;
  basis: ViewBasis;
  periodStepDays: 7 | 14;
  onPeriodStepDaysChange: (days: 7 | 14) => void;
  onBasisChange: (b: ViewBasis) => void;
  onStepPeriod: (delta: -1 | 1) => void;
  onJumpToLatestShift: () => void;
  onAddShift: () => void;
  onEditShift: (shift: Shift) => void;
  onDuplicateShift: (shift: Shift) => void;
  onDeleteShift: (shiftId: string) => void;
  onSelectJobDetail: (jobSummary: JobPeriodSummary) => void;
  onAddFirstJob: () => void;
  onLoadDemo: () => void;
  onStartFresh: () => void;
  isDemoData: boolean;
  readOnlyRecovery?: boolean;
}

const BASIS_TABS: readonly { id: ViewBasis; label: string }[] = [
  { id: 'pay_period', label: 'Pay Period' },
  { id: 'earned_month', label: 'Earned / Mo' },
  { id: 'paid_month', label: 'Paid / Mo' },
];

function shiftOtFootnote(policy: Job['overtimePolicy']): string {
  if (policy === 'none') return 'shift estimate';
  if (policy === 'healthcare_8_80') return 'before 8-and-80 OT';
  if (policy === 'california_daily') return 'before CA OT';
  return 'before weekly OT';
}

export const OverviewTab: React.FC<OverviewTabProps> = React.memo(
  ({
    jobs,
    shifts,
    summary,
    basis,
    periodStepDays,
    onPeriodStepDaysChange,
    onBasisChange,
    onStepPeriod,
    onJumpToLatestShift,
    onAddShift,
    onEditShift,
    onDuplicateShift,
    onDeleteShift,
    onSelectJobDetail,
    onAddFirstJob,
    onLoadDemo,
    onStartFresh,
    isDemoData,
    readOnlyRecovery = false,
  }) => {
    const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const [jobFilterId, setJobFilterId] = useState<string>('all');
    const [showCancelled, setShowCancelled] = useState<boolean>(false);

    const jobsById = useMemo(() => {
      const m = new Map<string, Job>();
      for (const j of jobs) m.set(j.id, j);
      return m;
    }, [jobs]);

    const activeJobs = useMemo(() => jobs.filter((j) => !j.archived), [jobs]);
    const breakIds = new Set(summary.jobs.flatMap(j => [...j.breakTimeNeededShiftIds, ...j.forecastBreakTimeNeededShiftIds]));
    const tagTimeIds = new Set([
      ...summary.jobs.flatMap(j => j.tagTimeNeededShiftIds ?? []),
      ...shifts.filter(s => s.status !== 'cancelled' && summary.shiftCalcById[s.id]?.tagTimeNeeded).map(s => s.id),
    ]);
    const baseRateIds = new Set([
      ...summary.jobs.flatMap(j => j.baseRateNeededShiftIds ?? []),
      ...shifts.filter(s => s.status !== 'cancelled' && summary.shiftCalcById[s.id]?.baseRateNeeded).map(s => s.id),
    ]);
    const needsWorkedBreak = summary.jobs.some(j => j.breakTimeNeededShiftIds.length > 0);
    const needsWorkedTagTime = summary.jobs.some(j => (j.tagTimeNeededShiftIds?.length ?? 0) > 0);
    const needsWorkedBaseRate = summary.jobs.some(j => (j.baseRateNeededShiftIds?.length ?? 0) > 0);
    const needsWorkedPool = summary.jobs.some(j => Boolean(j.overtimePoolConflict && j.paidMinutes > 0n));
    const needsKnownSubtotal = needsWorkedBreak || needsWorkedTagTime || needsWorkedBaseRate || needsWorkedPool;
    const poolIssues = [...new Set(summary.jobs.flatMap(j => j.overtimePoolConflict ? [j.overtimePoolConflict] : []))];
    const incompleteForecast =
      summary.jobs.some(j => j.forecastBreakTimeNeededShiftIds.length > 0 || Boolean(j.overtimePoolConflict && j.scheduledMinutes > 0n)) ||
      shifts.some(s => s.status === 'scheduled' && Boolean(summary.shiftCalcById[s.id]?.tagTimeNeeded || summary.shiftCalcById[s.id]?.baseRateNeeded));

    // Auto-clear stale jobFilterId if an archived job drops out of summary.jobs (P2-1)
    const activeFilterId =
      jobFilterId === 'all' || summary.jobs.some((j) => j.jobId === jobFilterId)
        ? jobFilterId
        : 'all';

    // Classify shifts in current view window into worked, scheduled, and cancelled (TKT-005 & S3-W8)
    const { workedShifts, scheduledShifts, cancelledShifts } = useMemo(() => {
      const allowedJobWindows = new Map<string, Array<{ startDate: string; endDate: string }>>();
      for (const js of summary.jobs) {
        allowedJobWindows.set(js.jobId, js.payPeriodsIncluded);
      }
      const inWindow = shifts
        .filter((s) => {
          if (s.status !== 'cancelled') return !!summary.shiftCalcById[s.id];
          const wins = allowedJobWindows.get(s.jobId);
          if (!wins || wins.length === 0) return false;
          return wins.some((w) => s.date >= w.startDate && s.date <= w.endDate);
        })
        .sort((a, b) => {
          const d = a.date.localeCompare(b.date);
          return d !== 0 ? d : a.startTime.localeCompare(b.startTime);
        });

      const matchesFilter = (s: Shift) => activeFilterId === 'all' || s.jobId === activeFilterId;
      return {
        workedShifts: inWindow.filter((s) => s.status === 'worked' && matchesFilter(s)),
        scheduledShifts: inWindow.filter((s) => s.status === 'scheduled' && matchesFilter(s)),
        cancelledShifts: inWindow.filter((s) => s.status === 'cancelled' && matchesFilter(s)),
      };
    }, [shifts, summary.jobs, summary.shiftCalcById, activeFilterId]);

    const hasAnyShiftsAnywhere = shifts.some((s) => s.status !== 'cancelled');
    const totalVisibleCount = workedShifts.length + scheduledShifts.length;

    // Scale proportion bars truthfully to sharePct (S3-Y7: 43% fills 43%, not 100%!)
    const shareBars = useMemo(() => {
      const earned = summary.jobs.filter((j) => j.grossCents > 0n);
      const total = summary.combinedGrossCents > 0n ? summary.combinedGrossCents : 1n;
      return earned.map((j) => {
        const sharePct = Number((j.grossCents * 100n + total / 2n) / total);
        return {
          jobId: j.jobId,
          name: j.jobName,
          color: j.colorHex,
          formatted: formatCents(j.grossCents),
          sharePct,
          barPct: Math.max(4, Math.min(100, sharePct)),
        };
      });
    }, [summary.jobs, summary.combinedGrossCents]);

    const basisExplainer =
      basis === 'earned_month'
        ? 'By shift work dates in this month. Full workweek overtime context is preserved.'
        : basis === 'paid_month'
          ? "By each job's payday falling in this month. Jobs on different schedules show only checks paid this month."
          : 'All worked shifts in this pay period window across your employers.';

    const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const next = (idx + 1) % BASIS_TABS.length;
        onBasisChange(BASIS_TABS[next]!.id);
        tabRefs.current[next]?.focus();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = (idx - 1 + BASIS_TABS.length) % BASIS_TABS.length;
        onBasisChange(BASIS_TABS[prev]!.id);
        tabRefs.current[prev]?.focus();
      }
    };

    if (jobs.length === 0 && shifts.length === 0) {
      return (
        <section className="lotus-card mx-auto max-w-xl p-8 text-center" aria-label="Welcome empty state">
          <LotusEmptyIllustration />
          <h2 className="font-display mt-4 text-2xl font-bold">Welcome to LotusPay</h2>
          <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
            Track every hospital, clinic, or agency job in one calm place. See your expected gross
            pay (and optional take-home) with every night, weekend, charge, flip, and overtime line
            explained in plain English.
          </p>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:justify-center">
            <button
              type="button"
              onClick={onAddFirstJob}
              data-testid="welcome-add-first-job-btn"
              className="lotus-btn-primary inline-flex items-center justify-center gap-2 px-5 py-3 text-sm"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add your first job
            </button>
            <button
              type="button"
              onClick={onLoadDemo}
              className="lotus-btn-secondary inline-flex items-center justify-center gap-2 px-5 py-3 text-sm"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Load example week ($1,494.75)
            </button>
            {readOnlyRecovery && (
              <button
                type="button"
                onClick={onStartFresh}
                data-testid="welcome-start-fresh-btn"
                className="lotus-btn-secondary inline-flex items-center justify-center gap-2 px-5 py-3 text-sm"
              >
                Start fresh
              </button>
            )}
          </div>
        </section>
      );
    }

    const renderShiftCard = (shift: Shift) => {
      const job = jobsById.get(shift.jobId);
      if (!job) return null;
      const calc = summary.shiftCalcById[shift.id];
      const isCancelled = shift.status === 'cancelled';
      const isScheduled = shift.status === 'scheduled';
      const uniqueActionLabel = `${job.name} on ${shift.date} at ${formatClock12h(shift.startTime)}`;

      return (
        <article
          key={shift.id}
          data-testid={`shift-row-${shift.id}`}
          className={`flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center ${
            isCancelled ? 'lotus-card-muted border border-dashed' : isScheduled ? 'lotus-card border-dashed' : 'lotus-card'
          }`}
        >
          <div className="flex min-w-0 items-start gap-3">
            <span
              className="mt-1.5 h-3.5 w-3.5 shrink-0 rounded-full"
              style={{ backgroundColor: job.colorHex }}
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-display text-sm font-bold">{formatDateShort(shift.date)}</span>
                <span
                  className="min-w-0 break-words [overflow-wrap:anywhere] text-xs font-semibold"
                  style={{ color: 'var(--lotus-ink-muted)' }}
                >
                  {job.name}
                </span>
                {isScheduled && (
                  <span
                    className="rounded-full px-2 py-0.5 text-xs font-semibold"
                    style={{
                      backgroundColor: 'var(--lotus-surface-muted)',
                      color: 'var(--lotus-secondary)',
                    }}
                  >
                    Scheduled (forecast)
                  </span>
                )}
                {isCancelled && (
                  <span
                    className="rounded-full px-2 py-0.5 text-xs font-semibold"
                    style={{
                      backgroundColor: 'var(--lotus-surface-muted)',
                      color: 'var(--lotus-ink-muted)',
                    }}
                  >
                    Cancelled (excluded)
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
                {formatClock12h(shift.startTime)}–{formatClock12h(shift.endTime)}
                {calc && ` · ${formatMinutesAsHours(calc.paidMinutes)} paid hrs`}
                {shift.unpaidBreakMinutes > 0 && ` (${shift.unpaidBreakMinutes}m break)`}
              </p>
              {shift.notes && (
                <p className="mt-0.5 truncate text-xs italic" style={{ color: 'var(--lotus-ink-muted)' }}>
                  {shift.notes}
                </p>
              )}
              {(shift.tags.length > 0 || calc?.incomplete) && (
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {shift.tags.map((t, idx) => {
                    const isMissing = calc?.missingRuleTags.some(
                      (m) => m.toLowerCase() === (t.label || t.tagKey).toLowerCase()
                    );
                    return (
                      <span
                        key={`${t.tagKey}-${idx}`}
                        className="rounded-full px-2.5 py-0.5 text-xs font-medium"
                        style={{
                          backgroundColor: isMissing
                            ? 'var(--lotus-warning-bg)'
                            : 'var(--lotus-surface-muted)',
                          color: isMissing ? 'var(--lotus-warning-ink)' : 'var(--lotus-ink)',
                        }}
                      >
                        {t.label}
                        {t.minutes !== undefined &&
                          ` (${formatMinutesAsHours(BigInt(t.minutes))}h)`}
                        {isMissing && ' — rule not set, not included'}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 sm:justify-end">
            <div className="text-left sm:text-right">
              <p className="font-display tabular-nums text-base font-bold">
                {isCancelled ? '$0.00' : formatCents(calc?.grossBeforeOtCents ?? 0n)}
              </p>
              <p className="text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
                {isCancelled
                  ? 'excluded'
                  : calc?.baseRateNeeded
                    ? 'Known subtotal · base rate needed'
                    : calc?.breakTimeNeeded
                      ? 'Known subtotal · break time needed'
                      : calc?.tagTimeNeeded
                        ? 'Known subtotal · tag time needed'
                        : shiftOtFootnote(job.overtimePolicy)}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onEditShift(shift)}
                aria-label={`Edit shift for ${uniqueActionLabel}`}
                className="lotus-btn-secondary touch-target inline-flex items-center justify-center px-2.5"
              >
                <Edit3 className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onDuplicateShift(shift)}
                aria-label={`Duplicate shift for ${uniqueActionLabel}`}
                className="lotus-btn-secondary touch-target inline-flex items-center justify-center px-2.5"
              >
                <Copy className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => onDeleteShift(shift.id)}
                aria-label={`Delete shift for ${uniqueActionLabel}`}
                className="lotus-btn-secondary touch-target ml-1 inline-flex items-center justify-center px-2.5"
                style={{ color: 'var(--lotus-danger)' }}
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </article>
      );
    };

    return (
      <div className="space-y-5">
        {isDemoData && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-2.5 text-xs"
            style={{
              backgroundColor: 'var(--lotus-surface-muted)',
              borderColor: 'var(--lotus-border)',
              color: 'var(--lotus-ink-muted)',
            }}
          >
            <span>
              <strong style={{ color: 'var(--lotus-ink)' }}>Example nurse week loaded</strong> — tap
              any job to explore, or clear demo data to enter your own shifts.
            </span>
            <button
              type="button"
              onClick={onStartFresh}
              className="touch-target rounded-xl px-3 py-1.5 text-xs font-bold underline"
              style={{ color: 'var(--lotus-primary)' }}
            >
              Start fresh
            </button>
          </div>
        )}

        {/* Period Basis Switcher + Navigation */}
        <section className="lotus-card p-4" aria-label="Pay period and month switcher">
          <div
            role="tablist"
            aria-label="Pay summary basis"
            className="grid grid-cols-3 gap-1.5 rounded-2xl p-1"
            style={{ backgroundColor: 'var(--lotus-surface-muted)' }}
          >
            {BASIS_TABS.map((item, idx) => {
              const active = basis === item.id;
              return (
                <button
                  key={item.id}
                  ref={(el) => {
                    tabRefs.current[idx] = el;
                  }}
                  id={`basis-tab-${item.id}`}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-controls="period-summary-panel"
                  tabIndex={active ? 0 : -1}
                  onKeyDown={(e) => handleTabKeyDown(e, idx)}
                  onClick={() => onBasisChange(item.id)}
                  className="touch-target rounded-xl px-2 py-2 text-xs font-semibold transition sm:text-sm"
                  style={{
                    backgroundColor: active ? 'var(--lotus-tab-active-bg)' : 'transparent',
                    color: active ? 'var(--lotus-primary)' : 'var(--lotus-ink-muted)',
                    boxShadow: active ? 'var(--lotus-shadow)' : 'none',
                  }}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onStepPeriod(-1)}
              aria-label="Previous period"
              className="lotus-btn-secondary touch-target inline-flex items-center justify-center px-3"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="min-w-0 px-1 text-center" aria-live="polite">
              <p className="font-display text-base font-bold" data-testid="period-basis-label">
                {summary.basisLabel}
              </p>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
                {basisExplainer}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onStepPeriod(1)}
              aria-label="Next period"
              className="lotus-btn-secondary touch-target inline-flex items-center justify-center px-3"
            >
              <ChevronRight className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          {basis === 'pay_period' && (
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2 border-t pt-2.5" style={{ borderColor: 'var(--lotus-border)' }}>
              <span className="text-xs font-medium" style={{ color: 'var(--lotus-ink-muted)' }}>
                Window length:
              </span>
              {([7, 14] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  aria-pressed={periodStepDays === days}
                  onClick={() => onPeriodStepDaysChange(days)}
                  className="touch-target rounded-full border px-3 py-1 text-xs font-semibold"
                  style={{
                    borderColor:
                      periodStepDays === days ? 'var(--lotus-primary)' : 'var(--lotus-control-border)',
                    backgroundColor:
                      periodStepDays === days ? 'var(--lotus-primary)' : 'var(--lotus-surface)',
                    color:
                      periodStepDays === days ? 'var(--lotus-on-primary)' : 'var(--lotus-ink)',
                  }}
                >
                  {days === 7 ? '1 week' : '2 weeks'}
                </button>
              ))}
              {hasAnyShiftsAnywhere && totalVisibleCount === 0 && (
                <button
                  type="button"
                  onClick={onJumpToLatestShift}
                  data-testid="jump-latest-shift-btn"
                  className="touch-target rounded-full border px-3 py-1 text-xs font-semibold"
                  style={{
                    borderColor: 'var(--lotus-secondary)',
                    color: 'var(--lotus-secondary)',
                  }}
                >
                  Jump to latest shift
                </button>
              )}
            </div>
          )}
        </section>

        <div
          id="period-summary-panel"
          role="tabpanel"
          aria-labelledby={`basis-tab-${basis}`}
          className="space-y-5"
        >
          {/* Hero Gross Pay Card — dark scrim pills guarantee >7.5:1 WCAG AAA contrast across all 4 themes! */}
          <section className="lotus-hero relative overflow-hidden p-6" aria-label="Pay summary hero">
            <LotusHeroWatermark />
            <div className="relative z-10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="lotus-hero-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold">
                  <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                  {needsKnownSubtotal ? 'Known gross subtotal' : 'Gross pay (estimate)'}
                </span>
                <span className="lotus-hero-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium">
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                  {formatMinutesAsHours(summary.combinedPaidMinutes)} worked hrs
                </span>
              </div>

              <div className="mt-4 flex flex-wrap items-baseline justify-between gap-4">
                <div>
                  <p
                    className="font-display tabular-nums text-4xl font-extrabold tracking-tight sm:text-5xl"
                    data-testid="combined-gross-total"
                  >
                    {formatCents(summary.combinedGrossCents)}
                  </p>
                  <p className="mt-1 text-xs sm:text-sm" style={{ color: 'var(--lotus-hero-sub)' }}>
                    {needsWorkedPool
                      ? 'Resolve the pooled employer’s overtime settings in Jobs to complete the estimate.'
                      : needsWorkedBaseRate
                        ? 'Add an effective base rate covering the flagged shift dates in Jobs to complete this estimate.'
                        : needsWorkedBreak
                          ? 'Add the flagged break time to complete this estimate.'
                          : needsWorkedTagTime
                            ? 'Review the flagged overnight partial tag timing to complete this estimate.'
                            : summary.missingRuleCount > 0
                              ? 'Incomplete estimate — one or more shift tags have no rule set yet.'
                              : summary.incomplete
                                ? 'Known subtotal — resolve the flagged item below to complete this estimate.'
                                : 'All active pay rules applied. Tap any job below to see every line.'}
                  </p>
                </div>

                {activeJobs.length > 0 && (
                  <button
                    type="button"
                    onClick={onAddShift}
                    data-testid="add-shift-hero-btn"
                    className="touch-target inline-flex items-center gap-2 rounded-2xl bg-white px-5 py-3 text-sm font-bold shadow-md transition hover:opacity-95"
                    style={{ color: 'var(--lotus-hero-cta-ink)' }}
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Add Shift
                  </button>
                )}
              </div>

              {(summary.combinedEstimatedNetCents !== null ||
                summary.combinedScheduledForecastCents > 0n) && (
                <div className="mt-5 flex flex-wrap gap-2.5 border-t border-white/25 pt-4">
                  {summary.combinedEstimatedNetCents !== null && (
                    <div
                      className="lotus-hero-pill rounded-xl px-3.5 py-2 text-xs"
                      data-testid="combined-net-estimate"
                    >
                      <span>Estimated take-home (opt-in): </span>
                      <strong className="tabular-nums text-sm">
                        {formatCents(summary.combinedEstimatedNetCents)}
                      </strong>
                    </div>
                  )}
                  {summary.combinedScheduledForecastCents > 0n && (
                    <div
                      className="lotus-hero-pill rounded-xl px-3.5 py-2 text-xs"
                      data-testid="scheduled-forecast-pill"
                    >
                      <span>{incompleteForecast ? 'Known scheduled subtotal: ' : 'Scheduled forecast (separate): '}</span>
                      <strong className="tabular-nums text-sm">
                        +{formatCents(summary.combinedScheduledForecastCents)}
                      </strong>
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* Incomplete / Missing Rule Warning Banner */}
          {poolIssues.length > 0 && (
            <div role="alert" className="lotus-card p-4" data-testid="overtime-pool-banner">
              <p className="font-bold">Overtime settings needed</p>
              {poolIssues.map(message => <p key={message} className="mt-1 text-sm">{message}</p>)}
            </div>
          )}
          {breakIds.size > 0 && (
            <div role="alert" className="lotus-card p-4" data-testid="break-time-banner">
              <p className="font-bold">Break time needed</p>
              <p className="mt-1 text-sm">Edit the shift and add the time of each unpaid break.</p>
              {shifts.filter(s => breakIds.has(s.id)).map(s => (
                <button type="button" key={s.id} onClick={() => onEditShift(s)}
                  className="lotus-btn-secondary touch-target mt-2 mr-2 max-w-full break-words [overflow-wrap:anywhere] px-3 text-left text-sm">
                  {jobsById.get(s.jobId)?.name} · {formatDateShort(s.date)} · {formatClock12h(s.startTime)}
                </button>
              ))}
            </div>
          )}
          {baseRateIds.size > 0 && (
            <div role="alert" className="lotus-card p-4" data-testid="base-rate-banner">
              <p className="font-bold">Base rate needed</p>
              <p className="mt-1 text-sm">
                One or more shifts occurred before the job&apos;s earliest effective base rate. Open the flagged job to add an effective base rate covering these dates.
              </p>
              {summary.jobs
                .filter(j => (j.baseRateNeededShiftIds?.length ?? 0) > 0 || shifts.some(s => s.jobId === j.jobId && baseRateIds.has(s.id)))
                .map(j => (
                  <button
                    type="button"
                    key={j.jobId}
                    onClick={() => onSelectJobDetail(j)}
                    className="lotus-btn-secondary touch-target mt-2 mr-2 max-w-full break-words [overflow-wrap:anywhere] px-3 text-left text-sm"
                  >
                    {j.jobName}
                  </button>
                ))}
            </div>
          )}
          {tagTimeIds.size > 0 && (
            <div role="alert" className="lotus-card p-4" data-testid="tag-time-banner">
              <p className="font-bold">Tag time needed</p>
              <p className="mt-1 text-sm">
                Overnight partial tags need full-shift or day-specific timing to complete this estimate. Edit the flagged shift to review its tag hours.
              </p>
              {shifts.filter(s => tagTimeIds.has(s.id)).map(s => (
                <button
                  type="button"
                  key={s.id}
                  onClick={() => onEditShift(s)}
                  className="lotus-btn-secondary touch-target mt-2 mr-2 max-w-full break-words [overflow-wrap:anywhere] px-3 text-left text-sm"
                >
                  {jobsById.get(s.jobId)?.name} · {formatDateShort(s.date)} · {formatClock12h(s.startTime)}
                </button>
              ))}
            </div>
          )}
          {summary.missingRuleCount > 0 && (
            <div
              role="alert"
              data-testid="incomplete-rule-banner"
              className="flex items-start gap-3 rounded-2xl border p-4"
              style={{
                backgroundColor: 'var(--lotus-warning-bg)',
                borderColor: 'var(--lotus-warning-border)',
                color: 'var(--lotus-warning-ink)',
              }}
            >
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="text-sm">
                <p className="font-bold">Total is incomplete — rule not set, not included</p>
                <p className="mt-0.5 text-xs leading-relaxed">
                  One or more shifts carry a tag (like Flip or Float) that does not have a pay rule
                  set on that job yet. The rest of your pay total is unchanged. Tap the flagged job
                  below to review or set the rule.
                </p>
              </div>
            </div>
          )}

          {/* Overlap Warnings (capped cleanly to prevent DOM bombs) */}
          {summary.overlapWarnings.length > 0 && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-2xl border p-4"
              style={{
                backgroundColor: 'var(--lotus-warning-bg)',
                borderColor: 'var(--lotus-warning-border)',
                color: 'var(--lotus-warning-ink)',
              }}
            >
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div className="text-xs leading-relaxed">
                <p className="text-sm font-bold">Possible overlapping shifts detected</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {summary.overlapWarnings.slice(0, 10).map((w) => (
                    <li key={`${w.shiftIdA}-${w.shiftIdB}`}>{w.message}</li>
                  ))}
                </ul>
                {(summary.overlapWarnings.length > 10 || (summary.overlapOverflowCount ?? 0) > 0) && (
                  <p className="mt-1 font-semibold">
                    + {Math.max(0, summary.overlapWarnings.length - 10) + (summary.overlapOverflowCount ?? 0)}{' '}
                    additional overlapping pair(s) not shown.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Multi-Employer Job Contribution Cards + Truthful Proportion Bars */}
          <section aria-label="Pay by job">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Jobs in this period</h2>
              <span className="text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
                Tap a job to see pay parts
              </span>
            </div>

            {shareBars.length > 1 && (
              <div
                className="lotus-card mb-3 p-4"
                aria-label="Gross share by employer"
                data-testid="job-share-bars"
              >
                <p className="mb-3 text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                  Gross share by employer
                </p>
                <div className="space-y-3">
                  {shareBars.map((bar) => (
                    <div key={bar.jobId} className="space-y-1">
                      <div className="flex items-baseline justify-between gap-2 text-xs">
                        <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere] font-semibold">
                          {bar.name}
                        </span>
                        <span className="tabular-nums whitespace-nowrap font-bold">
                          {bar.formatted}{' '}
                          <span className="font-medium" style={{ color: 'var(--lotus-ink-muted)' }}>
                            ({bar.sharePct}%)
                          </span>
                        </span>
                      </div>
                      <div
                        className="h-3 w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: 'var(--lotus-surface-muted)' }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${bar.barPct}%`,
                            backgroundColor: bar.color,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              {summary.jobs.map((js) => (
                <button
                  key={js.jobId}
                  type="button"
                  onClick={() => onSelectJobDetail(js)}
                  data-testid={`job-card-${js.jobId}`}
                  className="lotus-card group flex w-full min-w-0 flex-col justify-between p-4 text-left transition hover:-translate-y-0.5"
                >
                  <div className="flex w-full min-w-0 items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <span
                        className="mt-1 inline-block h-4 w-4 shrink-0 rounded-full ring-4"
                        style={{
                          backgroundColor: js.colorHex,
                          boxShadow: `0 0 0 4px ${js.colorHex}26`,
                        }}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="font-display min-w-0 break-words [overflow-wrap:anywhere] text-base font-bold">
                            {js.jobName}
                          </h3>
                          {js.archived && (
                            <span
                              className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                              style={{
                                backgroundColor: 'var(--lotus-surface-muted)',
                                color: 'var(--lotus-ink-muted)',
                              }}
                            >
                              Archived
                            </span>
                          )}
                        </div>
                        <p
                          className="break-words [overflow-wrap:anywhere] text-xs"
                          style={{ color: 'var(--lotus-ink-muted)' }}
                        >
                          {js.role || js.employer} · {formatMinutesAsHours(js.paidMinutes)} hrs
                          {js.overtimeMinutes > 0n &&
                            ` (${formatMinutesAsHours(js.overtimeMinutes)}h OT)`}
                        </p>
                      </div>
                    </div>

                    <div className="shrink-0 text-right">
                      <p className="font-display tabular-nums whitespace-nowrap text-lg font-bold">
                        {formatCents(js.grossCents)}
                      </p>
                      {js.estimatedNetCents !== null && (
                        <p
                          className="tabular-nums whitespace-nowrap text-xs"
                          style={{ color: 'var(--lotus-ink-muted)' }}
                        >
                          Est. net {formatCents(js.estimatedNetCents)}
                        </p>
                      )}
                    </div>
                  </div>

                  {basis === 'paid_month' && js.payPeriodsIncluded.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {js.payPeriodsIncluded.map((p) => (
                        <span
                          key={`${p.startDate}-${p.paydayDate}`}
                          className="rounded-md px-2 py-0.5 text-[11px]"
                          style={{
                            backgroundColor: 'var(--lotus-surface-muted)',
                            color: 'var(--lotus-ink-muted)',
                          }}
                        >
                          Paid {formatDateShort(p.paydayDate)} ({formatDateRange(p.startDate, p.endDate)})
                        </span>
                      ))}
                    </div>
                  )}

                  <div
                    className="mt-3 flex w-full flex-wrap items-center justify-between gap-2 border-t pt-2.5"
                    style={{ borderColor: 'var(--lotus-border)' }}
                  >
                    <div className="flex flex-wrap gap-1.5">
                      {js.incomplete && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold"
                          style={{
                            backgroundColor: 'var(--lotus-warning-bg)',
                            color: 'var(--lotus-warning-ink)',
                          }}
                        >
                          {js.overtimePoolConflict
                            ? 'Known subtotal · overtime settings needed'
                            : (js.baseRateNeededShiftIds?.length ?? 0) > 0
                              ? 'Known subtotal · base rate needed'
                              : js.breakTimeNeededShiftIds.length > 0
                                ? 'Known subtotal · break time needed'
                                : (js.tagTimeNeededShiftIds?.length ?? 0) > 0
                                  ? 'Known subtotal · tag time needed'
                                  : js.missingRuleTags.length > 0
                                    ? `Incomplete (${js.missingRuleTags.join(', ')} unset)`
                                    : 'Known subtotal · review pay rules'}
                        </span>
                      )}
                      {js.scheduledForecastCents > 0n && (
                        <span
                          className="rounded-full px-2.5 py-0.5 text-xs font-medium"
                          style={{
                            backgroundColor: 'var(--lotus-surface-muted)',
                            color: 'var(--lotus-ink-muted)',
                          }}
                        >
                          +{formatCents(js.scheduledForecastCents)} scheduled
                        </span>
                      )}
                      {!js.incomplete && js.paidMinutes === 0n && js.scheduledForecastCents === 0n && (
                        <span className="text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
                          No shifts in this window
                        </span>
                      )}
                    </div>
                    <span
                      className="inline-flex items-center text-xs font-semibold"
                      style={{ color: 'var(--lotus-primary)' }}
                    >
                      See pay parts
                      <ChevronRight
                        className="ml-0.5 h-4 w-4 transition group-hover:translate-x-0.5"
                        aria-hidden="true"
                      />
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </section>

          {/* Shifts List with Job Filter + Separate Worked / Scheduled + Show Cancelled Toggle */}
          <section aria-label="Shifts in this period">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-bold">
                Shifts in this period ({totalVisibleCount})
              </h2>
              <div className="flex items-center gap-2">
                {cancelledShifts.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={showCancelled}
                    onClick={() => setShowCancelled((prev) => !prev)}
                    data-testid="toggle-cancelled-shifts-btn"
                    className="lotus-btn-secondary px-3 py-2 text-xs"
                  >
                    {showCancelled ? 'Hide' : 'Show'} cancelled ({cancelledShifts.length})
                  </button>
                )}
                {activeJobs.length > 0 && (
                  <button
                    type="button"
                    onClick={onAddShift}
                    className="lotus-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Log shift
                  </button>
                )}
              </div>
            </div>

            {/* Per-hospital filter chips when viewing multiple jobs (TKT-010) */}
            {summary.jobs.length > 1 && (
              <div
                role="group"
                aria-label="Filter shifts by employer"
                className="mb-3 flex flex-wrap gap-1.5"
              >
                <button
                  type="button"
                  aria-pressed={activeFilterId === 'all'}
                  onClick={() => setJobFilterId('all')}
                  className="touch-target rounded-full border px-3 py-1 text-xs font-semibold"
                  style={{
                    borderColor:
                      activeFilterId === 'all' ? 'var(--lotus-primary)' : 'var(--lotus-control-border)',
                    backgroundColor:
                      activeFilterId === 'all' ? 'var(--lotus-primary)' : 'var(--lotus-surface)',
                    color: activeFilterId === 'all' ? 'var(--lotus-on-primary)' : 'var(--lotus-ink)',
                  }}
                >
                  All jobs
                </button>
                {summary.jobs.map((j) => (
                  <button
                    key={j.jobId}
                    type="button"
                    aria-pressed={activeFilterId === j.jobId}
                    onClick={() => setJobFilterId(j.jobId)}
                    className="touch-target inline-flex max-w-full items-center gap-1.5 break-words [overflow-wrap:anywhere] rounded-full border px-3 py-1 text-left text-xs font-semibold"
                    style={{
                      borderColor:
                        activeFilterId === j.jobId ? j.colorHex : 'var(--lotus-control-border)',
                      backgroundColor:
                        activeFilterId === j.jobId ? `${j.colorHex}22` : 'var(--lotus-surface)',
                      color: 'var(--lotus-ink)',
                    }}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: j.colorHex }}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 break-words [overflow-wrap:anywhere]">{j.jobName}</span>
                  </button>
                ))}
              </div>
            )}

            {totalVisibleCount === 0 && (!showCancelled || cancelledShifts.length === 0) ? (
              <div className="lotus-card p-6 text-center">
                <p className="text-sm font-medium">No shifts logged in this window yet.</p>
                <p className="mt-1 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
                  {activeJobs.length === 0 && jobs.length > 0
                    ? 'All jobs are archived. Use the arrows above to browse historical pay, or restore a job in Jobs & Rules.'
                    : 'Tap “Add Shift” or use the arrows above to browse another week or month.'}
                </p>
                {hasAnyShiftsAnywhere && (
                  <button
                    type="button"
                    onClick={onJumpToLatestShift}
                    className="lotus-btn-secondary mt-3 px-4 py-2 text-xs"
                  >
                    Jump to latest logged shift
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                {workedShifts.length > 0 && (
                  <div className="space-y-2.5">{workedShifts.map(renderShiftCard)}</div>
                )}

                {scheduledShifts.length > 0 && (
                  <div className="space-y-2.5">
                    <h3
                      className="text-xs font-bold uppercase tracking-wide"
                      style={{ color: 'var(--lotus-secondary)' }}
                    >
                      Scheduled forecast ({scheduledShifts.length}) — separate from worked gross
                    </h3>
                    {scheduledShifts.map(renderShiftCard)}
                  </div>
                )}

                {showCancelled && cancelledShifts.length > 0 && (
                  <div className="space-y-2.5">
                    <h3
                      className="text-xs font-bold uppercase tracking-wide"
                      style={{ color: 'var(--lotus-ink-muted)' }}
                    >
                      Cancelled shifts ({cancelledShifts.length}) — tap edit to restore
                    </h3>
                    {cancelledShifts.map(renderShiftCard)}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    );
  }
);
OverviewTab.displayName = 'OverviewTab';
