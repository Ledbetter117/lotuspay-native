import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, FileSearch, HelpCircle, Save, Sparkles, Trash2 } from 'lucide-react';
import {
  addDays,
  calculatePeriodSummary,
  centsToPlainDecimal,
  comparePaycheck,
  formatCents,
  formatDateRange,
  formatDateShort,
  formatMinutesAsHours,
  getPayPeriodForDate,
  makeId,
  parseDateYmd,
  parseSignedDollarsToCents,
  sanitizeCurrencyInput,
  type Job,
  type NetProfile,
  type PaycheckRecord,
  type PayPeriodWindow,
  type Shift,
} from '../engine';

interface CheckPayTabProps {
  jobs: Job[];
  shifts: Shift[];
  paychecks: PaycheckRecord[];
  netProfile: NetProfile;
  defaultWindowStart: string;
  defaultWindowEnd: string;
  onSavePaycheck: (rec: PaycheckRecord) => void;
  onDeletePaycheck: (id: string) => void;
}

function buildRecentPeriodsForJob(job: Job, shifts: Shift[], anchorEnd: string): PayPeriodWindow[] {
  const seen = new Set<string>();
  const out: PayPeriodWindow[] = [];
  const addWindow = (ymd: string) => {
    try {
      const p = getPayPeriodForDate(job, ymd);
      const k = `${p.startDate}|${p.endDate}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(p);
      }
    } catch {
      // ignore out-of-range
    }
  };

  // Include every pay period containing a worked shift for this job, plus 2 periods around anchorEnd
  for (const s of shifts) {
    if (s.jobId === job.id && s.status === 'worked') addWindow(s.date);
  }
  addWindow(anchorEnd);
  try {
    addWindow(addDays(anchorEnd, -7));
    addWindow(addDays(anchorEnd, -14));
  } catch {
    // ignore
  }
  out.sort((a, b) => b.endDate.localeCompare(a.endDate));
  return out.slice(0, 12);
}

export const CheckPayTab: React.FC<CheckPayTabProps> = ({
  jobs,
  shifts,
  paychecks,
  netProfile,
  defaultWindowStart,
  defaultWindowEnd,
  onSavePaycheck,
  onDeletePaycheck,
}) => {
  const selectableJobs = useMemo(
    () =>
      jobs.filter(
        (j) =>
          !j.archived ||
          shifts.some((s) => s.jobId === j.id && s.status === 'worked') ||
          paychecks.some((p) => p.jobId === j.id)
      ),
    [jobs, shifts, paychecks]
  );

  const preferredJobId =
    selectableJobs.find((j) => j.id === 'job-b-agency')?.id ?? selectableJobs[0]?.id ?? '';

  const [jobId, setJobId] = useState(preferredJobId);
  const [periodStart, setPeriodStart] = useState(defaultWindowStart);
  const [periodEnd, setPeriodEnd] = useState(defaultWindowEnd);
  const [amountType, setAmountType] = useState<'gross' | 'net'>('gross');
  const [actualInput, setActualInput] = useState('');
  const [notes, setNotes] = useState('');

  // Keep selected jobId valid whenever backup is imported or jobs change
  useEffect(() => {
    if (!selectableJobs.some((j) => j.id === jobId)) {
      setJobId(preferredJobId);
    }
  }, [selectableJobs, jobId, preferredJobId]);

  // Sync default dates when Overview period changes cleanly
  useEffect(() => {
    setPeriodStart(defaultWindowStart);
    setPeriodEnd(defaultWindowEnd);
  }, [defaultWindowStart, defaultWindowEnd]);

  // Fall back to gross if user disables net profile
  useEffect(() => {
    if (!netProfile.enabled && amountType === 'net') {
      setAmountType('gross');
    }
  }, [netProfile.enabled, amountType]);

  const selectedJob = selectableJobs.find((j) => j.id === jobId) ?? selectableJobs[0];

  const recentPeriods = useMemo(
    () => (selectedJob ? buildRecentPeriodsForJob(selectedJob, shifts, periodEnd || defaultWindowEnd) : []),
    [selectedJob, shifts, periodEnd, defaultWindowEnd]
  );

  // Live reactive date + amount validation (NEVER silently hidden behind a disabled button! CS-07 & S3-W4)
  const dateError = useMemo(() => {
    if (!periodStart || !periodEnd) return 'Enter both pay period start and end dates.';
    try {
      parseDateYmd(periodStart);
      parseDateYmd(periodEnd);
    } catch {
      return 'Enter valid pay period dates (YYYY-MM-DD).';
    }
    if (periodStart > periodEnd) {
      return 'Pay period start date must be on or before end date.';
    }
    return '';
  }, [periodStart, periodEnd]);

  const { parsedActualCents, amountError } = useMemo(() => {
    if (actualInput.trim() === '') return { parsedActualCents: null, amountError: '' };
    try {
      const sanitized = sanitizeCurrencyInput(actualInput);
      return { parsedActualCents: parseSignedDollarsToCents(sanitized), amountError: '' };
    } catch {
      return {
        parsedActualCents: null,
        amountError: 'Enter a valid dollar amount like 440.00 or $1,440.00.',
      };
    }
  }, [actualInput]);

  // Precompute expected period shift count & hours separately from actualInput keystrokes (S2-GREEN #16!)
  const expectedContext = useMemo(() => {
    if (!selectedJob || dateError) return null;
    const sum = calculatePeriodSummary(jobs, shifts, {
      basis: 'pay_period',
      windowStart: periodStart,
      windowEnd: periodEnd,
      netProfile,
      forceIncludeJobId: selectedJob.id,
    });
    return sum.jobs.find((j) => j.jobId === selectedJob.id) ?? null;
  }, [selectedJob, dateError, jobs, shifts, periodStart, periodEnd, netProfile]);

  const comparison = useMemo(() => {
    if (!selectedJob || dateError || parsedActualCents === null) return null;
    return comparePaycheck({
      job: selectedJob,
      allJobs: jobs,
      allShifts: shifts,
      periodStart,
      periodEnd,
      amountType,
      actualCents: parsedActualCents,
      netProfile,
    });
  }, [selectedJob, dateError, parsedActualCents, jobs, shifts, periodStart, periodEnd, amountType, netProfile]);

  const handleSave = () => {
    if (!selectedJob || dateError || parsedActualCents === null) return;
    const computedPayday = getPayPeriodForDate(selectedJob, periodEnd).paydayDate;
    onSavePaycheck({
      id: makeId('chk'),
      jobId: selectedJob.id,
      periodStart,
      periodEnd,
      payday: computedPayday,
      amountType,
      actualCents: parsedActualCents,
      notes: notes.trim().slice(0, 300) || undefined,
      createdAt: new Date().toISOString(),
    });
    setActualInput('');
    setNotes('');
  };

  const matchedPeriodKey = recentPeriods.some(
    (p) => p.startDate === periodStart && p.endDate === periodEnd
  )
    ? `${periodStart}|${periodEnd}`
    : '__CUSTOM__';

  return (
    <div className="space-y-5">
      {selectableJobs.length === 0 ? (
        <section className="lotus-card p-6 text-center">
          <FileSearch className="mx-auto h-10 w-10" style={{ color: 'var(--lotus-primary)' }} aria-hidden="true" />
          <h2 className="font-display mt-3 text-lg font-bold">Check my pay</h2>
          <p className="mt-1 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
            Add at least one job and shift first, then enter your paycheck total here to compare.
          </p>
        </section>
      ) : (
        <section className="lotus-card p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="font-display text-xl font-bold">Check my pay</h2>
              <p className="mt-0.5 text-xs leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
                Enter the gross (or net) amount on your pay stub. LotusPay compares it side-by-side
                with your expected estimate without changing your logged shifts.
              </p>
            </div>
            {selectableJobs.some((j) => j.id === 'job-b-agency') && (
              <button
                type="button"
                onClick={() => {
                  setJobId('job-b-agency');
                  setPeriodStart('2026-11-16');
                  setPeriodEnd('2026-11-22');
                  setAmountType('gross');
                  setActualInput('440.00');
                }}
                data-testid="check-pay-demo-btn"
                className="lotus-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                Try example ($440.00)
              </button>
            )}
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor="chk-job" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Employer / Job
              </label>
              <select
                id="chk-job"
                value={selectedJob?.id ?? ''}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setJobId(nextId);
                  const nextJob = selectableJobs.find((j) => j.id === nextId);
                  if (nextJob) {
                    const periods = buildRecentPeriodsForJob(nextJob, shifts, periodEnd);
                    if (periods[0]) {
                      setPeriodStart(periods[0].startDate);
                      setPeriodEnd(periods[0].endDate);
                    }
                  }
                }}
                className="lotus-input mt-1"
              >
                {selectableJobs.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.name} ({j.employer}){j.archived ? ' [Archived]' : ''}
                  </option>
                ))}
              </select>
            </div>

            <fieldset>
              <legend className="text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Compare apples-to-apples
              </legend>
              <div className="mt-1 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  aria-pressed={amountType === 'gross'}
                  onClick={() => setAmountType('gross')}
                  className="touch-target rounded-xl border text-xs font-semibold"
                  style={{
                    borderColor: amountType === 'gross' ? 'var(--lotus-primary)' : 'var(--lotus-control-border)',
                    backgroundColor:
                      amountType === 'gross' ? 'var(--lotus-primary)' : 'var(--lotus-surface)',
                    color: amountType === 'gross' ? 'var(--lotus-on-primary)' : 'var(--lotus-ink)',
                  }}
                >
                  Gross vs. Gross
                </button>
                <button
                  type="button"
                  disabled={!netProfile.enabled}
                  aria-pressed={amountType === 'net'}
                  onClick={() => setAmountType('net')}
                  className="touch-target rounded-xl border text-xs font-semibold disabled:opacity-50"
                  style={{
                    borderColor: amountType === 'net' ? 'var(--lotus-primary)' : 'var(--lotus-control-border)',
                    backgroundColor:
                      amountType === 'net' ? 'var(--lotus-primary)' : 'var(--lotus-surface)',
                    color: amountType === 'net' ? 'var(--lotus-on-primary)' : 'var(--lotus-ink)',
                  }}
                >
                  {netProfile.enabled ? 'Net vs. Net' : 'Net (enable in Profile)'}
                </button>
              </div>
            </fieldset>

            {/* Quick Pay-Period Picker derived from selectedJob's real cadence (S3-W5) */}
            {recentPeriods.length > 0 && (
              <div className="min-w-0 sm:col-span-2">
                <label
                  htmlFor="chk-period-preset"
                  className="block break-words [overflow-wrap:anywhere] text-xs font-semibold"
                  style={{ color: 'var(--lotus-ink-muted)' }}
                >
                  Quick pick a {selectedJob?.name} pay period
                </label>
                <select
                  id="chk-period-preset"
                  value={matchedPeriodKey}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '__CUSTOM__') return;
                    const [s, en] = val.split('|');
                    if (s && en) {
                      setPeriodStart(s);
                      setPeriodEnd(en);
                    }
                  }}
                  className="lotus-input mt-1"
                >
                  <option value="__CUSTOM__">Custom dates below</option>
                  {recentPeriods.map((p) => (
                    <option key={`${p.startDate}|${p.endDate}`} value={`${p.startDate}|${p.endDate}`}>
                      {formatDateRange(p.startDate, p.endDate)} · Payday {formatDateShort(p.paydayDate)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label htmlFor="chk-start" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Pay period start
              </label>
              <input
                id="chk-start"
                type="date"
                min="1900-01-01"
                max="2200-12-31"
                value={periodStart}
                aria-invalid={Boolean(dateError)}
                onChange={(e) => setPeriodStart(e.target.value)}
                className="lotus-input mt-1"
              />
            </div>
            <div>
              <label htmlFor="chk-end" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Pay period end
              </label>
              <input
                id="chk-end"
                type="date"
                min="1900-01-01"
                max="2200-12-31"
                value={periodEnd}
                aria-invalid={Boolean(dateError)}
                onChange={(e) => setPeriodEnd(e.target.value)}
                className="lotus-input mt-1"
              />
            </div>
          </div>

          {expectedContext && expectedContext.shiftCalculations.length === 0 && !dateError && (
            <p
              className="mt-3 break-words [overflow-wrap:anywhere] rounded-xl border px-3 py-2 text-xs font-medium"
              style={{
                backgroundColor: 'var(--lotus-warning-bg)',
                borderColor: 'var(--lotus-warning-border)',
                color: 'var(--lotus-warning-ink)',
              }}
            >
              0 worked shifts logged for <strong>{selectedJob?.name}</strong> in{' '}
              {formatDateRange(periodStart, periodEnd)} — double-check the dates above if your stub
              covers a different week.
            </p>
          )}

          <div className="mt-4">
            <label htmlFor="chk-actual" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
              On your paycheck ({amountType === 'gross' ? 'gross' : 'net'} — accepts $ and commas)
            </label>
            <div className="mt-1 flex flex-col gap-2 sm:flex-row">
              <input
                id="chk-actual"
                type="text"
                inputMode="decimal"
                value={actualInput}
                aria-invalid={Boolean(amountError)}
                aria-describedby={amountError ? 'chk-amount-error' : undefined}
                onChange={(e) => setActualInput(e.target.value)}
                placeholder="e.g., 440.00 or $1,440.00"
                data-testid="check-pay-actual-input"
                className="lotus-input tabular-nums font-semibold"
              />
              <button
                type="button"
                onClick={handleSave}
                disabled={!comparison}
                data-testid="save-paycheck-btn"
                className="lotus-btn-primary inline-flex shrink-0 items-center justify-center gap-2 px-5 py-2.5 text-sm disabled:opacity-50"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                Save Check
              </button>
            </div>
            <div className="mt-3">
              <label htmlFor="chk-notes" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Pay stub note (optional, max 300 chars)
              </label>
              <input
                id="chk-notes"
                type="text"
                maxLength={300}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g., Emailed payroll about Sat Charge line"
                className="lotus-input mt-1"
              />
            </div>
            {dateError && (
              <p role="alert" className="mt-2 text-xs font-semibold" style={{ color: 'var(--lotus-danger)' }}>
                {dateError}
              </p>
            )}
            {amountError && (
              <p
                id="chk-amount-error"
                role="alert"
                className="mt-2 text-xs font-semibold"
                style={{ color: 'var(--lotus-danger)' }}
              >
                {amountError}
              </p>
            )}
          </div>
        </section>
      )}

      {/* Live Comparison Result */}
      {comparison && (
        <section
          className="lotus-card space-y-4 p-5"
          aria-live="polite"
          data-testid="check-pay-result"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="lotus-card-muted p-4">
              <p className="text-xs font-medium" style={{ color: 'var(--lotus-ink-muted)' }}>
                {comparison.knownGrossCents !== undefined ? 'Known gross subtotal' : `Expected (${comparison.amountType} est.)`}
              </p>
              <p className="font-display tabular-nums mt-1 text-2xl font-bold" data-testid="check-pay-expected">
                {comparison.knownGrossCents !== undefined ? formatCents(comparison.knownGrossCents) :
                  comparison.expectedCents === null ? 'Pending' : formatCents(comparison.expectedCents)}
              </p>
              {expectedContext && (
                <p className="mt-0.5 text-[11px]" style={{ color: 'var(--lotus-ink-muted)' }}>
                  {expectedContext.shiftCalculations.length} shift
                  {expectedContext.shiftCalculations.length === 1 ? '' : 's'} ·{' '}
                  {formatMinutesAsHours(expectedContext.paidMinutes)} hrs
                </p>
              )}
            </div>
            <div className="lotus-card-muted p-4">
              <p className="text-xs font-medium" style={{ color: 'var(--lotus-ink-muted)' }}>
                On your paycheck
              </p>
              <p className="font-display tabular-nums mt-1 text-2xl font-bold" data-testid="check-pay-actual">
                {formatCents(comparison.actualCents)}
              </p>
            </div>
            <div
              className="rounded-2xl border p-4"
              style={{
                backgroundColor:
                  comparison.differenceCents === 0n
                    ? 'var(--lotus-success-bg)'
                    : 'var(--lotus-warning-bg)',
                borderColor:
                  comparison.differenceCents === 0n
                    ? 'var(--lotus-success)'
                    : 'var(--lotus-warning-border)',
                color:
                  comparison.differenceCents === 0n
                    ? 'var(--lotus-success)'
                    : 'var(--lotus-warning-ink)',
              }}
            >
              <p className="text-xs font-semibold">Difference</p>
              <p className="font-display tabular-nums mt-1 text-2xl font-extrabold" data-testid="check-pay-diff">
                {comparison.differenceCents === null ? 'Pending' : formatCents(comparison.differenceCents, { showPlus: true })}
              </p>
            </div>
          </div>

          <p className="text-sm leading-relaxed">{comparison.summaryText}</p>

          {comparison.differenceCents === null || (comparison.differenceCents === 0n && comparison.incompleteExpected) ? null : comparison.differenceCents === 0n ? (
            <div
              className="flex items-center gap-2.5 rounded-2xl p-3.5 text-sm font-semibold"
              style={{
                backgroundColor: 'var(--lotus-success-bg)',
                color: 'var(--lotus-success)',
              }}
            >
              <CheckCircle2 className="h-5 w-5 shrink-0" aria-hidden="true" />
              Exact match with your expected pay estimate!
            </div>
          ) : (
            <div className="space-y-2.5">
              <h3 className="font-display flex items-center gap-1.5 text-sm font-bold">
                <HelpCircle className="h-4 w-4" style={{ color: 'var(--lotus-primary)' }} aria-hidden="true" />
                Likely places to check on your pay stub
              </h3>
              {comparison.likelyCauses.map((cause) => (
                <div
                  key={`${cause.rank}-${cause.title}`}
                  data-testid={`check-pay-cause-${cause.rank}`}
                  className="rounded-2xl border p-4"
                  style={{
                    borderColor:
                      cause.confidence === 'strong_match'
                        ? 'var(--lotus-primary)'
                        : 'var(--lotus-border)',
                    backgroundColor: 'var(--lotus-surface-muted)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-display text-sm font-bold">
                      #{cause.rank} · {cause.title}
                    </p>
                    <span
                      className="rounded-full px-2.5 py-0.5 text-xs font-semibold"
                      style={{
                        backgroundColor:
                          cause.confidence === 'strong_match'
                            ? 'var(--lotus-primary)'
                            : 'var(--lotus-surface)',
                        color:
                          cause.confidence === 'strong_match'
                            ? 'var(--lotus-on-primary)'
                            : 'var(--lotus-ink-muted)',
                      }}
                    >
                      {cause.confidence === 'strong_match'
                        ? 'Exact amount match'
                        : cause.confidence === 'plausible'
                          ? 'Plausible match'
                          : 'Also check'}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
                    {cause.detail}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Saved Paycheck Checks (always shown even if all jobs archived, now renders notes + payday + reload! CS-05 & CS-12) */}
      {paychecks.length > 0 && (
        <section className="lotus-card p-5" data-testid="saved-paychecks-section">
          <h3 className="font-display text-base font-bold">Saved paycheck checks ({paychecks.length})</h3>
          <div className="mt-3 space-y-2">
            {paychecks.map((p) => {
              const job = jobs.find((j) => j.id === p.jobId);
              const jobName = job?.name ?? p.jobId;
              return (
                <div
                  key={p.id}
                  className="lotus-card-muted flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <p className="break-words [overflow-wrap:anywhere] font-bold">
                      {jobName} · {formatDateRange(p.periodStart, p.periodEnd)}
                    </p>
                    <p style={{ color: 'var(--lotus-ink-muted)' }}>
                      Paycheck ({p.amountType}): <strong>{formatCents(p.actualCents)}</strong> ·
                      Payday {formatDateShort(p.payday)}
                    </p>
                    {p.notes && (
                      <p
                        className="mt-1 break-words [overflow-wrap:anywhere] italic"
                        style={{ color: 'var(--lotus-ink-muted)' }}
                      >
                        Note: {p.notes}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setJobId(p.jobId);
                        setPeriodStart(p.periodStart);
                        setPeriodEnd(p.periodEnd);
                        setAmountType(p.amountType === 'net' && !netProfile.enabled ? 'gross' : p.amountType);
                        setActualInput(centsToPlainDecimal(p.actualCents));
                      }}
                      className="lotus-btn-secondary px-3 py-1.5 text-xs"
                    >
                      Open
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeletePaycheck(p.id)}
                      aria-label={`Delete saved paycheck check for ${jobName} (${formatDateRange(p.periodStart, p.periodEnd)})`}
                      className="lotus-btn-secondary touch-target px-2.5"
                      style={{ color: 'var(--lotus-danger)' }}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};
