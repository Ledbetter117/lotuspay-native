import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  LifeBuoy,
  Lock,
  Palette,
  QrCode,
  RefreshCw,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  buildSafeDiagnosticSummary,
  copyTextToClipboard,
  LOTUSPAY_APP_VERSION,
  type OfflineCacheStatus,
} from '../storage/diagnostics';
import {
  centsToPlainDecimal,
  getStateInfo,
  parseDollarsToCents,
  REFERENCE_STATE_TAX_YEAR,
  sanitizeCurrencyInput,
  US_STATES,
  type AppStateData,
  type NetProfile,
  type ThemeId,
} from '../engine';

const MAX_BACKUP_FILE_BYTES = 5_000_000;

interface ProfileSettingsTabProps {
  state: AppStateData;
  storageMode: 'indexeddb' | 'localstorage' | 'memory';
  isOnline: boolean;
  swReady: boolean;
  swStatus: OfflineCacheStatus;
  readOnlyRecovery: boolean;
  onChangeTheme: (theme: ThemeId) => void;
  onChangeDefaultState: (stateCode: string) => void;
  onUpdateNetProfile: (profile: NetProfile) => void;
  onExportBackup: () => void;
  onExportRawRescue: () => Promise<boolean>;
  onImportBackup: (jsonText: string) => Promise<boolean>;
  onLoadDemo: () => Promise<boolean>;
  onWipeAllData: () => Promise<boolean>;
  onOpenShareModal: () => void;
  onOpenInstallGuide: () => void;
}

const FILING_SUGGESTED_FED_BPS: Record<NetProfile['filingStatus'], { label: string; bps: number }> = {
  single: { label: '12%', bps: 1200 },
  married_joint: { label: '8%', bps: 800 },
  head_of_household: { label: '10%', bps: 1000 },
};

const THEME_CARDS: Array<{
  id: ThemeId;
  name: string;
  tagline: string;
  swatches: [string, string, string, string];
}> = [
  {
    id: 'lotus-dawn',
    name: 'Lotus Dawn',
    tagline: 'Sacred pink petals, warm silk ivory & pond jade',
    swatches: ['#FDF7FA', '#B32266', '#0F766E', '#9A5B06'],
  },
  {
    id: 'lavender-lotus',
    name: 'Lavender Lotus',
    tagline: 'Soft lilac petals, airy lavender silk & sacred violet',
    swatches: ['#F8F5FD', '#6D28D9', '#A78BFA', '#0D6E64'],
  },
  {
    id: 'jade-pond',
    name: 'Jade Pond',
    tagline: 'Tranquil lily-pad jade, mist white & rose blossom',
    swatches: ['#F2FAF8', '#0D6E64', '#B32266', '#9A5B06'],
  },
  {
    id: 'moonlit-lotus',
    name: 'Moonlit Lotus',
    tagline: 'Calm night-shift twilight plum & rose-petal glow',
    swatches: ['#140D1B', '#F472B6', '#34D399', '#FBBF24'],
  },
];

function formatBpsPercent(bps: number): string {
  const pct = bps / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2).replace(/0$/, '');
}

function getJobDeductionSafe(
  perJob: NetProfile['perJobDeductions'],
  jobId: string
): {
  preTaxRetirementBps: number;
  preTaxFixedPerPeriodCents: bigint;
  postTaxFixedPerPeriodCents: bigint;
} {
  if (Object.prototype.hasOwnProperty.call(perJob, jobId)) {
    const found = perJob[jobId];
    if (found) return found;
  }
  return {
    preTaxRetirementBps: 0,
    preTaxFixedPerPeriodCents: 0n,
    postTaxFixedPerPeriodCents: 0n,
  };
}

