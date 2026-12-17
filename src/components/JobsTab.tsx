import React, { useEffect, useState } from 'react';
import { Archive, Building2, Check, Edit3, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import {
  centsToPlainDecimal,
  FORBIDDEN_PROTO_KEYS,
  formatCents,
  formatMinutesOfDay,
  getBaseRateForDate,
  getStateInfo,
  makeId,
  normalizeTagKey,
  overtimePoolConflicts,
  parseDateYmd,
  parseDollarsToCents,
  parseMultiplierToBps,
  parseTimeToMinutes,
  sanitizeCurrencyInput,
  US_STATES,
  type BreakWindowPolicy,
  type Job,
  type OvertimePolicy,
  type PayPeriodCadence,
  type PayRule,
  type PayRuleKind,
} from '../engine';
import { LOTUS_JOB_SWATCHES } from './LotusArt';

interface JobsTabProps {
  jobs: Job[];
  defaultState: string;
  focusedJobId: string | null;
  openBlankJobSignal: number;
  onClearFocusedJob: () => void;
  onSaveJob: (job: Job) => boolean;
  onToggleArchiveJob: (jobId: string) => void;
}

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const OT_LABELS: Record<OvertimePolicy, string> = {
  flsa_40: 'FLSA >40h/wk',
  healthcare_8_80: 'Hospital 8-and-80',
  california_daily: 'CA Daily + Weekly',
  none: 'No overtime',
};

function localTodayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function createBlankJob(defaultState: string, index: number): Job {
  const swatch = LOTUS_JOB_SWATCHES[index % LOTUS_JOB_SWATCHES.length]!;
  const id = makeId('job');
  const st = getStateInfo(defaultState);
  const today = localTodayYmd();
  return {
    id,
    name: '',
    employer: '',
    employerGroupId: `emp-${id}`,
    facility: '',
    role: 'Registered Nurse',
    employmentType: 'Full-Time',
    colorSwatchId: swatch.id,
    colorHex: swatch.hex,
    state: st.code,
    rateHistory: [{ effectiveDate: `${today.slice(0, 4)}-01-01`, baseRateCents: 4200n, note: 'Starting rate' }],
    payPeriodCadence: 'biweekly',
    payPeriodAnchorDate: today,
    paydayOffsetDays: 5,
    workweekStartDay: 1,
    overtimePolicy: st.defaultOvertimePolicy,
    breakWindowPolicy: 'non_window_first',
    payRules: [],
  };
}

function describeRule(rule: PayRule): string {
  const fmtEnd = (m: number) => (m === 1440 ? '24:00' : formatMinutesOfDay(m));
  let main = '';
  if (rule.kind === 'tag_hourly') {
    main = `Tag "${rule.tagKey}" · +${formatCents(rule.rateCentsPerHour ?? 0n)}/hr`;
  } else if (rule.kind === 'tag_multiplier') {
    main = `Tag "${rule.tagKey}" · ${Number(rule.multiplierBps ?? 10000n) / 10000}× base total`;
  } else if (rule.kind === 'flat_shift') {
    main = `Tag "${rule.tagKey}" · +${formatCents(rule.flatCents ?? 0n)} flat/shift`;
  } else if (rule.kind === 'time_window') {
    const payPart =
      rule.multiplierBps !== undefined
        ? `${Number(rule.multiplierBps) / 10000}× base`
        : `+${formatCents(rule.rateCentsPerHour ?? 0n)}/hr`;
    const spanPart =
      rule.spanStartDay !== undefined && rule.spanEndDay !== undefined
        ? `${DAY_LABELS[rule.spanStartDay]} ${formatMinutesOfDay(rule.windowStartMin ?? 0)}–${DAY_LABELS[rule.spanEndDay]} ${fmtEnd(rule.windowEndMin ?? 1440)}`
        : `${
            rule.daysOfWeek && rule.daysOfWeek.length < 7
              ? rule.daysOfWeek.map((d) => DAY_LABELS[d]).join('/')
              : 'All days'
          } ${formatMinutesOfDay(rule.windowStartMin ?? 0)}–${fmtEnd(rule.windowEndMin ?? 1440)}`;
    const modePart = rule.windowMode === 'majority_shift' ? ' · >=50% majority' : '';
    main = `${spanPart} · ${payPart}${modePart}`;
  } else {
    const payPart =
      rule.multiplierBps !== undefined
        ? `${Number(rule.multiplierBps) / 10000}× base`
        : `+${formatCents(rule.rateCentsPerHour ?? 0n)}/hr`;
    const dates = rule.holidayDates?.join(', ') || 'none';
    main = `Holidays (${dates}) · ${payPart}`;
  }
  const excl =
    rule.stacking === 'replace_lower_in_group'
      ? ` · Highest wins (${rule.exclusionGroup || 'premium'})`
      : '';
  const ot = rule.includeInRegularRate ? ' · In OT reg rate' : ' · Excl. from OT reg rate';
  return `${main}${excl}${ot}`;
}

export const JobsTab: React.FC<JobsTabProps> = ({
  jobs,
  defaultState,
  focusedJobId,
  openBlankJobSignal,
  onClearFocusedJob,
  onSaveJob,
  onToggleArchiveJob,
}) => {
  const [editingJob, setEditingJob] = useState<Job | null>(null);
  const [baseRateInput, setBaseRateInput] = useState('42.00');
  const [paydayOffsetText, setPaydayOffsetText] = useState('5');
  const [newRaiseDate, setNewRaiseDate] = useState(localTodayYmd);
  const [newRaiseRate, setNewRaiseRate] = useState('');
  const [newRaiseNote, setNewRaiseNote] = useState('');
  const [raiseError, setRaiseError] = useState('');

  // Rule builder form state (supports both create & in-place edit! S3-W1)
  const [showRuleForm, setShowRuleForm] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleName, setRuleName] = useState('Flip pay');
  const [ruleKind, setRuleKind] = useState<PayRuleKind>('tag_hourly');
  const [ruleTagKey, setRuleTagKey] = useState('flip');
  const [ruleRateStr, setRuleRateStr] = useState('20.00');
  const [ruleMultStr, setRuleMultStr] = useState('1.5');
  const [ruleFlatStr, setRuleFlatStr] = useState('150.00');
  const [ruleStartTime, setRuleStartTime] = useState('19:00');
  const [ruleEndTime, setRuleEndTime] = useState('07:00');
  const [ruleDays, setRuleDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [ruleUseWeeklySpan, setRuleUseWeeklySpan] = useState(false);
  const [ruleSpanStartDay, setRuleSpanStartDay] = useState<number>(5); // Fri
  const [ruleSpanEndDay, setRuleSpanEndDay] = useState<number>(1); // Mon
  const [ruleWindowMode, setRuleWindowMode] = useState<'exact_overlap' | 'majority_shift'>('exact_overlap');
  const [ruleHolidayDates, setRuleHolidayDates] = useState('2026-11-26, 2026-12-25');
  const [ruleHolidayMode, setRuleHolidayMode] = useState<'multiplier' | 'hourly'>('multiplier');
  const [ruleStacking, setRuleStacking] = useState<'stack' | 'replace_lower_in_group'>('stack');
  const [ruleExclGroup, setRuleExclGroup] = useState('');
  const [ruleIncludeReg, setRuleIncludeReg] = useState(true);
  const [ruleSourceNote, setRuleSourceNote] = useState('');
  const [ruleError, setRuleError] = useState('');
  const [formError, setFormError] = useState('');

  const openEditor = (job: Job) => {
    const clone: Job = {
      ...job,
      rateHistory: job.rateHistory.map((r) => ({ ...r })),
      payRules: job.payRules.map((r) => ({
        ...r,
        daysOfWeek: r.daysOfWeek ? [...r.daysOfWeek] : undefined,
        holidayDates: r.holidayDates ? [...r.holidayDates] : undefined,
      })),
    };
    setEditingJob(clone);
    const latestRate = getBaseRateForDate(clone, '2200-12-31');
    setBaseRateInput(centsToPlainDecimal(latestRate));
    setPaydayOffsetText(String(clone.paydayOffsetDays));
    setShowRuleForm(false);
    setEditingRuleId(null);
    setRaiseError('');
    setRuleError('');
    setFormError('');
  };

  useEffect(() => {
    if (focusedJobId) {
      const found = jobs.find((j) => j.id === focusedJobId);
      if (found) openEditor(found);
      onClearFocusedJob();
    }
  }, [focusedJobId, jobs, onClearFocusedJob]);

  useEffect(() => {
    if (openBlankJobSignal > 0) {
      openEditor(createBlankJob(defaultState, jobs.length));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openBlankJobSignal]);

  const activeJobs = jobs.filter((j) => !j.archived);
  const archivedJobs = jobs.filter((j) => j.archived);

  const openRuleForEdit = (rule: PayRule) => {
    setShowRuleForm(true);
    setEditingRuleId(rule.id);
    setRuleError('');
    setRuleName(rule.name);
    setRuleKind(rule.kind);
    setRuleTagKey(rule.tagKey ?? '');
    setRuleRateStr(rule.rateCentsPerHour !== undefined ? centsToPlainDecimal(rule.rateCentsPerHour) : '4.00');
    setRuleMultStr(
      rule.multiplierBps !== undefined
        ? String(Number(rule.multiplierBps) / 10000)
        : '1.5'
    );
    setRuleFlatStr(rule.flatCents !== undefined ? centsToPlainDecimal(rule.flatCents) : '150.00');
    setRuleStartTime(formatMinutesOfDay(rule.windowStartMin ?? 19 * 60));
    setRuleEndTime(
      rule.windowEndMin === 1440 ? '24:00' : formatMinutesOfDay(rule.windowEndMin ?? 7 * 60)
    );
    setRuleDays(rule.daysOfWeek ? [...rule.daysOfWeek] : [0, 1, 2, 3, 4, 5, 6]);
    setRuleUseWeeklySpan(rule.spanStartDay !== undefined && rule.spanEndDay !== undefined);
    setRuleSpanStartDay(rule.spanStartDay ?? 5);
    setRuleSpanEndDay(rule.spanEndDay ?? 1);
    setRuleWindowMode(rule.windowMode ?? 'exact_overlap');
    setRuleHolidayDates(rule.holidayDates?.join(', ') ?? '');
    setRuleHolidayMode(rule.multiplierBps !== undefined ? 'multiplier' : 'hourly');
    setRuleStacking(rule.stacking);
    setRuleExclGroup(rule.exclusionGroup ?? '');
    setRuleIncludeReg(rule.includeInRegularRate);
    setRuleSourceNote(rule.sourceNote ?? '');
  };

  const prefillRulePreset = (
    preset: 'night' | 'weekend' | 'weekend_fri_mon' | 'charge' | 'flip_hourly' | 'flip_mult' | 'holiday'
  ) => {
    setShowRuleForm(true);
    setEditingRuleId(null);
    setRuleError('');
    setRuleStacking('stack');
    setRuleExclGroup('');
    setRuleIncludeReg(true);
    setRuleUseWeeklySpan(false);
    setRuleSourceNote('');

    if (preset === 'night') {
      setRuleName('Night differential');
      setRuleKind('time_window');
      setRuleRateStr('4.00');
      setRuleStartTime('19:00');
      setRuleEndTime('07:00');
      setRuleDays([0, 1, 2, 3, 4, 5, 6]);
      setRuleWindowMode('exact_overlap');
    } else if (preset === 'weekend') {
      setRuleName('Weekend differential');
      setRuleKind('time_window');
      setRuleRateStr('2.50');
      setRuleStartTime('00:00');
      setRuleEndTime('24:00');
      setRuleDays([0, 6]);
      setRuleWindowMode('exact_overlap');
    } else if (preset === 'weekend_fri_mon') {
      setRuleName('Weekend (Fri 19:00–Mon 07:00)');
      setRuleKind('time_window');
      setRuleRateStr('3.00');
      setRuleUseWeeklySpan(true);
      setRuleSpanStartDay(5); // Fri
      setRuleSpanEndDay(1); // Mon
      setRuleStartTime('19:00');
      setRuleEndTime('07:00');
      setRuleWindowMode('exact_overlap');
    } else if (preset === 'charge') {
      setRuleName('Charge RN');
      setRuleKind('tag_hourly');
      setRuleTagKey('charge');
      setRuleRateStr('2.00');
    } else if (preset === 'flip_hourly') {
      setRuleName('Flip pay (+$20/hr)');
      setRuleKind('tag_hourly');
      setRuleTagKey('flip');
      setRuleRateStr('20.00');
    } else if (preset === 'flip_mult') {
      setRuleName('Flip pay (1.5× base)');
      setRuleKind('tag_multiplier');
      setRuleTagKey('flip');
      setRuleMultStr('1.5');
    } else if (preset === 'holiday') {
      setRuleName('Holiday pay (1.5× base)');
      setRuleKind('holiday_date');
      setRuleHolidayMode('multiplier');
      setRuleMultStr('1.5');
      setRuleRateStr('0.00');
      setRuleHolidayDates('2026-11-26, 2026-12-25');
      // Default 1.5x holiday premium excluded from FLSA regular rate per 29 CFR § 778.203 (nurse can toggle!)
      setRuleIncludeReg(false);
    }
  };

  const commitRuleToDraft = (): boolean => {
    if (!editingJob) return false;
    if (!ruleName.trim()) {
      setRuleError('Give this pay rule a clear name (e.g., Night differential or Flip pay).');
      return false;
    }

    try {
      const id = editingRuleId ?? makeId('rule');
      const existingRule = editingRuleId
        ? editingJob.payRules.find((r) => r.id === editingRuleId)
        : undefined;
      let newRule: PayRule;

      if (ruleKind === 'time_window') {
        const rateCents = parseDollarsToCents(sanitizeCurrencyInput(ruleRateStr));
        const startMin = parseTimeToMinutes(ruleStartTime, false);
        const endMin = parseTimeToMinutes(ruleEndTime, true);
        if (!ruleUseWeeklySpan && ruleDays.length === 0) {
          setRuleError('Select at least one day of the week.');
          return false;
        }
        newRule = {
          id,
          name: ruleName.trim().slice(0, 80),
          kind: 'time_window',
          rateCentsPerHour: rateCents,
          multiplierBps:
            existingRule?.kind === 'time_window' ? existingRule.multiplierBps : undefined,
          daysOfWeek: ruleUseWeeklySpan || ruleDays.length === 7 ? undefined : [...ruleDays],
          spanStartDay: ruleUseWeeklySpan ? ruleSpanStartDay : undefined,
          spanEndDay: ruleUseWeeklySpan ? ruleSpanEndDay : undefined,
          windowStartMin: startMin,
          windowEndMin: endMin,
          windowMode: ruleWindowMode,
          stacking: ruleStacking,
          exclusionGroup:
            ruleStacking === 'replace_lower_in_group'
              ? (ruleExclGroup.trim() || 'premium').slice(0, 60)
              : undefined,
          includeInRegularRate: ruleIncludeReg,
          effectiveDate: existingRule?.effectiveDate,
          sourceNote: ruleSourceNote.trim().slice(0, 200) || undefined,
        };
      } else if (ruleKind === 'tag_hourly') {
        const rateCents = parseDollarsToCents(sanitizeCurrencyInput(ruleRateStr));
        const tk = normalizeTagKey(ruleTagKey || ruleName).slice(0, 60);
        if (!tk || FORBIDDEN_PROTO_KEYS.has(tk)) {
          setRuleError('Enter a valid non-reserved tag name.');
          return false;
        }
        newRule = {
          id,
          name: ruleName.trim().slice(0, 80),
          kind: 'tag_hourly',
          tagKey: tk,
          rateCentsPerHour: rateCents,
          stacking: ruleStacking,
          exclusionGroup:
            ruleStacking === 'replace_lower_in_group'
              ? (ruleExclGroup.trim() || 'premium').slice(0, 60)
              : undefined,
          includeInRegularRate: ruleIncludeReg,
          sourceNote: ruleSourceNote.trim().slice(0, 200) || undefined,
        };
      } else if (ruleKind === 'tag_multiplier') {
        const multBps = parseMultiplierToBps(ruleMultStr);
        const tk = normalizeTagKey(ruleTagKey || ruleName).slice(0, 60);
        if (!tk || FORBIDDEN_PROTO_KEYS.has(tk)) {
          setRuleError('Enter a valid non-reserved tag name.');
          return false;
        }
        newRule = {
          id,
          name: ruleName.trim().slice(0, 80),
          kind: 'tag_multiplier',
          tagKey: tk,
          multiplierBps: multBps,
          stacking: ruleStacking,
          exclusionGroup:
            ruleStacking === 'replace_lower_in_group'
              ? (ruleExclGroup.trim() || 'premium').slice(0, 60)
              : undefined,
          includeInRegularRate: ruleIncludeReg,
          sourceNote: ruleSourceNote.trim().slice(0, 200) || undefined,
        };
      } else if (ruleKind === 'flat_shift') {
        const flatCents = parseDollarsToCents(sanitizeCurrencyInput(ruleFlatStr));
        const tk = normalizeTagKey(ruleTagKey || ruleName).slice(0, 60);
        if (!tk || FORBIDDEN_PROTO_KEYS.has(tk)) {
          setRuleError('Enter a valid non-reserved tag name.');
          return false;
        }
        newRule = {
          id,
          name: ruleName.trim().slice(0, 80),
          kind: 'flat_shift',
          tagKey: tk,
          flatCents,
          stacking: ruleStacking,
          exclusionGroup:
            ruleStacking === 'replace_lower_in_group'
              ? (ruleExclGroup.trim() || 'premium').slice(0, 60)
              : undefined,
          includeInRegularRate: ruleIncludeReg,
          sourceNote: ruleSourceNote.trim().slice(0, 200) || undefined,
        };
      } else {
        // holiday_date — strictly validate every calendar date via parseDateYmd and require valid rate/multiplier!
        const dates = ruleHolidayDates
          .split(',')
          .map((d) => d.trim())
          .filter(Boolean);
        if (dates.length === 0) {
          setRuleError('Enter at least one holiday date as YYYY-MM-DD.');
          return false;
        }
        for (const d of dates) parseDateYmd(d);

        let multBps: bigint | undefined;
        let rateCents: bigint | undefined;
        if (ruleHolidayMode === 'multiplier') {
          multBps = parseMultiplierToBps(ruleMultStr);
          if (multBps <= 10000n) {
            setRuleError('Holiday multiplier must be greater than 1.0× (e.g., 1.5).');
            return false;
          }
        } else {
          rateCents = parseDollarsToCents(sanitizeCurrencyInput(ruleRateStr));
          if (rateCents <= 0n) {
            setRuleError('Enter a positive hourly holiday add-on amount.');
            return false;
          }
        }
        newRule = {
          id,
          name: ruleName.trim().slice(0, 80),
          kind: 'holiday_date',
          holidayDates: [...new Set(dates)].sort(),
          multiplierBps: multBps,
          rateCentsPerHour: rateCents,
          stacking: ruleStacking,
          exclusionGroup:
            ruleStacking === 'replace_lower_in_group'
              ? (ruleExclGroup.trim() || 'premium').slice(0, 60)
              : undefined,
          includeInRegularRate: ruleIncludeReg,
          sourceNote: ruleSourceNote.trim().slice(0, 200) || undefined,
        };
      }

      const nextRules = editingRuleId
        ? editingJob.payRules.map((r) => (r.id === editingRuleId ? newRule : r))
        : [...editingJob.payRules, newRule];

      if (nextRules.length > 60) {
        setRuleError('Maximum of 60 pay rules per job.');
        return false;
      }

      setEditingJob({ ...editingJob, payRules: nextRules });
      setShowRuleForm(false);
      setEditingRuleId(null);
      setRuleError('');
      return true;
    } catch (err) {
      setRuleError(err instanceof Error ? err.message : 'Check the numbers in this rule.');
      return false;
    }
  };

  const addDatedRaise = () => {
    if (!editingJob) return;
    try {
      const cents = parseDollarsToCents(sanitizeCurrencyInput(newRaiseRate));
      parseDateYmd(newRaiseDate);
      const nextHistory = [
        ...editingJob.rateHistory.filter((r) => r.effectiveDate !== newRaiseDate),
        {
          effectiveDate: newRaiseDate,
          baseRateCents: cents,
          note: newRaiseNote.trim().slice(0, 120) || undefined,
        },
      ].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
      setEditingJob({ ...editingJob, rateHistory: nextHistory });
      // Always sync baseRateInput to the chronologically LATEST entry (fixes backdated raise overwrite! CS-03)
      const latestEntry = nextHistory[nextHistory.length - 1]!;
      setBaseRateInput(centsToPlainDecimal(latestEntry.baseRateCents));
      setNewRaiseRate('');
      setNewRaiseNote('');
      setRaiseError('');
    } catch (err) {
      setRaiseError(
        err instanceof Error
          ? err.message
          : 'Enter a valid effective date and hourly rate like 45.00.'
      );
    }
  };

  const removeRateHistoryEntry = (effectiveDate: string) => {
    if (!editingJob || editingJob.rateHistory.length <= 1) return;
    const nextHistory = editingJob.rateHistory
      .filter((r) => r.effectiveDate !== effectiveDate)
      .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
    setEditingJob({ ...editingJob, rateHistory: nextHistory });
    setBaseRateInput(centsToPlainDecimal(nextHistory[nextHistory.length - 1]!.baseRateCents));
  };

  const saveDraftJob = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingJob) return;
    if (showRuleForm) {
      setFormError('Finish clicking "Add rule to job" (or "Cancel") in the open pay-rule box before saving.');
      return;
    }
    if (!editingJob.name.trim()) {
      setFormError('Please enter a job name (e.g., Riverside ICU or Midwest Agency).');
      return;
    }
    try {
      const latestCents = parseDollarsToCents(sanitizeCurrencyInput(baseRateInput));
      parseDateYmd(editingJob.payPeriodAnchorDate);
      const sortedHistory = [...editingJob.rateHistory].sort((a, b) =>
        a.effectiveDate.localeCompare(b.effectiveDate)
      );
      const updatedHistory = sortedHistory.map((entry, idx) =>
        idx === sortedHistory.length - 1 ? { ...entry, baseRateCents: latestCents } : entry
      );
      const parsedOffset = Number(paydayOffsetText.trim() || '0');
      const clampedOffset = Math.min(31, Math.max(0, Math.round(Number.isFinite(parsedOffset) ? parsedOffset : 0)));
      const clampedWwStart = Math.min(6, Math.max(0, Math.round(editingJob.workweekStartDay || 0)));
      const saved = onSaveJob({
        ...editingJob,
        name: editingJob.name.trim().slice(0, 80),
        employer: (editingJob.employer.trim() || editingJob.name.trim()).slice(0, 80),
        facility: editingJob.facility.trim().slice(0, 80),
        role: editingJob.role.trim().slice(0, 80),
        paydayOffsetDays: clampedOffset,
        workweekStartDay: clampedWwStart,
        rateHistory: updatedHistory,
      });
      if (saved) {
        setEditingJob(null);
        setFormError('');
      } else {
        setFormError(
          'Read-only recovery mode is active — restore a JSON backup or wipe in Profile before saving new jobs.'
        );
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Please check your base rate and pay-period anchor date.'
      );
    }
  };

  if (editingJob) {
    const stateInfo = getStateInfo(editingJob.state);
    const defaultStateInfo = getStateInfo(defaultState);
    const otherEmployers = jobs.filter(j => j.id !== editingJob.id);
    const showAnchor =
      editingJob.payPeriodCadence === 'weekly' ||
      editingJob.payPeriodCadence === 'biweekly' ||
      editingJob.overtimePolicy === 'healthcare_8_80';

    return (
      <form onSubmit={saveDraftJob} className="space-y-5" data-testid="job-editor-form">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="font-display break-words [overflow-wrap:anywhere] text-xl font-bold">
              {jobs.some((j) => j.id === editingJob.id) ? `Edit ${editingJob.name}` : 'Add New Job'}
            </h2>
            <p className="text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
              Rules saved here apply ONLY to this job — never mixed with your other employers.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setEditingJob(null)}
            className="lotus-btn-secondary shrink-0 px-4 py-2 text-xs"
          >
            Back to jobs
          </button>
        </div>

        {/* Basics Card */}
        <section className="lotus-card space-y-4 p-5">
          <h3 className="font-display text-base font-bold">Job details &amp; lotus color</h3>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor="job-name" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Job nickname *
              </label>
              <input
                id="job-name"
                type="text"
                maxLength={80}
                value={editingJob.name}
                onChange={(e) => setEditingJob({ ...editingJob, name: e.target.value })}
                placeholder="e.g., Riverside ICU"
                className="lotus-input mt-1"
                required
              />
            </div>
            <div>
              <label htmlFor="job-employer" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Employer / Agency
              </label>
              <input
                id="job-employer"
                type="text"
                maxLength={80}
                value={editingJob.employer}
                onChange={(e) => setEditingJob({ ...editingJob, employer: e.target.value })}
                placeholder="e.g., Riverside Regional Medical"
                className="lotus-input mt-1"
              />
            </div>
            <div>
              <label htmlFor="job-role" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Unit / Role
              </label>
              <input
                id="job-role"
                type="text"
                maxLength={80}
                value={editingJob.role}
                onChange={(e) => setEditingJob({ ...editingJob, role: e.target.value })}
                placeholder="e.g., Staff RN · ICU"
                className="lotus-input mt-1"
              />
            </div>
            <div>
              <label htmlFor="job-base-rate" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Current base rate ($/hr) *
              </label>
              <input
                id="job-base-rate"
                type="text"
                inputMode="decimal"
                value={baseRateInput}
                onChange={(e) => setBaseRateInput(e.target.value)}
                placeholder="40.00"
                className="lotus-input mt-1 tabular-nums"
                required
              />
            </div>
          </div>

          {/* Botanical Swatch Picker */}
          <fieldset>
            <legend className="text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
              Lotus badge color
            </legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {LOTUS_JOB_SWATCHES.map((sw) => {
                const selected = editingJob.colorHex.toLowerCase() === sw.hex.toLowerCase();
                return (
                  <button
                    key={sw.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      setEditingJob({ ...editingJob, colorSwatchId: sw.id, colorHex: sw.hex })
                    }
                    className="touch-target inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold"
                    style={{
                      borderColor: selected ? sw.hex : 'var(--lotus-control-border)',
                      backgroundColor: selected ? `${sw.hex}1F` : 'var(--lotus-surface)',
                    }}
                  >
                    <span
                      className="inline-flex h-4 w-4 items-center justify-center rounded-full text-white"
                      style={{ backgroundColor: sw.hex }}
                    >
                      {selected && <Check className="h-3 w-3" aria-hidden="true" />}
                    </span>
                    {sw.label}
                  </button>
                );
              })}
            </div>
          </fieldset>

          {/* Dated Base Rate History (with remove button + co-located alert!) */}
          <div className="lotus-card-muted p-3.5 text-xs">
            <p className="font-bold">Dated rate history (handles mid-period raises)</p>
            <ul className="mt-2 space-y-1.5">
              {editingJob.rateHistory.map((r) => (
                <li key={r.effectiveDate} className="flex items-center justify-between gap-2">
                  <span>
                    Effective <strong>{r.effectiveDate}</strong>
                    {r.note ? ` · ${r.note}` : ''}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="tabular-nums font-bold">{formatCents(r.baseRateCents)}/hr</span>
                    {editingJob.rateHistory.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeRateHistoryEntry(r.effectiveDate)}
                        aria-label={`Remove rate effective ${r.effectiveDate}`}
                        className="touch-target inline-flex items-center justify-center rounded-lg px-2 text-xs font-bold"
                        style={{ color: 'var(--lotus-danger)' }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-4">
              <input
                type="date"
                min="1900-01-01"
                max="2200-12-31"
                value={newRaiseDate}
                onChange={(e) => setNewRaiseDate(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addDatedRaise();
                  }
                }}
                aria-label="Raise effective date"
                className="lotus-input"
              />
              <input
                type="text"
                inputMode="decimal"
                value={newRaiseRate}
                onChange={(e) => setNewRaiseRate(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addDatedRaise();
                  }
                }}
                placeholder="New $/hr (e.g. 45.00)"
                aria-label="New hourly rate"
                className="lotus-input"
              />
              <input
                type="text"
                maxLength={120}
                value={newRaiseNote}
                onChange={(e) => setNewRaiseNote(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addDatedRaise();
                  }
                }}
                placeholder="Note (optional)"
                aria-label="Raise note"
                className="lotus-input"
              />
              <button
                type="button"
                onClick={addDatedRaise}
                className="lotus-btn-secondary px-3 py-2 text-xs"
              >
                + Add raise
              </button>
            </div>
            {raiseError && (
              <p role="alert" className="mt-2 text-xs font-semibold" style={{ color: 'var(--lotus-danger)' }}>
                {raiseError}
              </p>
            )}
          </div>
        </section>

        {/* Pay Schedule, State & Overtime */}
        <section className="lotus-card space-y-4 p-5">
          <h3 className="font-display text-base font-bold">Pay schedule, state &amp; overtime</h3>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <label htmlFor="job-state" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Work state (default {defaultStateInfo.name})
              </label>
              <select
                id="job-state"
                value={editingJob.state}
                onChange={(e) => {
                  const nextSt = getStateInfo(e.target.value);
                  setEditingJob({
                    ...editingJob,
                    state: nextSt.code,
                    overtimePolicy: nextSt.defaultOvertimePolicy,
                  });
                }}
                className="lotus-input mt-1"
              >
                {US_STATES.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="job-ot" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Overtime rule
              </label>
              <select
                id="job-ot"
                value={editingJob.overtimePolicy}
                onChange={(e) =>
                  setEditingJob({ ...editingJob, overtimePolicy: e.target.value as OvertimePolicy })
                }
                className="lotus-input mt-1"
              >
                <option value="flsa_40">FLSA Weekly (&gt;40h/wk at 1.5× weighted rate)</option>
                <option value="healthcare_8_80">Hospital 8-and-80 (FLSA § 7(j): &gt;8h/day &amp; &gt;80h/14d)</option>
                <option value="california_daily">California Daily (&gt;8h 1.5×, &gt;12h 2.0×, &gt;40h/wk)</option>
                <option value="none">No overtime (exempt / contractor)</option>
              </select>
            </div>

            <div>
              <label htmlFor="job-cadence" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Pay period cadence
              </label>
              <select
                id="job-cadence"
                value={editingJob.payPeriodCadence}
                onChange={(e) =>
                  setEditingJob({
                    ...editingJob,
                    payPeriodCadence: e.target.value as PayPeriodCadence,
                  })
                }
                className="lotus-input mt-1"
              >
                <option value="weekly">Weekly</option>
                <option value="biweekly">Biweekly (every 2 weeks)</option>
                <option value="semimonthly">Semi-monthly (1–15 &amp; 16–end)</option>
                <option value="monthly">Monthly</option>
              </select>
            </div>

            <div>
              <label htmlFor="job-payday-offset" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Days after period end until payday (0–31)
              </label>
              <input
                id="job-payday-offset"
                type="text"
                inputMode="numeric"
                value={paydayOffsetText}
                onChange={(e) => {
                  const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
                  if (digits === '') setPaydayOffsetText('');
                  else setPaydayOffsetText(String(Math.min(31, Number(digits))));
                }}
                onBlur={() => setPaydayOffsetText(String(Math.min(31, Number(paydayOffsetText || '0'))))}
                className="lotus-input mt-1"
              />
            </div>

            {showAnchor && (
              <div>
                <label htmlFor="job-anchor-date" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                  Pay-period anchor start date
                </label>
                <input
                  id="job-anchor-date"
                  type="date"
                  min="1900-01-01"
                  max="2200-12-31"
                  value={editingJob.payPeriodAnchorDate}
                  onChange={(e) =>
                    setEditingJob({ ...editingJob, payPeriodAnchorDate: e.target.value })
                  }
                  className="lotus-input mt-1"
                />
              </div>
            )}

            <div>
              <label htmlFor="job-workweek-start" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Overtime workweek starts on
              </label>
              <select
                id="job-workweek-start"
                value={editingJob.workweekStartDay}
                onChange={(e) =>
                  setEditingJob({ ...editingJob, workweekStartDay: Number(e.target.value) })
                }
                className="lotus-input mt-1"
              >
                {DAY_LABELS.map((dayName, idx) => (
                  <option key={dayName} value={idx}>
                    {dayName} (00:00)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="job-break-policy" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                How unpaid breaks reduce differential windows
              </label>
              <select
                id="job-break-policy"
                value={editingJob.breakWindowPolicy}
                onChange={(e) =>
                  setEditingJob({
                    ...editingJob,
                    breakWindowPolicy: e.target.value as BreakWindowPolicy,
                  })
                }
                className="lotus-input mt-1"
              >
                <option value="non_window_first">Non-differential hours first (standard)</option>
                <option value="midpoint">Midpoint of shift</option>
                <option value="proportional">Proportional across shift</option>
              </select>
            </div>

            <div className="min-w-0">
              <label htmlFor="job-emp-group" className="block text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
                Overtime employer grouping
              </label>
              {(() => {
                const matchedOther = otherEmployers.find(
                  (o) => o.employerGroupId === editingJob.employerGroupId
                );
                const uniqueOtherGroups = new Map<string, Job>();
                for (const o of otherEmployers) {
                  if (!uniqueOtherGroups.has(o.employerGroupId)) {
                    uniqueOtherGroups.set(o.employerGroupId, o);
                  }
                }
                const separateValue = uniqueOtherGroups.has('__SEPARATE__') ? '' : '__SEPARATE__';
                const selectVal = matchedOther ? matchedOther.employerGroupId : separateValue;
                return (
                  <select
                    id="job-emp-group"
                    data-testid="job-employer-group-select"
                    value={selectVal}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEditingJob({ ...editingJob, employerGroupId: val === separateValue ? makeId('emp') : val });
                    }}
                    className="lotus-input mt-1"
                  >
                    <option value={separateValue}>
                      Separate employer (never pools OT with other jobs)
                    </option>
                    {[...uniqueOtherGroups.entries()].map(([grpId, other]) => (
                      <option key={grpId} value={grpId}>
                        Same employer as {other.name}{other.archived ? ' (archived)' : ''} (pooled overtime)
                      </option>
                    ))}
                  </select>
                );
              })()}
            </div>
          </div>

          <p
            className="rounded-xl p-3 text-xs leading-relaxed"
            style={{
              backgroundColor: 'var(--lotus-surface-muted)',
              color: 'var(--lotus-ink-muted)',
            }}
          >
            <strong style={{ color: 'var(--lotus-ink)' }}>{stateInfo.name} pay note:</strong>{' '}
            {stateInfo.overtimeNote}
          </p>
        </section>

        {/* Pay Rules Builder (Night, Weekend Sat/Sun, Weekend Fri 19–Mon 07, Charge, Flip, Holiday) */}
        <section className="lotus-card space-y-4 p-5">
          <div>
            <h3 className="font-display text-base font-bold">
              Pay rules &amp; differentials ({editingJob.payRules.length})
            </h3>
            <p className="text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
              Add Night, Weekend (including Fri 19:00–Mon 07:00 spans), Charge, Flip (+$/hr or 1.5×
              base), or Holiday rules.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => prefillRulePreset('night')} className="lotus-btn-secondary px-3 py-2 text-xs">
              + Night diff
            </button>
            <button type="button" onClick={() => prefillRulePreset('weekend')} className="lotus-btn-secondary px-3 py-2 text-xs">
              + Weekend (Sat/Sun)
            </button>
            <button
              type="button"
              onClick={() => prefillRulePreset('weekend_fri_mon')}
              data-testid="preset-weekend-frimon-btn"
              className="lotus-btn-secondary px-3 py-2 text-xs"
            >
              + Weekend (Fri 19–Mon 07)
            </button>
            <button type="button" onClick={() => prefillRulePreset('charge')} className="lotus-btn-secondary px-3 py-2 text-xs">
              + Charge RN
            </button>
            <button
              type="button"
              onClick={() => prefillRulePreset('flip_hourly')}
              data-testid="preset-flip-hourly-btn"
              className="lotus-btn-secondary px-3 py-2 text-xs"
            >
              + Flip (+$/hr)
            </button>
            <button
              type="button"
              onClick={() => prefillRulePreset('flip_mult')}
              data-testid="preset-flip-mult-btn"
              className="lotus-btn-secondary px-3 py-2 text-xs"
            >
              + Flip (1.5× base)
            </button>
            <button type="button" onClick={() => prefillRulePreset('holiday')} className="lotus-btn-secondary px-3 py-2 text-xs">
              + Holiday
            </button>
          </div>

          {/* Active Rules List with In-Place Edit & Full Metadata (S3-W1) */}
          {editingJob.payRules.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
              No extra pay rules yet. Base hourly rate applies automatically.
            </p>
          ) : (
            <div className="space-y-2">
              {editingJob.payRules.map((rule) => (
                <div
                  key={rule.id}
                  className="flex items-center justify-between gap-3 rounded-2xl border p-3.5 text-xs"
                  style={{ borderColor: 'var(--lotus-border)' }}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-bold">{rule.name}</p>
                    <p className="mt-0.5 leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
                      {describeRule(rule)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openRuleForEdit(rule)}
                      aria-label={`Edit rule ${rule.name}`}
                      className="lotus-btn-secondary touch-target px-2.5"
                    >
                      <Edit3 className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingJob({
                          ...editingJob,
                          payRules: editingJob.payRules.filter((r) => r.id !== rule.id),
                        });
                        if (editingRuleId === rule.id) {
                          setShowRuleForm(false);
                          setEditingRuleId(null);
                        }
                      }}
                      aria-label={`Remove rule ${rule.name}`}
                      className="lotus-btn-secondary touch-target px-2.5"
                      style={{ color: 'var(--lotus-danger)' }}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Add / Edit Rule Drawer */}
          {showRuleForm && (
            <div
              className="lotus-card-muted space-y-3 p-4 text-xs"
              data-testid="rule-builder-panel"
            >
              <p className="font-display text-sm font-bold">
                {editingRuleId ? 'Edit pay rule' : 'Configure new pay rule'}
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <label htmlFor="rule-name" className="block font-semibold">
                    Rule name
                  </label>
                  <input
                    id="rule-name"
                    type="text"
                    maxLength={80}
                    value={ruleName}
                    onChange={(e) => setRuleName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        commitRuleToDraft();
                      }
                    }}
                    className="lotus-input mt-1"
                  />
                </div>
                <div className="min-w-0">
                  <label htmlFor="rule-kind" className="block font-semibold">
                    Rule type
                  </label>
                  <select
                    id="rule-kind"
                    value={ruleKind}
                    onChange={(e) => setRuleKind(e.target.value as PayRuleKind)}
                    className="lotus-input mt-1"
                  >
                    <option value="time_window">Time / Day window (Night, Weekend)</option>
                    <option value="tag_hourly">Tagged shift +$/hr (Charge, Flip +$20/hr)</option>
                    <option value="tag_multiplier">Tagged shift multiple of base (Flip 1.5× base)</option>
                    <option value="flat_shift">Tagged shift flat bonus ($/shift)</option>
                    <option value="holiday_date">Holiday dates</option>
                  </select>
                </div>

                {(ruleKind === 'tag_hourly' || ruleKind === 'tag_multiplier' || ruleKind === 'flat_shift') && (
                  <div className="min-w-0">
                    <label htmlFor="rule-tag" className="block font-semibold">
                      Matches shift tag
                    </label>
                    <input
                      id="rule-tag"
                      type="text"
                      maxLength={60}
                      value={ruleTagKey}
                      onChange={(e) => setRuleTagKey(e.target.value)}
                      placeholder="flip, charge, preceptor..."
                      className="lotus-input mt-1"
                    />
                  </div>
                )}

                {ruleKind === 'holiday_date' && (
                  <div className="min-w-0">
                    <label htmlFor="rule-hmode" className="block font-semibold">
                      Holiday pay method
                    </label>
                    <select
                      id="rule-hmode"
                      value={ruleHolidayMode}
                      onChange={(e) => setRuleHolidayMode(e.target.value as 'multiplier' | 'hourly')}
                      className="lotus-input mt-1"
                    >
                      <option value="multiplier">Multiple of base (e.g. 1.5×)</option>
                      <option value="hourly">Extra hourly (+$/hr)</option>
                    </select>
                  </div>
                )}

                {(ruleKind === 'time_window' ||
                  ruleKind === 'tag_hourly' ||
                  (ruleKind === 'holiday_date' && ruleHolidayMode === 'hourly')) && (
                  <div className="min-w-0">
                    <label htmlFor="rule-rate" className="block font-semibold">
                      Extra hourly amount (+$/hr)
                    </label>
                    <input
                      id="rule-rate"
                      type="text"
                      inputMode="decimal"
                      value={ruleRateStr}
                      onChange={(e) => setRuleRateStr(e.target.value)}
                      className="lotus-input mt-1"
                    />
                  </div>
                )}

                {(ruleKind === 'tag_multiplier' ||
                  (ruleKind === 'holiday_date' && ruleHolidayMode === 'multiplier')) && (
                  <div className="min-w-0">
                    <label htmlFor="rule-mult" className="block font-semibold">
                      Total base multiplier (e.g. 1.5 for 1.5× base)
                    </label>
                    <input
                      id="rule-mult"
                      type="text"
                      inputMode="decimal"
                      value={ruleMultStr}
                      onChange={(e) => setRuleMultStr(e.target.value)}
                      className="lotus-input mt-1"
                    />
                  </div>
                )}

                {ruleKind === 'flat_shift' && (
                  <div className="min-w-0">
                    <label htmlFor="rule-flat" className="block font-semibold">
                      Flat bonus per shift ($)
                    </label>
                    <input
                      id="rule-flat"
                      type="text"
                      inputMode="decimal"
                      value={ruleFlatStr}
                      onChange={(e) => setRuleFlatStr(e.target.value)}
                      className="lotus-input mt-1"
                    />
                  </div>
                )}

                {ruleKind === 'time_window' && (
                  <>
                    <div className="sm:col-span-2">
                      <label className="inline-flex min-h-[44px] items-center gap-2 py-1 font-semibold">
                        <input
                          type="checkbox"
                          checked={ruleUseWeeklySpan}
                          onChange={(e) => setRuleUseWeeklySpan(e.target.checked)}
                          className="h-5 w-5"
                        />
                        Continuous multi-day span (e.g., Fri 19:00 → Mon 07:00)
                      </label>
                    </div>

                    {ruleUseWeeklySpan ? (
                      <>
                        <div className="min-w-0">
                          <label htmlFor="rule-span-start-day" className="block font-semibold">
                            Starts on day
                          </label>
                          <select
                            id="rule-span-start-day"
                            value={ruleSpanStartDay}
                            onChange={(e) => setRuleSpanStartDay(Number(e.target.value))}
                            className="lotus-input mt-1"
                          >
                            {DAY_LABELS.map((d, i) => (
                              <option key={d} value={i}>
                                {d}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="min-w-0">
                          <label htmlFor="rule-span-end-day" className="block font-semibold">
                            Ends on day
                          </label>
                          <select
                            id="rule-span-end-day"
                            value={ruleSpanEndDay}
                            onChange={(e) => setRuleSpanEndDay(Number(e.target.value))}
                            className="lotus-input mt-1"
                          >
                            {DAY_LABELS.map((d, i) => (
                              <option key={d} value={i}>
                                {d}
                              </option>
                            ))}
                          </select>
                        </div>
                      </>
                    ) : (
                      <fieldset className="sm:col-span-2">
                        <legend className="font-semibold">Days of week</legend>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {DAY_LABELS.map((lbl, dow) => {
                            const on = ruleDays.includes(dow);
                            return (
                              <button
                                key={lbl}
                                type="button"
                                aria-pressed={on}
                                onClick={() =>
                                  setRuleDays((prev) =>
                                    prev.includes(dow)
                                      ? prev.filter((d) => d !== dow)
                                      : [...prev, dow].sort()
                                  )
                                }
                                className="touch-target rounded-lg border px-2.5 py-1 text-xs font-semibold"
                                style={{
                                  borderColor: on ? 'var(--lotus-primary)' : 'var(--lotus-control-border)',
                                  backgroundColor: on ? 'var(--lotus-primary)' : 'var(--lotus-surface)',
                                  color: on ? 'var(--lotus-on-primary)' : 'var(--lotus-ink)',
                                }}
                              >
                                {lbl}
                              </button>
                            );
                          })}
                        </div>
                      </fieldset>
                    )}

                    <div className="min-w-0">
                      <label htmlFor="rule-start" className="block font-semibold">
                        Window start (24h HH:MM)
                      </label>
                      <input
                        id="rule-start"
                        type="text"
                        value={ruleStartTime}
                        onChange={(e) => setRuleStartTime(e.target.value)}
                        className="lotus-input mt-1"
                      />
                    </div>
                    <div className="min-w-0">
                      <label htmlFor="rule-end" className="block font-semibold">
                        Window end (24h HH:MM, or 24:00)
                      </label>
                      <input
                        id="rule-end"
                        type="text"
                        value={ruleEndTime}
                        onChange={(e) => setRuleEndTime(e.target.value)}
                        className="lotus-input mt-1"
                      />
                    </div>
                    <div className="min-w-0">
                      <label htmlFor="rule-wmode" className="block font-semibold">
                        Window overlap rule
                      </label>
                      <select
                        id="rule-wmode"
                        value={ruleWindowMode}
                        onChange={(e) =>
                          setRuleWindowMode(e.target.value as 'exact_overlap' | 'majority_shift')
                        }
                        className="lotus-input mt-1"
                      >
                        <option value="exact_overlap">Exact hours inside window</option>
                        <option value="majority_shift">Majority of shift (&gt;=50% gets whole shift)</option>
                      </select>
                    </div>
                  </>
                )}

                {ruleKind === 'holiday_date' && (
                  <div className="min-w-0 sm:col-span-2">
                    <label htmlFor="rule-hdates" className="block font-semibold">
                      Holiday dates (comma-separated YYYY-MM-DD)
                    </label>
                    <input
                      id="rule-hdates"
                      type="text"
                      value={ruleHolidayDates}
                      onChange={(e) => setRuleHolidayDates(e.target.value)}
                      className="lotus-input mt-1"
                    />
                  </div>
                )}

                <div className="min-w-0 sm:col-span-2">
                  <label htmlFor="rule-source-note" className="block font-semibold">
                    Handbook / rule note (optional)
                  </label>
                  <input
                    id="rule-source-note"
                    type="text"
                    maxLength={200}
                    value={ruleSourceNote}
                    onChange={(e) => setRuleSourceNote(e.target.value)}
                    placeholder="e.g., RN Handbook p. 14 — weekends Fri 7p–Mon 7a"
                    className="lotus-input mt-1"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="inline-flex min-h-[44px] items-center gap-2 py-1 font-medium">
                  <input
                    type="checkbox"
                    checked={ruleIncludeReg}
                    onChange={(e) => setRuleIncludeReg(e.target.checked)}
                    className="h-5 w-5"
                  />
                  Include in FLSA overtime regular rate
                </label>
                <select
                  aria-label="Stacking mode"
                  value={ruleStacking}
                  onChange={(e) =>
                    setRuleStacking(e.target.value as 'stack' | 'replace_lower_in_group')
                  }
                  className="lotus-input w-auto"
                >
                  <option value="stack">Stacks with other rules</option>
                  <option value="replace_lower_in_group">Highest wins in group</option>
                </select>
                {ruleStacking === 'replace_lower_in_group' && (
                  <input
                    type="text"
                    maxLength={60}
                    aria-label="Exclusion group name"
                    value={ruleExclGroup}
                    onChange={(e) => setRuleExclGroup(e.target.value)}
                    placeholder="Group name (e.g., premium)"
                    className="lotus-input w-48"
                  />
                )}
              </div>

              {ruleError && (
                <p role="alert" className="text-xs font-semibold" style={{ color: 'var(--lotus-danger)' }}>
                  {ruleError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowRuleForm(false);
                    setEditingRuleId(null);
                    setRuleError('');
                  }}
                  className="lotus-btn-secondary px-3 py-2 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={commitRuleToDraft}
                  data-testid="confirm-add-rule-btn"
                  className="lotus-btn-primary px-4 py-2 text-xs"
                >
                  {editingRuleId ? 'Update rule' : 'Add rule to job'}
                </button>
              </div>
            </div>
          )}
        </section>

        {formError && (
          <p role="alert" className="text-xs font-semibold" style={{ color: 'var(--lotus-danger)' }}>
            {formError}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => setEditingJob(null)}
            className="lotus-btn-secondary px-5 py-2.5 text-sm"
          >
            Cancel
          </button>
          <button
            type="submit"
            data-testid="save-job-btn"
            className="lotus-btn-primary px-6 py-2.5 text-sm"
          >
            Save Job &amp; Rules
          </button>
        </div>
      </form>
    );
  }

  const poolConflicts = overtimePoolConflicts(jobs);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-bold">Jobs &amp; Pay Rules</h2>
          <p className="text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
            Each employer keeps its own base rate, differentials, flip rules, and overtime boundary.
          </p>
        </div>
        <button
          type="button"
          onClick={() => openEditor(createBlankJob(defaultState, jobs.length))}
          data-testid="add-job-btn"
          className="lotus-btn-primary inline-flex items-center gap-2 px-4 py-2.5 text-sm"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add Job
        </button>
      </div>

      {activeJobs.length === 0 ? (
        <div className="lotus-card p-6 text-center">
          <p className="text-sm font-medium">No active jobs yet.</p>
          <p className="mt-1 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
            Tap &ldquo;Add Job&rdquo; above to enter your hospital, clinic, or agency base rate and
            pay rules.
          </p>
        </div>
      ) : (
        <div className="grid gap-3">
          {activeJobs.map((job) => {
            const latestBase = getBaseRateForDate(job, '2200-12-31');
            return (
              <article key={job.id} className="lotus-card min-w-0 p-5" data-testid={`jobs-list-${job.id}`}>
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span
                      className="mt-1.5 h-4 w-4 shrink-0 rounded-full"
                      style={{ backgroundColor: job.colorHex }}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <h3 className="font-display break-words [overflow-wrap:anywhere] text-lg font-bold">
                        {job.name}
                      </h3>
                      <p
                        className="break-words [overflow-wrap:anywhere] text-xs"
                        style={{ color: 'var(--lotus-ink-muted)' }}
                      >
                        <Building2 className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
                        {job.employer} · {job.role} · {job.state}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <p className="font-display tabular-nums text-lg font-bold">
                      {formatCents(latestBase)}/hr
                    </p>
                    <p className="text-xs capitalize" style={{ color: 'var(--lotus-ink-muted)' }}>
                      {job.payPeriodCadence} · {OT_LABELS[job.overtimePolicy]}
                    </p>
                  </div>
                </div>

                {poolConflicts.has(job.employerGroupId) && (
                  <p className="mt-2 break-words [overflow-wrap:anywhere] text-sm font-semibold">
                    {poolConflicts.get(job.employerGroupId)}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {job.payRules.length === 0 ? (
                    <span className="text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
                      Base rate only (no differential or flip rules set yet)
                    </span>
                  ) : (
                    job.payRules.map((r) => (
                      <span
                        key={r.id}
                        className="inline-flex max-w-full items-center gap-1 break-words [overflow-wrap:anywhere] rounded-full px-2.5 py-1 text-xs font-medium"
                        style={{
                          backgroundColor: 'var(--lotus-surface-muted)',
                          color: 'var(--lotus-ink)',
                        }}
                      >
                        <ShieldCheck
                          className="h-3 w-3 shrink-0"
                          style={{ color: 'var(--lotus-secondary)' }}
                          aria-hidden="true"
                        />
                        {r.name}
                      </span>
                    ))
                  )}
                </div>

                <div
                  className="mt-4 flex flex-wrap justify-end gap-2 border-t pt-3"
                  style={{ borderColor: 'var(--lotus-border)' }}
                >
                  <button
                    type="button"
                    onClick={() => onToggleArchiveJob(job.id)}
                    className="lotus-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
                  >
                    <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                    Archive
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditor(job)}
                    data-testid={`edit-job-btn-${job.id}`}
                    className="lotus-btn-primary px-4 py-2 text-xs"
                  >
                    Edit Job &amp; Rules
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {archivedJobs.length > 0 && (
        <section className="space-y-2 pt-2">
          <h3 className="text-xs font-bold uppercase tracking-wide" style={{ color: 'var(--lotus-ink-muted)' }}>
            Archived jobs ({archivedJobs.length}) — historical pay preserved
          </h3>
          {archivedJobs.map((job) => (
            <div
              key={job.id}
              className="lotus-card-muted flex flex-wrap items-center justify-between gap-2 p-3.5 text-xs"
            >
              <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
                <strong>{job.name}</strong> · {job.employer}
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  className="lotus-btn-secondary px-3 py-1.5 text-xs"
                  aria-label={`Edit archived ${job.name}`}
                  onClick={() => openEditor(job)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => onToggleArchiveJob(job.id)}
                  className="lotus-btn-secondary px-3 py-1.5 text-xs"
                >
                  Restore
                </button>
              </div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
};
