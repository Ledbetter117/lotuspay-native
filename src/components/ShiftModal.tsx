import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, CalendarCheck, Moon, Plus, X } from 'lucide-react';
import {
  calculateShift,
  FORBIDDEN_PROTO_KEYS,
  formatCents,
  formatMinutesOfDay,
  formatMinutesAsHours,
  makeId,
  normalizeTagKey,
  parseDateYmd,
  parseHoursToMinutes,
  parseTimeToMinutes,
  validateTimedBreaks,
  type Job,
  type Shift,
  type ShiftStatus,
  type ShiftTag,
} from '../engine';
import { useDialogFocusTrap } from './useDialogFocusTrap';

interface ShiftModalProps {
  jobs: Job[];
  initialShift?: Shift | null;
  mode: 'create' | 'edit' | 'duplicate';
  defaultDate: string;
  onSave: (shift: Shift) => void;
  onClose: () => void;
}

const PRESET_TEMPLATES = [
  { label: '12h Day (30m)', start: '07:00', end: '19:30', brk: 30 },
  { label: '12h Night (30m)', start: '19:00', end: '07:30', brk: 30 },
  { label: '12h Day (0m)', start: '07:00', end: '19:00', brk: 0 },
  { label: '12h Night (0m)', start: '19:00', end: '07:00', brk: 0 },
  { label: '8h Day (30m)', start: '08:00', end: '16:30', brk: 30 },
];

const FALLBACK_QUICK_TAGS = [
  { tagKey: 'charge', label: 'Charge', hint: '' },
  { tagKey: 'flip', label: 'Flip', hint: '' },
  { tagKey: 'preceptor', label: 'Preceptor', hint: '' },
];

function normalizeHhmm(raw: string): string {
  const m = /^(\d{2}:\d{2})/.exec(raw.trim());
  return m ? m[1]! : raw.trim();
}