export const ProfileSettingsTab: React.FC<ProfileSettingsTabProps> = ({
  state,
  storageMode,
  isOnline,
  swReady,
  swStatus,
  readOnlyRecovery,
  onChangeTheme,
  onChangeDefaultState,
  onUpdateNetProfile,
  onExportBackup,
  onExportRawRescue,
  onImportBackup,
  onLoadDemo,
  onWipeAllData,
  onOpenShareModal,
  onOpenInstallGuide,
}) => {
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [importError, setImportError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [showDiagPreview, setShowDiagPreview] = useState(false);
  const [diagStatus, setDiagStatus] = useState('');

  // String-backed numeric drafts prevent backspace-to-0 glitches (CS-13)
  const [fedDraft, setFedDraft] = useState(() => formatBpsPercent(state.netProfile.federalWithholdingBps));
  const [stateDraft, setStateDraft] = useState(() => formatBpsPercent(state.netProfile.stateWithholdingBps));
  const [deductionDrafts, setDeductionDrafts] = useState<
    Record<string, { ret: string; pre: string; post: string }>
  >({});
  const [deductionError, setDeductionError] = useState('');

  useEffect(() => {
    setFedDraft(formatBpsPercent(state.netProfile.federalWithholdingBps));
  }, [state.netProfile.federalWithholdingBps]);

  useEffect(() => {
    setStateDraft(formatBpsPercent(state.netProfile.stateWithholdingBps));
  }, [state.netProfile.stateWithholdingBps]);

  useEffect(() => {
    const next: Record<string, { ret: string; pre: string; post: string }> = Object.create(null);
    for (const j of state.jobs) {
      const ded = getJobDeductionSafe(state.netProfile.perJobDeductions, j.id);
      next[j.id] = {
        ret: formatBpsPercent(ded.preTaxRetirementBps),
        pre: centsToPlainDecimal(ded.preTaxFixedPerPeriodCents),
        post: centsToPlainDecimal(ded.postTaxFixedPerPeriodCents),
      };
    }
    setDeductionDrafts(next);
  }, [state.jobs, state.netProfile.perJobDeductions]);

  const stateInfo = getStateInfo(state.defaultState);
  // LP-46: Keep archived job deductions visible & editable in Profile alongside active jobs
  const orderedJobs = [
    ...state.jobs.filter((j) => !j.archived),
    ...state.jobs.filter((j) => j.archived),
  ];
  const suggestedFed = FILING_SUGGESTED_FED_BPS[state.netProfile.filingStatus];

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      // Check file size BEFORE reading into memory (RED-06)
      if (file.size > MAX_BACKUP_FILE_BYTES) {
        setImportError('Backup file is larger than 5 MB. Please choose a valid LotusPay JSON backup.');
        setStatusMessage('');
        return;
      }
      const text = await file.text();
      const saved = await onImportBackup(text);
      if (saved) {
        setImportError('');
        setStatusMessage(`Restored backup from "${file.name}".`);
      } else {
        setStatusMessage('');
        setImportError('Could not save restored backup to device storage.');
      }
    } catch (err) {
      setStatusMessage('');
      setImportError(
        err instanceof Error
          ? `Could not restore backup: ${err.message}`
          : 'Could not read that JSON backup file.'
      );
    } finally {
      e.target.value = '';
    }
  };

  const updateJobDeduction = (
    jobId: string,
    patch: Partial<{
      preTaxRetirementBps: number;
      preTaxFixedPerPeriodCents: bigint;
      postTaxFixedPerPeriodCents: bigint;
    }>
  ) => {
    const cur = getJobDeductionSafe(state.netProfile.perJobDeductions, jobId);
    const nextMap: NetProfile['perJobDeductions'] = Object.create(null);
    for (const [k, v] of Object.entries(state.netProfile.perJobDeductions)) {
      if (Object.prototype.hasOwnProperty.call(state.netProfile.perJobDeductions, k)) {
        nextMap[k] = v;
      }
    }
    nextMap[jobId] = { ...cur, ...patch };
    onUpdateNetProfile({
      ...state.netProfile,
      perJobDeductions: nextMap,
    });
  };

  const commitPercentField = (
    raw: string,
    maxPct: number,
    onCommit: (bps: number) => void,
    fallbackBps: number,
    resetDraft: (val: string) => void
  ) => {
    const cleaned = raw.trim().replace(/%/g, '');
    if (cleaned === '') {
      onCommit(0);
      resetDraft('0');
      setDeductionError('');
      return;
    }
    const parsed = Number(cleaned);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > maxPct) {
      setDeductionError(`Enter a percentage between 0% and ${maxPct}%.`);
      resetDraft(formatBpsPercent(fallbackBps));
      return;
    }
    setDeductionError('');
    const bps = Math.round(parsed * 100);
    onCommit(bps);
    resetDraft(formatBpsPercent(bps));
  };

  const networkSummary = !isOnline
    ? 'Offline mode'
    : swStatus === 'ready'
      ? 'Online (offline-ready)'
      : swStatus === 'caching'
        ? 'Online (caching for offline…)'
        : 'Online (offline cache unavailable)';

  return (
    <div className="space-y-5">
      {/* 0. Nurse-to-Nurse Breakroom Share & iPhone Home Screen Guide */}
      <section className="lotus-card space-y-3.5 p-5" data-testid="profile-share-app-card">
        <div className="flex items-start gap-2.5">
          <QrCode
            className="mt-0.5 h-5 w-5 shrink-0"
            style={{ color: 'var(--lotus-primary)' }}
            aria-hidden="true"
          />
          <div>
            <h2 className="font-display text-lg font-bold">Share LotusPay With Another Nurse</h2>
            <p className="mt-0.5 text-xs leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
              Show a scannable QR code across the breakroom table or send the link by AirDrop or
              text. Works offline and shares only the blank app link — never your shifts,
              hospitals, or pay rates.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            onClick={onOpenShareModal}
            data-testid="profile-share-app-btn"
            className="lotus-btn-primary inline-flex items-center gap-2 px-4 py-2.5 text-xs"
          >
            <QrCode className="h-4 w-4 shrink-0" aria-hidden="true" />
            Share App (QR Code)
          </button>
          <button
            type="button"
            onClick={onOpenInstallGuide}
            data-testid="profile-install-guide-btn"
            className="lotus-btn-secondary inline-flex items-center gap-2 px-4 py-2.5 text-xs"
          >
            <Smartphone className="h-4 w-4 shrink-0" aria-hidden="true" />
            iPhone Home Screen Steps
          </button>
        </div>
      </section>

      {/* 1. Botanical Lotus Theme Gallery */}
      <section className="lotus-card p-5">
        <div className="flex items-center gap-2">
          <Palette className="h-5 w-5" style={{ color: 'var(--lotus-primary)' }} aria-hidden="true" />
          <h2 className="font-display text-lg font-bold">Lotus Look &amp; Theme</h2>
        </div>
        <p className="mt-1 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
          Botanical lotus flower palettes tuned for calm readability — including a gentle dark mode
          for 3 a.m. night shifts.
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {THEME_CARDS.map((t) => {
            const active = state.theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={active}
                onClick={() => onChangeTheme(t.id)}
                data-testid={`theme-card-${t.id}`}
                className="flex flex-col justify-between rounded-2xl border p-4 text-left transition"
                style={{
                  borderColor: active ? 'var(--lotus-primary)' : 'var(--lotus-border)',
                  backgroundColor: active ? 'var(--lotus-surface-muted)' : 'var(--lotus-surface)',
                }}
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="font-display text-sm font-bold">{t.name}</span>
                    {active && (
                      <span
                        className="inline-flex h-5 w-5 items-center justify-center rounded-full"
                        style={{
                          backgroundColor: 'var(--lotus-primary)',
                          color: 'var(--lotus-on-primary)',
                        }}
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
                    {t.tagline}
                  </p>
                </div>
                <div className="mt-3 flex gap-1.5">
                  {t.swatches.map((hex) => (
                    <span
                      key={hex}
                      className="h-5 w-5 rounded-full border border-black/15"
                      style={{ backgroundColor: hex }}
                      aria-hidden="true"
                    />
                  ))}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 2. Default State (Iowa default + 50 states) */}
      <section className="lotus-card p-5">
        <h2 className="font-display text-lg font-bold">Default Work State</h2>
        <p className="mt-1 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
          Pre-fills new jobs with your state&apos;s overtime rule and approximate{' '}
          {REFERENCE_STATE_TAX_YEAR} reference withholding rate.
        </p>
        <div className="mt-3 max-w-sm">
          <label htmlFor="profile-state" className="sr-only">
            Default U.S. State
          </label>
          <select
            id="profile-state"
            value={state.defaultState}
            onChange={(e) => onChangeDefaultState(e.target.value)}
            className="lotus-input"
          >
            {US_STATES.map((s) => (
              <option key={s.code} value={s.code}>
                {s.name} ({s.code})
              </option>
            ))}
          </select>
        </div>
        <p
          className="mt-3 rounded-xl p-3 text-xs leading-relaxed"
          style={{
            backgroundColor: 'var(--lotus-surface-muted)',
            color: 'var(--lotus-ink-muted)',
          }}
        >
          <strong style={{ color: 'var(--lotus-ink)' }}>{stateInfo.name}:</strong>{' '}
          {stateInfo.overtimeNote}
        </p>
        {stateInfo.dailyOvertimeNotice && (
          <div
            role="note"
            data-testid="state-daily-ot-notice"
            className="mt-2.5 flex items-start gap-2 rounded-xl border p-3 text-xs leading-relaxed"
            style={{
              backgroundColor: 'var(--lotus-warning-bg)',
              borderColor: 'var(--lotus-warning-border)',
              color: 'var(--lotus-warning-ink)',
            }}
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>{stateInfo.dailyOvertimeNotice}</p>
          </div>
        )}
      </section>

      {/* 3. Optional Estimated Take-Home (Net) Profile */}
      <section className="lotus-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold">Optional Take-Home Estimate (Net)</h2>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
              Gross pay works 100% without this. Turn on only if you want a rough take-home preview
              using approximate {REFERENCE_STATE_TAX_YEAR} reference rates (estimate only — not
              employer payroll, legal, or tax/CPA advice).
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={state.netProfile.enabled}
            data-testid="toggle-net-profile"
            onClick={() =>
              onUpdateNetProfile({ ...state.netProfile, enabled: !state.netProfile.enabled })
            }
            className="touch-target inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs font-bold"
            style={{
              backgroundColor: state.netProfile.enabled
                ? 'var(--lotus-primary)'
                : 'var(--lotus-surface-muted)',
              color: state.netProfile.enabled ? 'var(--lotus-on-primary)' : 'var(--lotus-ink)',
            }}
          >
            {state.netProfile.enabled ? 'Enabled (On)' : 'Off (Gross only)'}
          </button>
        </div>

        {state.netProfile.enabled && (
          <div className="mt-4 space-y-4 border-t pt-4" style={{ borderColor: 'var(--lotus-border)' }}>
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label
                  htmlFor="net-filing"
                  className="block text-xs font-semibold"
                  style={{ color: 'var(--lotus-ink-muted)' }}
                >
                  Filing status (reference)
                </label>
                <select
                  id="net-filing"
                  value={state.netProfile.filingStatus}
                  onChange={(e) =>
                    onUpdateNetProfile({
                      ...state.netProfile,
                      filingStatus: e.target.value as NetProfile['filingStatus'],
                    })
                  }
                  className="lotus-input mt-1"
                >
                  <option value="single">Single</option>
                  <option value="married_joint">Married filing jointly</option>
                  <option value="head_of_household">Head of household</option>
                </select>
                {state.netProfile.federalWithholdingBps !== suggestedFed.bps && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateNetProfile({
                        ...state.netProfile,
                        federalWithholdingBps: suggestedFed.bps,
                      })
                    }
                    className="touch-target mt-1 inline-flex items-center text-xs font-semibold underline underline-offset-2"
                    style={{ color: 'var(--lotus-primary)' }}
                  >
                    Use typical {suggestedFed.label} federal rate
                  </button>
                )}
              </div>
              <div>
                <label
                  htmlFor="net-fed"
                  className="block text-xs font-semibold"
                  style={{ color: 'var(--lotus-ink-muted)' }}
                >
                  Federal withholding (%)
                </label>
                <input
                  id="net-fed"
                  type="text"
                  inputMode="decimal"
                  value={fedDraft}
                  onChange={(e) => setFedDraft(e.target.value)}
                  onBlur={() =>
                    commitPercentField(
                      fedDraft,
                      60,
                      (bps) =>
                        onUpdateNetProfile({
                          ...state.netProfile,
                          federalWithholdingBps: bps,
                        }),
                      state.netProfile.federalWithholdingBps,
                      setFedDraft
                    )
                  }
                  className="lotus-input mt-1 tabular-nums"
                />
              </div>
              <div>
                <label
                  htmlFor="net-state"
                  className="block text-xs font-semibold"
                  style={{ color: 'var(--lotus-ink-muted)' }}
                >
                  {stateInfo.name} state withholding (%)
                </label>
                <input
                  id="net-state"
                  type="text"
                  inputMode="decimal"
                  value={stateDraft}
                  onChange={(e) => setStateDraft(e.target.value)}
                  onBlur={() =>
                    commitPercentField(
                      stateDraft,
                      20,
                      (bps) =>
                        onUpdateNetProfile({
                          ...state.netProfile,
                          stateWithholdingBps: bps,
                        }),
                      state.netProfile.stateWithholdingBps,
                      setStateDraft
                    )
                  }
                  className="lotus-input mt-1 tabular-nums"
                />
              </div>
            </div>

            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2.5 text-xs font-medium">
              <input
                type="checkbox"
                checked={state.netProfile.includeFica}
                onChange={(e) =>
                  onUpdateNetProfile({ ...state.netProfile, includeFica: e.target.checked })
                }
                className="h-5 w-5"
              />
              Include FICA (7.65% Social Security + Medicare)
            </label>

            {deductionError && (
              <p role="alert" className="text-xs font-semibold" style={{ color: 'var(--lotus-danger)' }}>
                {deductionError}
              </p>
            )}

            {orderedJobs.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="font-display text-sm font-bold">Per-job paycheck deductions</h3>
                {orderedJobs.map((job) => {
                  const ded = getJobDeductionSafe(state.netProfile.perJobDeductions, job.id);
                  const draft = Object.prototype.hasOwnProperty.call(deductionDrafts, job.id)
                    ? deductionDrafts[job.id]!
                    : {
                        ret: formatBpsPercent(ded.preTaxRetirementBps),
                        pre: centsToPlainDecimal(ded.preTaxFixedPerPeriodCents),
                        post: centsToPlainDecimal(ded.postTaxFixedPerPeriodCents),
                      };
                  return (
                    <div
                      key={job.id}
                      data-testid={`deduction-row-${job.id}`}
                      className="lotus-card-muted grid gap-2 p-3.5 text-xs sm:grid-cols-4 sm:items-center"
                    >
                      <span className="min-w-0 break-words [overflow-wrap:anywhere] font-bold">
                        {job.name}
                        {job.archived && (
                          <span
                            className="ml-1.5 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold"
                            style={{
                              backgroundColor: 'var(--lotus-surface)',
                              color: 'var(--lotus-ink-muted)',
                            }}
                          >
                            Archived
                          </span>
                        )}
                      </span>
                      <div className="min-w-0">
                        <label
                          htmlFor={`ret-${job.id}`}
                          className="block text-[11px]"
                          style={{ color: 'var(--lotus-ink-muted)' }}
                        >
                          401k / 403b (%)
                        </label>
                        <input
                          id={`ret-${job.id}`}
                          type="text"
                          inputMode="decimal"
                          value={draft.ret}
                          onChange={(e) =>
                            setDeductionDrafts((prev) => ({
                              ...prev,
                              [job.id]: { ...draft, ret: e.target.value },
                            }))
                          }
                          onBlur={() =>
                            commitPercentField(
                              draft.ret,
                              100,
                              (bps) => updateJobDeduction(job.id, { preTaxRetirementBps: bps }),
                              ded.preTaxRetirementBps,
                              (resetVal) =>
                                setDeductionDrafts((prev) => ({
                                  ...prev,
                                  [job.id]: { ...draft, ret: resetVal },
                                }))
                            )
                          }
                          className="lotus-input mt-0.5 tabular-nums"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`pre-${job.id}`}
                          className="block text-[11px]"
                          style={{ color: 'var(--lotus-ink-muted)' }}
                        >
                          Pre-tax health/HSA ($/chk)
                        </label>
                        <input
                          id={`pre-${job.id}`}
                          type="text"
                          inputMode="decimal"
                          value={draft.pre}
                          onChange={(e) =>
                            setDeductionDrafts((prev) => ({
                              ...prev,
                              [job.id]: { ...draft, pre: e.target.value },
                            }))
                          }
                          onBlur={() => {
                            try {
                              const cleaned = sanitizeCurrencyInput(draft.pre) || '0';
                              const cents = parseDollarsToCents(cleaned);
                              setDeductionError('');
                              updateJobDeduction(job.id, { preTaxFixedPerPeriodCents: cents });
                              setDeductionDrafts((prev) => ({
                                ...prev,
                                [job.id]: { ...draft, pre: centsToPlainDecimal(cents) },
                              }));
                            } catch {
                              setDeductionError(
                                `Enter a valid dollar amount for ${job.name} pre-tax deduction (e.g. 85.00).`
                              );
                              setDeductionDrafts((prev) => ({
                                ...prev,
                                [job.id]: {
                                  ...draft,
                                  pre: centsToPlainDecimal(ded.preTaxFixedPerPeriodCents),
                                },
                              }));
                            }
                          }}
                          className="lotus-input mt-0.5 tabular-nums"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`post-${job.id}`}
                          className="block text-[11px]"
                          style={{ color: 'var(--lotus-ink-muted)' }}
                        >
                          Post-tax ($/chk)
                        </label>
                        <input
                          id={`post-${job.id}`}
                          type="text"
                          inputMode="decimal"
                          value={draft.post}
                          onChange={(e) =>
                            setDeductionDrafts((prev) => ({
                              ...prev,
                              [job.id]: { ...draft, post: e.target.value },
                            }))
                          }
                          onBlur={() => {
                            try {
                              const cleaned = sanitizeCurrencyInput(draft.post) || '0';
                              const cents = parseDollarsToCents(cleaned);
                              setDeductionError('');
                              updateJobDeduction(job.id, { postTaxFixedPerPeriodCents: cents });
                              setDeductionDrafts((prev) => ({
                                ...prev,
                                [job.id]: { ...draft, post: centsToPlainDecimal(cents) },
                              }));
                            } catch {
                              setDeductionError(
                                `Enter a valid dollar amount for ${job.name} post-tax deduction (e.g. 25.00).`
                              );
                              setDeductionDrafts((prev) => ({
                                ...prev,
                                [job.id]: {
                                  ...draft,
                                  post: centsToPlainDecimal(ded.postTaxFixedPerPeriodCents),
                                },
                              }));
                            }
                          }}
                          className="lotus-input mt-0.5 tabular-nums"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* 4. On-Device Privacy, Backup, Restore & Wipe */}
      <section className="lotus-card space-y-4 p-5">
        <div className="flex items-start gap-2.5">
          <Lock
            className="mt-0.5 h-5 w-5 shrink-0"
            style={{ color: 'var(--lotus-secondary)' }}
            aria-hidden="true"
          />
          <div>
            <h2 className="font-display text-lg font-bold">On-Device Privacy &amp; Backups</h2>
            <p className="mt-0.5 text-xs leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
              Your shifts, rates, and paychecks stay 100% on this device ({storageMode}). Zero
              accounts, zero cloud sync, zero ads or tracking. Network status:{' '}
              <strong>{networkSummary}</strong>.
            </p>
          </div>
        </div>

        {readOnlyRecovery && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-2xl border p-3.5 text-xs"
            style={{
              backgroundColor: 'var(--lotus-warning-bg)',
              borderColor: 'var(--lotus-warning-border)',
              color: 'var(--lotus-warning-ink)',
            }}
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <p>
              <strong>Read-only recovery mode:</strong> your previous stored record could not be
              parsed, so LotusPay left it untouched. Export a raw rescue backup first, then restore
              a JSON backup below or wipe local data to begin saving changes again.
            </p>
          </div>
        )}

        <div className="flex flex-wrap gap-2.5">
          {readOnlyRecovery ? (
            <button
              type="button"
              onClick={async () => {
                const ok = await onExportRawRescue();
                if (ok) {
                  setImportError('');
                  setStatusMessage('Downloaded raw rescue backup of your stored record.');
                } else {
                  setStatusMessage('');
                  setImportError('No stored raw record was found to rescue.');
                }
              }}
              data-testid="export-backup-btn"
              className="lotus-btn-primary inline-flex items-center gap-2 px-4 py-2.5 text-xs"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Export Raw Rescue Backup (JSON)
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                onExportBackup();
                setImportError('');
                setStatusMessage('Downloaded JSON backup to your device.');
              }}
              data-testid="export-backup-btn"
              className="lotus-btn-primary inline-flex items-center gap-2 px-4 py-2.5 text-xs"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              Export JSON Backup
            </button>
          )}

          <label
            htmlFor="backup-file-input"
            className="lotus-btn-secondary inline-flex cursor-pointer items-center gap-2 px-4 py-2.5 text-xs focus-within:ring-2"
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            Restore JSON Backup
            <input
              id="backup-file-input"
              type="file"
              accept=".json,application/json,text/plain"
              onChange={handleFileImport}
              data-testid="import-backup-input"
              className="sr-only"
            />
          </label>

          <button
            type="button"
            onClick={async () => {
              const loaded = await onLoadDemo();
              if (loaded) {
                setImportError('');
                setStatusMessage('Loaded example nurse week ($1,494.75).');
                setConfirmWipe(false);
              }
            }}
            className="lotus-btn-secondary inline-flex items-center gap-2 px-4 py-2.5 text-xs"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Load Example Week
          </button>
        </div>

        {statusMessage && (
          <p
            role="status"
            aria-live="polite"
            className="text-xs font-semibold"
            style={{ color: 'var(--lotus-success)' }}
          >
            {statusMessage}
          </p>
        )}
        {importError && (
          <p role="alert" className="text-xs font-semibold" style={{ color: 'var(--lotus-danger)' }}>
            {importError}
          </p>
        )}

        <div className="border-t pt-4" style={{ borderColor: 'var(--lotus-border)' }}>
          {!confirmWipe ? (
            <button
              type="button"
              onClick={() => setConfirmWipe(true)}
              data-testid="wipe-data-start-btn"
              className="lotus-btn-secondary inline-flex items-center gap-2 px-4 py-2.5 text-xs"
              style={{ color: 'var(--lotus-danger)' }}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Wipe All Local Data
            </button>
          ) : (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-3.5 text-xs"
              style={{
                backgroundColor: 'var(--lotus-danger-bg)',
                borderColor: 'var(--lotus-danger)',
              }}
            >
              <p className="font-semibold" style={{ color: 'var(--lotus-danger)' }}>
                Clear all jobs, shifts, and checks on this device? (Export a backup first if needed.)
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmWipe(false)}
                  className="lotus-btn-secondary px-3 py-2 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const wiped = await onWipeAllData();
                    setConfirmWipe(false);
                    if (wiped) {
                      setImportError('');
                      setStatusMessage('All local data cleared.');
                    } else {
                      setStatusMessage('');
                      setImportError('Could not wipe local data — device storage is full or blocked.');
                    }
                  }}
                  data-testid="wipe-data-confirm-btn"
                  className="touch-target rounded-xl px-4 py-2 text-xs font-bold text-white"
                  style={{ backgroundColor: '#B91C1C' }}
                >
                  Yes, Wipe Everything
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="lotus-card-muted space-y-2 p-4 text-xs">
          <div className="flex items-center gap-2">
            <Smartphone
              className="h-4 w-4 shrink-0"
              style={{ color: 'var(--lotus-primary)' }}
              aria-hidden="true"
            />
            <strong className="text-sm" style={{ color: 'var(--lotus-ink)' }}>
              Save on your iPhone (100% local &amp; offline)
            </strong>
          </div>
          <ol className="list-decimal space-y-1 pl-5 leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
            <li>Open LotusPay in <strong>Safari</strong> on your iPhone.</li>
            <li>
              Tap the <strong>Share</strong> button (square with arrow pointing up) at the bottom of
              Safari.
            </li>
            <li>
              Scroll down and tap <strong>Add to Home Screen</strong>, then tap <strong>Add</strong>.
            </li>
          </ol>
          <p style={{ color: 'var(--lotus-ink-muted)' }}>
            Once added, LotusPay launches full-screen from your Home Screen and works completely
            offline on any hospital unit — all shifts stay privately on your iPhone.
          </p>
        </div>

        {/* 5. Privacy-Safe Support & Issue Reporting Helper */}
        <div className="border-t pt-4 space-y-3" style={{ borderColor: 'var(--lotus-border)' }}>
          <div className="flex items-start gap-2.5">
            <LifeBuoy
              className="mt-0.5 h-5 w-5 shrink-0"
              style={{ color: 'var(--lotus-primary)' }}
              aria-hidden="true"
            />
            <div>
              <h3 className="font-display text-sm font-bold">
                Need help or spotted a bug? (v{LOTUSPAY_APP_VERSION})
              </h3>
              <p className="mt-0.5 text-xs leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
                Copy a privacy-safe diagnostic summary to send when reporting an issue. It includes
                ONLY app version, theme, default state, device/viewport, storage/offline status, net
                estimator toggle, and counts —{' '}
                <strong>never your hospital names, pay rates, shift notes, or dollar amounts</strong>.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="copy-diagnostics-btn"
              onClick={async () => {
                const text = buildSafeDiagnosticSummary({
                  state,
                  storageMode,
                  isOnline,
                  swReady,
                  swStatus,
                  readOnlyRecovery,
                });
                const ok = await copyTextToClipboard(text);
                setShowDiagPreview(true);
                setDiagStatus(
                  ok
                    ? 'Copied zero-PII diagnostic summary — paste it in a message or issue report.'
                    : 'Diagnostic summary shown below — copy and paste it into your message.'
                );
              }}
              className="lotus-btn-secondary inline-flex items-center gap-2 px-4 py-2 text-xs"
            >
              <Copy className="h-4 w-4" aria-hidden="true" />
              Copy Support Diagnostics (No Pay Data)
            </button>
            <button
              type="button"
              onClick={() => setShowDiagPreview((prev) => !prev)}
              className="lotus-btn-secondary px-3 py-2 text-xs"
            >
              {showDiagPreview ? 'Hide preview' : 'Preview what is shared'}
            </button>
          </div>

          {diagStatus && (
            <p
              role="status"
              aria-live="polite"
              className="text-xs font-semibold"
              style={{ color: 'var(--lotus-success)' }}
            >
              {diagStatus}
            </p>
          )}

          {showDiagPreview && (
            <pre
              data-testid="diagnostics-preview"
              tabIndex={0}
              aria-label="Diagnostic summary preview"
              className="overflow-x-auto rounded-xl p-3 font-mono text-[11px] leading-relaxed"
              style={{
                backgroundColor: 'var(--lotus-surface-muted)',
                color: 'var(--lotus-ink)',
              }}
            >
              {buildSafeDiagnosticSummary({
                state,
                storageMode,
                isOnline,
                swReady,
                swStatus,
                readOnlyRecovery,
              })}
            </pre>
          )}

        </div>
      </section>

      {/* 6. About, Non-Payroll Disclaimer, Safari Storage Notice & Open-Source Licenses */}
      <section className="lotus-card space-y-3 p-5" data-testid="about-disclaimer-card">
        <h2 className="font-display text-lg font-bold">
          About, Disclaimer &amp; Open-Source Licenses
        </h2>
        <p className="text-xs leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
          <strong style={{ color: 'var(--lotus-ink)' }}>Personal estimator only:</strong> LotusPay
          is not employer payroll software, legal advice, or tax/CPA advice. It is provided{' '}
          <strong>&ldquo;AS IS&rdquo;</strong> under the MIT License without warranty of any kind.
          Always verify final wages, overtime, and withholdings against your employer&apos;s
          official pay stub and wage policy.
        </p>
        <p
          data-testid="safari-itp-notice"
          className="rounded-xl p-3 text-xs leading-relaxed"
          style={{
            backgroundColor: 'var(--lotus-surface-muted)',
            color: 'var(--lotus-ink-muted)',
          }}
        >
          <strong style={{ color: 'var(--lotus-ink)' }}>Safari 7-day storage notice:</strong> When
          used inside a normal iPhone/macOS Safari browser tab (without{' '}
          <strong>Add to Home Screen</strong>), Safari&apos;s Intelligent Tracking Prevention can
          clear local website data after <strong>7 days without visiting the site</strong>. Install
          LotusPay to your Home Screen and export a JSON backup periodically.
        </p>
        <p className="text-xs leading-relaxed" style={{ color: 'var(--lotus-ink-muted)' }}>
          LotusPay is MIT-licensed. Bundled Inter &amp; Plus Jakarta Sans fonts use the SIL Open
          Font License 1.1. Offline-cached legal notices:
        </p>
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs font-semibold">
          <a
            href="./OFL-1.1.txt"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="ofl-license-link"
            className="touch-target inline-flex items-center underline underline-offset-2"
            style={{ color: 'var(--lotus-primary)' }}
          >
            SIL Open Font License 1.1
          </a>
          <a
            href="./THIRD-PARTY-NOTICES.txt"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="third-party-notices-link"
            className="touch-target inline-flex items-center underline underline-offset-2"
            style={{ color: 'var(--lotus-primary)' }}
          >
            Third-Party Notices
          </a>
          <a
            href="./PRIVACY.txt"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="privacy-policy-link"
            className="touch-target inline-flex items-center underline underline-offset-2"
            style={{ color: 'var(--lotus-primary)' }}
          >
            Privacy Policy
          </a>
        </div>
      </section>
    </div>
  );
};