export const ShiftModal: React.FC<ShiftModalProps> = ({
  jobs,
  initialShift,
  mode,
  defaultDate,
  onSave,
  onClose,
}) => {
  // Include archived job only when editing an existing shift from that archived job
  const selectableJobs = useMemo(
    () => jobs.filter((j) => !j.archived || j.id === initialShift?.jobId),
    [jobs, initialShift?.jobId]
  );

  const [jobId, setJobId] = useState(initialShift?.jobId ?? selectableJobs[0]?.id ?? '');
  const [date, setDate] = useState(initialShift?.date ?? defaultDate);
  const [startTime, setStartTime] = useState(initialShift?.startTime ?? '07:00');
  const [endTime, setEndTime] = useState(initialShift?.endTime ?? '19:00');
  const [breakText, setBreakText] = useState<string>(String(initialShift?.unpaidBreakMinutes ?? 0));
  const [breakRows, setBreakRows] = useState(() => (initialShift?.timedBreaks ?? []).map(b => ({
    offset: String(b.offsetMinutes), duration: String(b.minutes),
  })));
  const [status, setStatus] = useState<ShiftStatus>(initialShift?.status ?? 'worked');
  const [dstAdjustmentMinutes, setDstAdjustmentMinutes] = useState<number>(
    initialShift?.dstAdjustmentMinutes ?? 0
  );
  const [notes, setNotes] = useState(initialShift?.notes ?? '');

  // Null-prototype map avoids Object.prototype collisions on custom tag names like "__proto__" (RED-03)!
  const [selectedTags, setSelectedTags] = useState<
    Array<{ key: string; label: string; hoursText: string }>
  >(() => {
    if (!initialShift) return [];
    const seen = new Set<string>();
    const out: Array<{ key: string; label: string; hoursText: string }> = [];
    for (const t of initialShift.tags) {
      const key = normalizeTagKey(t.tagKey);
      if (!key || seen.has(key) || FORBIDDEN_PROTO_KEYS.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        label: t.label,
        hoursText: t.minutes !== undefined ? formatMinutesAsHours(BigInt(t.minutes)) : '',
      });
    }
    return out;
  });

  const [customTagInput, setCustomTagInput] = useState('');
  const [error, setError] = useState('');

  const dialogRef = useRef<HTMLFormElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  useDialogFocusTrap(dialogRef, closeBtnRef, onClose);

  const selectedJob = selectableJobs.find((j) => j.id === jobId) ?? selectableJobs[0];

  const cleanStart = normalizeHhmm(startTime);
  const cleanEnd = normalizeHhmm(endTime);
  const isIdentical24h = Boolean(cleanStart && cleanEnd && cleanStart === cleanEnd);
  const isOvernight = Boolean(cleanStart && cleanEnd && cleanEnd < cleanStart);

  // Dynamically derive job-aware quick-tag pills so nurses see their job's configured tags + rates (S3-W3)
  const quickTagOptions = useMemo(() => {
    const out: Array<{ tagKey: string; label: string; hint: string }> = [];
    const seen = new Set<string>();
    if (selectedJob) {
      for (const r of selectedJob.payRules) {
        if (
          (r.kind === 'tag_hourly' || r.kind === 'tag_multiplier' || r.kind === 'flat_shift') &&
          r.tagKey
        ) {
          const k = normalizeTagKey(r.tagKey);
          if (!k || seen.has(k)) continue;
          seen.add(k);
          const hint =
            r.kind === 'tag_hourly' && r.rateCentsPerHour !== undefined
              ? `+${formatCents(r.rateCentsPerHour)}/hr`
              : r.kind === 'tag_multiplier' && r.multiplierBps !== undefined
                ? `${Number(r.multiplierBps) / 10000}×`
                : r.kind === 'flat_shift' && r.flatCents !== undefined
                  ? `+${formatCents(r.flatCents)}`
                  : '';
          out.push({ tagKey: k, label: r.name.split(' (')[0] || k, hint });
        }
      }
    }
    for (const fb of FALLBACK_QUICK_TAGS) {
      if (!seen.has(fb.tagKey)) {
        seen.add(fb.tagKey);
        out.push(fb);
      }
    }
    return out;
  }, [selectedJob]);

  const matchingHolidayRule = useMemo(() => {
    if (!selectedJob || !date) return null;
    return (
      selectedJob.payRules.find(
        (r) => r.kind === 'holiday_date' && r.holidayDates?.includes(date)
      ) ?? null
    );
  }, [selectedJob, date]);

  const parsedBreakMinutes = useMemo(() => {
    const trimmed = breakText.trim();
    if (trimmed === '') return 0;
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return 0;
    return Math.min(480, Math.max(0, Math.round(n)));
  }, [breakText]);

  const timedBreaks = useMemo(() => breakRows.length ? breakRows.map(row => ({
    offsetMinutes: row.offset === '' ? NaN : Number(row.offset),
    minutes: row.duration === '' ? NaN : Number(row.duration),
  })) : undefined, [breakRows]);
  const startMinute = /^([01]\d|2[0-3]):[0-5]\d$/.test(cleanStart) ? parseTimeToMinutes(cleanStart) : 0;
  const setBreakRow = (index: number, field: 'offset' | 'duration', value: string) =>
    setBreakRows(rows => rows.map((row, n) => n === index ? { ...row, [field]: value } : row));

  const builtTags: ShiftTag[] = useMemo(() => {
    return selectedTags.map((t) => {
      let mins: number | undefined;
      if (t.hoursText.trim() !== '') {
        try {
          const parsed = Number(parseHoursToMinutes(t.hoursText.trim()));
          mins = Math.min(1440, Math.max(0, Math.round(parsed)));
        } catch {
          mins = undefined;
        }
      }
      return { tagKey: t.key, label: t.label, minutes: mins };
    });
  }, [selectedTags]);

  // Exclude `notes` from livePreview deps so typing notes never re-runs minute simulation (S2-GREEN #17)
  const previewShift: Shift = useMemo(
    () => ({
      id: mode === 'edit' && initialShift ? initialShift.id : 'preview',
      jobId: selectedJob?.id ?? jobId,
      date,
      startTime: cleanStart,
      endTime: cleanEnd,
      unpaidBreakMinutes: parsedBreakMinutes,
      timedBreaks,
      tags: builtTags,
      status,
      dstAdjustmentMinutes: dstAdjustmentMinutes === 0 ? undefined : dstAdjustmentMinutes,
    }),
    [
      mode,
      initialShift,
      selectedJob?.id,
      jobId,
      date,
      cleanStart,
      cleanEnd,
      parsedBreakMinutes,
      timedBreaks,
      builtTags,
      status,
      dstAdjustmentMinutes,
    ]
  );

  const livePreview = useMemo(() => {
    if (!selectedJob) return null;
    try {
      return calculateShift(previewShift, selectedJob);
    } catch {
      return null;
    }
  }, [previewShift, selectedJob]);

  const toggleTag = (tagKey: string, label: string) => {
    const key = normalizeTagKey(tagKey);
    if (!key || FORBIDDEN_PROTO_KEYS.has(key)) return;
    setSelectedTags((prev) => {
      if (prev.some((t) => t.key === key)) {
        return prev.filter((t) => t.key !== key);
      }
      if (prev.length >= 20) return prev;
      return [...prev, { key, label: label.slice(0, 60), hoursText: '' }];
    });
  };

  const addCustomTag = (): boolean => {
    const clean = customTagInput.trim().slice(0, 60);
    if (!clean) return false;
    const key = normalizeTagKey(clean);
    if (!key || FORBIDDEN_PROTO_KEYS.has(key)) {
      setError(`"${clean}" is a reserved keyword — choose another tag name.`);
      return false;
    }
    setSelectedTags((prev) => {
      if (prev.some((t) => t.key === key)) return prev;
      if (prev.length >= 20) return prev;
      return [...prev, { key, label: clean, hoursText: '' }];
    });
    setCustomTagInput('');
    setError('');
    return true;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedJob) {
      setError('Please select a job.');
      return;
    }
    try {
      parseDateYmd(date);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Please pick a valid calendar date.');
      return;
    }
    try {
      parseTimeToMinutes(cleanStart, false);
      parseTimeToMinutes(cleanEnd, true);
    } catch {
      setError('Please enter valid shift start and end times (HH:MM).');
      return;
    }

    const timingError = validateTimedBreaks(previewShift);
    if (timingError) {
      setError(timingError);
      return;
    }
    // Auto-include any pending custom tag typed without clicking '+' (CS-08 & S3-W2)
    let finalTagList = [...selectedTags];
    if (customTagInput.trim() !== '') {
      const clean = customTagInput.trim().slice(0, 60);
      const key = normalizeTagKey(clean);
      if (FORBIDDEN_PROTO_KEYS.has(key)) {
        setError(`"${clean}" is a reserved keyword — choose another tag name.`);
        return;
      }
      if (key && !finalTagList.some((t) => t.key === key) && finalTagList.length < 20) {
        finalTagList.push({ key, label: clean, hoursText: '' });
      }
    }

    const finalTags: ShiftTag[] = [];
    for (const t of finalTagList) {
      let mins: number | undefined;
      if (t.hoursText.trim() !== '') {
        try {
          const m = parseHoursToMinutes(t.hoursText.trim());
          if (m > 1440n) {
            setError(`Hours for "${t.label}" cannot exceed 24 hours.`);
            return;
          }
          mins = Number(m);
        } catch {
          setError(`Invalid hours for tag "${t.label}". Enter a number like 4 or 4.5.`);
          return;
        }
      }
      finalTags.push({ tagKey: t.key, label: t.label, minutes: mins });
    }

    setError('');
    onSave({
      id: mode === 'edit' && initialShift ? initialShift.id : makeId('shift'),
      jobId: selectedJob.id,
      date,
      startTime: cleanStart,
      endTime: cleanEnd,
      unpaidBreakMinutes: parsedBreakMinutes,
      timedBreaks,
      tags: finalTags,
      status,
      dstAdjustmentMinutes: dstAdjustmentMinutes === 0 ? undefined : dstAdjustmentMinutes,
      notes: notes.trim().slice(0, 300) || undefined,
    });
  };

  const titleText =
    mode === 'edit' ? 'Edit Shift' : mode === 'duplicate' ? 'Duplicate Shift' : 'Log a Shift';
  const submitText =
    mode === 'edit' ? 'Save Changes' : mode === 'duplicate' ? 'Save Copy' : 'Save Shift';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-xs sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shift-modal-title"
      data-testid="shift-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        ref={dialogRef}
        onSubmit={handleSubmit}
        className="lotus-card max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-b-none p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:rounded-3xl sm:p-6"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="shift-modal-title" className="font-display text-xl font-bold">
            {titleText}
          </h2>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close shift editor"
            className="lotus-btn-secondary touch-target inline-flex items-center justify-center px-2.5"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* 1. Job Chips */}
        <fieldset className="mt-4">
          <legend className="text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
            Employer / Job
          </legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {selectableJobs.map((j) => {
              const active = j.id === (selectedJob?.id ?? jobId);
              return (
                <button
                  key={j.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setJobId(j.id)}
                  data-testid={`shift-job-chip-${j.id}`}
                  className="touch-target inline-flex max-w-full items-center gap-2 break-words [overflow-wrap:anywhere] rounded-full border px-3.5 py-2 text-left text-xs font-semibold transition"
                  style={{
                    borderColor: active ? j.colorHex : 'var(--lotus-control-border)',
                    backgroundColor: active ? `${j.colorHex}1F` : 'var(--lotus-surface)',
                    color: 'var(--lotus-ink)',
                  }}
                >
                  <span
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ backgroundColor: j.colorHex }}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 break-words [overflow-wrap:anywhere]">{j.name}</span>
                </button>
              );
            })}
          </div>
          {selectedJob && selectedJob.payRules.length > 0 && (
            <p className="mt-2 break-words [overflow-wrap:anywhere] text-[11px]" style={{ color: 'var(--lotus-ink-muted)' }}>
              Active rules on {selectedJob.name}:{' '}
              <strong>{selectedJob.payRules.map((r) => r.name).join(' · ')}</strong>
            </p>
          )}
        </fieldset>

        {/* 2. Quick Shift Presets */}
        <fieldset className="mt-4">
          <legend className="text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
            Quick shift preset
          </legend>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {PRESET_TEMPLATES.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setStartTime(p.start);
                  setEndTime(p.end);
                  setBreakText(String(p.brk));
                  setBreakRows([]);
                }}
                className="lotus-btn-secondary px-3 py-1.5 text-xs"
              >
                {p.label}
              </button>
            ))}
          </div>
        </fieldset>

        {/* 3. Date & Times */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label
              htmlFor="shift-date"
              className="block text-xs font-semibold"
              style={{ color: 'var(--lotus-ink-muted)' }}
            >
              Start date
            </label>
            <input
              id="shift-date"
              type="date"
              min="1900-01-01"
              max="2200-12-31"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="lotus-input mt-1"
              required
            />
          </div>
          <div>
            <label
              htmlFor="shift-start"
              className="block text-xs font-semibold"
              style={{ color: 'var(--lotus-ink-muted)' }}
            >
              Start time
            </label>
            <input
              id="shift-start"
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="lotus-input mt-1"
              required
            />
          </div>
          <div>
            <label
              htmlFor="shift-end"
              className="block text-xs font-semibold"
              style={{ color: 'var(--lotus-ink-muted)' }}
            >
              End time
            </label>
            <input
              id="shift-end"
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="lotus-input mt-1"
              required
            />
          </div>
        </div>

        {/* Distinct 24-hour warning vs normal overnight badge (TKT-008) */}
        {isIdentical24h && (
          <p
            role="alert"
            data-testid="shift-24h-warning"
            className="mt-2 flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold"
            style={{
              backgroundColor: 'var(--lotus-warning-bg)',
              borderColor: 'var(--lotus-warning-border)',
              color: 'var(--lotus-warning-ink)',
            }}
          >
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            Start and end time are identical — this calculates as a full 24-hour shift. Confirm if
            intentional.
          </p>
        )}

        {isOvernight && (
          <p
            className="mt-2 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold"
            style={{
              backgroundColor: 'var(--lotus-surface-muted)',
              color: 'var(--lotus-primary)',
            }}
          >
            <Moon className="h-3.5 w-3.5" aria-hidden="true" />
            Overnight shift — automatically continues into next morning
          </p>
        )}

        {matchingHolidayRule && (
          <p
            className="mt-2 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold"
            style={{
              backgroundColor: 'var(--lotus-success-bg)',
              color: 'var(--lotus-success)',
            }}
          >
            <CalendarCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Holiday rule applies automatically by date ({matchingHolidayRule.name})
          </p>
        )}

        {/* 4. Unpaid Break (string-backed input avoids backspace-to-0 mobile glitch! CS-13) */}
        <fieldset className="mt-4">
          <legend className="text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
            Unpaid break (minutes)
          </legend>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            {[0, 30, 45, 60].map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={parsedBreakMinutes === m}
                onClick={() => setBreakText(String(m))}
                className="touch-target rounded-xl border px-3 py-1.5 text-xs font-semibold"
                style={{
                  borderColor:
                    parsedBreakMinutes === m ? 'var(--lotus-primary)' : 'var(--lotus-control-border)',
                  backgroundColor:
                    parsedBreakMinutes === m ? 'var(--lotus-primary)' : 'var(--lotus-surface)',
                  color:
                    parsedBreakMinutes === m ? 'var(--lotus-on-primary)' : 'var(--lotus-ink)',
                }}
              >
                {m}m
              </button>
            ))}
            <input
              id="shift-break"
              type="text"
              inputMode="numeric"
              value={breakText}
              onChange={(e) => {
                const digits = e.target.value.replace(/[^\d]/g, '').slice(0, 4);
                if (digits === '') {
                  setBreakText('');
                } else {
                  setBreakText(String(Math.min(480, Number(digits))));
                }
              }}
              onBlur={() => setBreakText(String(parsedBreakMinutes))}
              className="lotus-input w-24"
              aria-label="Custom unpaid break minutes (0 to 480)"
            />
          </div>
          {(parsedBreakMinutes > 0 || breakRows.length > 0) && (
            <div className="mt-2 space-y-2">
              {breakRows.map((row, index) => (
                <div key={index} className="flex flex-wrap items-end gap-2">
                  <label className="text-xs font-semibold">
                    {dstAdjustmentMinutes ? 'Start (minutes after shift start)' : 'Break start'}
                    {dstAdjustmentMinutes ? (
                      <input className="lotus-input block w-28" type="number" min="0" step="1" required
                        value={row.offset} onChange={e => setBreakRow(index, 'offset', e.target.value)} />
                    ) : (
                      <input className="lotus-input block" type="time" required
                        value={row.offset === '' ? '' : formatMinutesOfDay(startMinute + Number(row.offset))}
                        onChange={e => setBreakRow(index, 'offset', e.target.value
                          ? String((parseTimeToMinutes(e.target.value) - startMinute + 1440) % 1440) : '')} />
                    )}
                  </label>
                  <label className="text-xs font-semibold">Break duration (minutes)
                    <input className="lotus-input block w-24" type="number" min="1" max="480" step="1" required
                      value={row.duration} onChange={e => setBreakRow(index, 'duration', e.target.value)} />
                  </label>
                  <button type="button" className="lotus-btn-secondary touch-target px-3 py-1.5 text-xs"
                    aria-label={`Remove timed break ${index + 1}`}
                    onClick={() => setBreakRows(rows => rows.filter((_, n) => n !== index))}>Remove</button>
                </div>
              ))}
              <button type="button" className="lotus-btn-secondary touch-target px-3 py-1.5 text-xs"
                onClick={() => setBreakRows(rows => [...rows, { offset: '', duration: String(Math.max(0,
                  parsedBreakMinutes - rows.reduce((v, row) => v + Number(row.duration), 0))) || '' }])}>
                Add break time
              </button>
            </div>
          )}
        </fieldset>

        {/* 5. Dynamic Job-Aware Shift Tags */}
        <fieldset className="mt-4">
          <legend className="text-xs font-semibold" style={{ color: 'var(--lotus-ink-muted)' }}>
            Shift tags (Charge, Flip, Preceptor, etc.)
          </legend>
          <div className="mt-1.5 flex flex-wrap gap-2">
            {quickTagOptions.map((t) => {
              const active = selectedTags.some((st) => st.key === t.tagKey);
              return (
                <button
                  key={t.tagKey}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleTag(t.tagKey, t.label)}
                  data-testid={`shift-tag-pill-${t.tagKey}`}
                  className="touch-target rounded-full border px-3.5 py-1.5 text-xs font-semibold transition"
                  style={{
                    borderColor: active ? 'var(--lotus-primary)' : 'var(--lotus-control-border)',
                    backgroundColor: active ? 'var(--lotus-primary)' : 'var(--lotus-surface)',
                    color: active ? 'var(--lotus-on-primary)' : 'var(--lotus-ink)',
                  }}
                >
                  {active ? `✓ ${t.label}` : `+ ${t.label}`}
                  {t.hint ? ` (${t.hint})` : ''}
                </button>
              );
            })}
          </div>

          <div className="mt-2 flex gap-2">
            <input
              type="text"
              maxLength={60}
              value={customTagInput}
              onChange={(e) => setCustomTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addCustomTag();
                }
              }}
              placeholder="Add custom tag (e.g., Float, Call-back)"
              className="lotus-input"
              aria-label="Custom shift tag"
            />
            <button
              type="button"
              onClick={addCustomTag}
              aria-label="Add custom tag"
              className="lotus-btn-secondary touch-target inline-flex shrink-0 items-center justify-center px-3 text-xs"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {selectedTags.length > 0 && (
            <div className="mt-2.5 space-y-2">
              {selectedTags.map((t) => (
                <div
                  key={t.key}
                  className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs"
                  style={{
                    borderColor: 'var(--lotus-border)',
                    backgroundColor: 'var(--lotus-surface-muted)',
                  }}
                >
                  <span className="min-w-0 break-words [overflow-wrap:anywhere] font-semibold">
                    {t.label}
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
                    <label htmlFor={`tag-hrs-${t.key}`} className="text-[11px]" style={{ color: 'var(--lotus-ink-muted)' }}>
                      Hrs:
                    </label>
                    <input
                      id={`tag-hrs-${t.key}`}
                      type="text"
                      inputMode="decimal"
                      value={t.hoursText}
                      onChange={(e) =>
                        setSelectedTags((prev) =>
                          prev.map((item) =>
                            item.key === t.key ? { ...item, hoursText: e.target.value } : item
                          )
                        )
                      }
                      placeholder="Full shift"
                      className="lotus-input w-28"
                    />
                    <button
                      type="button"
                      onClick={() => toggleTag(t.key, t.label)}
                      aria-label={`Remove ${t.label} tag`}
                      className="touch-target px-1 text-sm font-bold"
                      style={{ color: 'var(--lotus-danger)' }}
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </fieldset>

        {/* 6. Status + Optional DST */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="shift-status"
              className="block text-xs font-semibold"
              style={{ color: 'var(--lotus-ink-muted)' }}
            >
              Shift status
            </label>
            <select
              id="shift-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as ShiftStatus)}
              className="lotus-input mt-1"
            >
              <option value="worked">Worked (counted in gross)</option>
              <option value="scheduled">Scheduled (forecast only)</option>
              <option value="cancelled">Cancelled (excluded)</option>
            </select>
          </div>
          <div>
            <label
              htmlFor="shift-dst"
              className="block text-xs font-semibold"
              style={{ color: 'var(--lotus-ink-muted)' }}
            >
              Daylight Saving Time (optional)
            </label>
            <select
              id="shift-dst"
              value={dstAdjustmentMinutes}
              onChange={(e) => setDstAdjustmentMinutes(Number(e.target.value))}
              className="lotus-input mt-1"
            >
              <option value={0}>Normal night / day</option>
              <option value={-60}>Spring forward (−1 hr actual)</option>
              <option value={60}>Fall back (+1 hr actual)</option>
            </select>
          </div>
        </div>

        <div className="mt-3">
          <label
            htmlFor="shift-notes"
            className="block text-xs font-semibold"
            style={{ color: 'var(--lotus-ink-muted)' }}
          >
            Notes (optional, max 300 chars)
          </label>
          <input
            id="shift-notes"
            type="text"
            maxLength={300}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Unit, pod, or handoff reminder"
            className="lotus-input mt-1"
          />
        </div>

        {/* Live Shift Preview with Applied Rule Breakdown */}
        {livePreview && (
          <div className="lotus-card-muted mt-4 p-3.5 text-xs">
            <div className="flex items-center justify-between">
              <span style={{ color: 'var(--lotus-ink-muted)' }}>
                {status === 'scheduled'
                  ? 'Forecast preview'
                  : status === 'cancelled'
                    ? 'Cancelled'
                    : 'Live preview'} before overtime{' '}
                · {formatMinutesAsHours(livePreview.paidMinutes)} paid hrs
              </span>
              <strong className="font-display tabular-nums text-base" data-testid="shift-live-preview">
                {formatCents(livePreview.grossBeforeOtCents)}
              </strong>
            </div>
            {livePreview.components.filter((c) => c.status === 'calculated').length > 1 && (
              <p className="mt-1 text-[11px]" style={{ color: 'var(--lotus-ink-muted)' }}>
                Includes:{' '}
                {livePreview.components
                  .filter((c) => c.status === 'calculated')
                  .map((c) => `${c.label} (${formatCents(c.amountCents)})`)
                  .join(' + ')}
              </p>
            )}
            {livePreview.breakTimeNeeded && <p className="mt-2 text-xs font-semibold">Known subtotal. Add the break time to complete this estimate.</p>}
            {livePreview.missingRuleTags.length > 0 && (
              <p
                className="mt-2 flex items-center gap-1.5 font-semibold"
                style={{ color: 'var(--lotus-warning-ink)' }}
              >
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                {livePreview.missingRuleTags.join(', ')} — rule not set on {selectedJob?.name}, not
                included in total.
              </p>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="mt-3 text-xs font-semibold" style={{ color: 'var(--lotus-danger)' }}>
            {error}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="lotus-btn-secondary px-4 py-2.5 text-sm">
            Cancel
          </button>
          <button
            type="submit"
            data-testid="save-shift-btn"
            className="lotus-btn-primary px-6 py-2.5 text-sm"
          >
            {submitText}
          </button>
        </div>
      </form>
    </div>
  );
};
