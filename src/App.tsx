import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Briefcase,
  FileCheck2,
  Home,
  Moon,
  QrCode,
  SlidersHorizontal,
  Sun,
  WifiOff,
  X,
} from 'lucide-react';
import {
  addDays,
  calculatePeriodSummary,
  createDemoState,
  createEmptyState,
  DEMO_DEFAULT_MONTH,
  DEMO_DEFAULT_WEEK_END,
  DEMO_DEFAULT_WEEK_START,
  getPayPeriodForDate,
  getStateInfo,
  importAppStateJsonString,
  makeId,
  overtimePoolConflicts,
  shiftYearMonth,
  type AppStateData,
  type Job,
  type JobPeriodSummary,
  type NetProfile,
  type PaycheckRecord,
  type Shift,
  type ThemeId,
  type ViewBasis,
} from './engine';
import {
  exportRawRescueBackup,
  flushPendingStateSync,
  loadAppState,
  persistThemeHint,
  saveAppState,
  subscribeCrossTabSync,
  triggerBackupDownload,
  wipeAllLocalData,
} from './storage/store';
import type { OfflineCacheStatus } from './storage/diagnostics';
import { CheckPayTab } from './components/CheckPayTab';
import { JobDetailModal } from './components/JobDetailModal';
import { JobsTab } from './components/JobsTab';
import { LotusLogo } from './components/LotusArt';
import {
  clearInstallQueryParam,
  hasInstallQueryParam,
  InstallGuideBanner,
  InstallGuideModal,
  isMobileOrIosBrowser,
  isStandaloneDisplayMode,
  persistInstallGuideDismissed,
  readInstallGuideDismissed,
  ShareAppModal,
} from './components/NurseInstallAndShare';
import { OverviewTab } from './components/OverviewTab';
import { ProfileSettingsTab } from './components/ProfileSettingsTab';
import { ShiftModal } from './components/ShiftModal';
import { useDialogFocusTrap } from './components/useDialogFocusTrap';

type TabId = 'overview' | 'jobs' | 'check' | 'profile';
type RecoveryAction = 'load_demo' | 'start_fresh';

interface ToastMessage {
  text: string;
  undoLabel?: string;
  onUndo?: () => void;
}

type UndoEntry =
  | { kind: 'shift'; item: Shift; index: number }
  | { kind: 'paycheck'; item: PaycheckRecord; index: number };

const MAX_UNDO_STACK = 10;

async function verifyOfflineCacheStatus(): Promise<OfflineCacheStatus> {
  if (
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    typeof caches === 'undefined'
  ) {
    return 'unavailable';
  }
  const readSwRegState = () => window.__lotusSwRegState;
  const initialRegState = readSwRegState();
  if (initialRegState === 'failed' || initialRegState === 'unsupported') {
    return 'unavailable';
  }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const latestRegState = readSwRegState();
    if (latestRegState === 'failed' || latestRegState === 'unsupported') {
      return 'unavailable';
    }
    if (!reg) {
      return latestRegState === 'pending' ? 'caching' : 'unavailable';
    }
    const hasActiveController = Boolean(reg.active && navigator.serviceWorker.controller);
    if (hasActiveController) {
      const cacheNames = (await caches.keys()).filter((k) => k.startsWith('lotuspay-cache-'));
      const scope = reg.scope || `${window.location.origin}/`;
      const rootHref = new URL('./', scope).href;
      const indexHref = new URL('index.html', scope).href;
      for (const name of cacheNames) {
        const cache = await caches.open(name);
        const indexRes = await cache.match(indexHref);
        const rootRes = await cache.match(rootHref);
        const indexHtml = (indexRes?.headers.get('content-type') || '').toLowerCase().includes('text/html');
        const rootHtml = (rootRes?.headers.get('content-type') || '').toLowerCase().includes('text/html');
        if (!indexRes?.ok || !rootRes?.ok || !indexHtml || !rootHtml) continue;
        const keys = await cache.keys();
        const hasJs = keys.some((req) => req.url.endsWith('.js'));
        const hasCss = keys.some((req) => req.url.endsWith('.css'));
        if (hasJs && hasCss) {
          return 'ready';
        }
      }
      return reg.installing || reg.waiting ? 'caching' : 'unavailable';
    }
    if (reg.installing || reg.waiting) {
      return 'caching';
    }
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

interface RecoveryConfirmDialogProps {
  action: RecoveryAction;
  busy: boolean;
  onExportRawRescue: () => Promise<void>;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

const RecoveryConfirmDialog: React.FC<RecoveryConfirmDialogProps> = ({
  action,
  busy,
  onExportRawRescue,
  onCancel,
  onConfirm,
}) => {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  useDialogFocusTrap(dialogRef, cancelBtnRef, onCancel);

  const actionLabel =
    action === 'load_demo' ? 'Overwrite & Load Example Week' : 'Overwrite & Start Fresh';
  const actionVerb =
    action === 'load_demo' ? 'Loading the example week' : 'Starting fresh';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="recovery-confirm-title"
      aria-describedby="recovery-confirm-desc"
      data-testid="recovery-confirm-dialog"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div ref={dialogRef} className="lotus-card w-full max-w-md space-y-4 p-5 sm:p-6">
        <h2 id="recovery-confirm-title" className="font-display text-lg font-bold">
          Overwrite preserved local record?
        </h2>
        <p
          id="recovery-confirm-desc"
          className="text-xs leading-relaxed"
          style={{ color: 'var(--lotus-ink-muted)' }}
        >
          LotusPay is in <strong>read-only recovery mode</strong> so your unreadable local data
          stays untouched. {actionVerb} will permanently replace that preserved record on this
          device. Export a Raw Rescue Backup first if you want to keep a copy.
        </p>
        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void onExportRawRescue()}
            data-testid="recovery-dialog-rescue-btn"
            className="lotus-btn-secondary w-full px-4 py-2.5 text-xs"
          >
            Export Raw Rescue Backup (JSON)
          </button>
          <div className="flex justify-end gap-2 pt-1">
            <button
              ref={cancelBtnRef}
              type="button"
              disabled={busy}
              onClick={onCancel}
              data-testid="recovery-confirm-cancel-btn"
              className="lotus-btn-secondary px-4 py-2 text-xs"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onConfirm()}
              data-testid="recovery-confirm-proceed-btn"
              className="touch-target rounded-xl px-4 py-2 text-xs font-bold text-white"
              style={{ backgroundColor: '#B91C1C' }}
            >
              {busy ? 'Saving…' : actionLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

const THEME_META_COLORS: Record<ThemeId, string> = {
  'lotus-dawn': '#B32266',
  'lavender-lotus': '#6D28D9',
  'jade-pond': '#0D6E64',
  'moonlit-lotus': '#140D1B',
};

function localTodayYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getMondayWeekForYmd(ymd: string): { start: string; end: string } {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  const dow = dt.getUTCDay(); // 0=Sun..6=Sat
  const offsetToMon = (dow + 6) % 7;
  const start = addDays(ymd, -offsetToMon);
  return { start, end: addDays(start, 6) };
}

function computeWindowForLatestShift(
  target: AppStateData
): { start: string; end: string; yearMonth: string; stepDays: 7 | 14 } | null {
  if (target.shifts.length === 0) return null;
  // Prefer latest worked shift so Overview immediately shows worked pay (falling back to scheduled, then any)
  const workedShifts = target.shifts.filter((s) => s.status === 'worked');
  const activeShifts = target.shifts.filter((s) => s.status !== 'cancelled');
  const pool = workedShifts.length > 0 ? workedShifts : activeShifts.length > 0 ? activeShifts : target.shifts;
  let latest = pool[0]!;
  for (const s of pool) {
    if (s.date > latest.date) latest = s;
  }
  const job = target.jobs.find((j) => j.id === latest.jobId);
  // Maintain strict invariant: (windowEnd - windowStart + 1) === stepDays (7 or 14) so Prev/Next NEVER overlaps! (P1-BLK-2)
  if (job && (job.payPeriodCadence === 'weekly' || job.payPeriodCadence === 'biweekly')) {
    try {
      const pp = getPayPeriodForDate(job, latest.date);
      const stepDays: 7 | 14 = job.payPeriodCadence === 'biweekly' ? 14 : 7;
      return {
        start: pp.startDate,
        end: pp.endDate,
        yearMonth: latest.date.slice(0, 7),
        stepDays,
      };
    } catch {
      // fall through
    }
  }
  const wk = getMondayWeekForYmd(latest.date);
  if (job && (job.payPeriodCadence === 'semimonthly' || job.payPeriodCadence === 'monthly')) {
    return {
      start: addDays(wk.end, -13),
      end: wk.end,
      yearMonth: latest.date.slice(0, 7),
      stepDays: 14,
    };
  }
  return {
    start: wk.start,
    end: wk.end,
    yearMonth: latest.date.slice(0, 7),
    stepDays: 7,
  };
}

export const App: React.FC = () => {
  const [state, setState] = useState<AppStateData | null>(null);
  const stateRef = useRef<AppStateData | null>(null);
  const confirmedRevisionRef = useRef<number>(0);
  const conflictPendingRef = useRef<boolean>(false);
  const mutationEpochRef = useRef<number>(0);
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingPersistRef = useRef<AppStateData | null>(null);
  const recordTsRef = useRef<number>(0);
  const [storageMode, setStorageMode] = useState<'indexeddb' | 'localstorage' | 'memory'>('indexeddb');
  const [readOnlyRecovery, setReadOnlyRecovery] = useState(false);
  const readOnlyRecoveryRef = useRef(false);
  const [storageWarning, setStorageWarning] = useState<string | null>(null);
  const [pendingRecoveryAction, setPendingRecoveryAction] = useState<RecoveryAction | null>(null);
  const [recoveryConfirmBusy, setRecoveryConfirmBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [swStatus, setSwStatus] = useState<OfflineCacheStatus>('caching');
  const swReady = swStatus === 'ready';
  const [lastLightTheme, setLastLightTheme] = useState<ThemeId>('lotus-dawn');

  // Period view controls (defaulting cleanly to the canonical demo week)
  const [basis, setBasis] = useState<ViewBasis>('pay_period');
  const [periodStepDays, setPeriodStepDays] = useState<7 | 14>(7);
  const [windowStart, setWindowStart] = useState(DEMO_DEFAULT_WEEK_START);
  const [windowEnd, setWindowEnd] = useState(DEMO_DEFAULT_WEEK_END);
  const [yearMonth, setYearMonth] = useState(DEMO_DEFAULT_MONTH);

  // Modals & navigation links
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [shiftModalMode, setShiftModalMode] = useState<'create' | 'edit' | 'duplicate'>('create');
  const [editingShift, setEditingShift] = useState<Shift | null>(null);
  const [selectedJobDetailId, setSelectedJobDetailId] = useState<string | null>(null);
  const [focusedJobId, setFocusedJobId] = useState<string | null>(null);
  const [openBlankJobSignal, setOpenBlankJobSignal] = useState(0);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState(
    () => hasInstallQueryParam() && !isStandaloneDisplayMode()
  );
  const [installGuideDismissed, setInstallGuideDismissed] = useState(() =>
    readInstallGuideDismissed()
  );
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const undoStackRef = useRef<UndoEntry[]>([]);

  const showToast = useCallback((msg: string | ToastMessage) => {
    setToast(typeof msg === 'string' ? { text: msg } : msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const ms = toast.onUndo ? 6000 : 3500;
    const t = window.setTimeout(() => {
      undoStackRef.current = [];
      setToast(null);
    }, ms);
    return () => window.clearTimeout(t);
  }, [toast]);

  const jumpWindowToState = useCallback((target: AppStateData) => {
    const win = computeWindowForLatestShift(target);
    if (!win) {
      const today = localTodayYmd();
      const wk = getMondayWeekForYmd(today);
      setPeriodStepDays(7);
      setWindowStart(wk.start);
      setWindowEnd(wk.end);
      setYearMonth(today.slice(0, 7));
      return;
    }
    setPeriodStepDays(win.stepDays);
    setWindowStart(win.start);
    setWindowEnd(win.end);
    setYearMonth(win.yearMonth);
  }, []);

  // Initial local-first load with error safety (ORANGE-05)
  useEffect(() => {
    let mounted = true;
    loadAppState()
      .then((res) => {
        if (!mounted) return;
        stateRef.current = res.state;
        confirmedRevisionRef.current = res.state.revision ?? 0;
        mutationEpochRef.current += 1;
        conflictPendingRef.current = false;
        recordTsRef.current = res.recordTimestamp ?? 0;
        readOnlyRecoveryRef.current = res.readOnlyRecovery;
        setState(res.state);
        setStorageMode(res.storageMode);
        setReadOnlyRecovery(res.readOnlyRecovery);
        setStorageWarning(res.warning ?? null);
        if (res.state.theme !== 'moonlit-lotus') {
          setLastLightTheme(res.state.theme);
        }
        // If user has their own shifts outside the default demo week, jump straight to their latest shift!
        if (!res.state.isDemoData && res.state.shifts.length > 0) {
          const hasInDefault = res.state.shifts.some(
            (s) => s.date >= DEMO_DEFAULT_WEEK_START && s.date <= DEMO_DEFAULT_WEEK_END
          );
          if (!hasInDefault) {
            jumpWindowToState(res.state);
          }
        }
      })
      .catch(() => {
        if (!mounted) return;
        const fallback = createEmptyState();
        stateRef.current = fallback;
        confirmedRevisionRef.current = 0;
        mutationEpochRef.current += 1;
        conflictPendingRef.current = false;
        readOnlyRecoveryRef.current = true;
        setState(fallback);
        setStorageMode('memory');
        setReadOnlyRecovery(true);
        setStorageWarning(
          'Could not access local browser storage safely. Your existing record was left untouched (read-only recovery). Restore a backup or wipe in Profile.'
        );
      });
    return () => {
      mounted = false;
    };
  }, [jumpWindowToState]);

  // Cross-tab synchronization (ORANGE-02, LP-09, LP-47)
  useEffect(() => {
    return subscribeCrossTabSync(() => {
      void loadAppState()
        .then((res) => {
          const curRev = confirmedRevisionRef.current;
          const curTs = recordTsRef.current;
          const nextRev = res.state.revision ?? 0;
          const nextTs = res.recordTimestamp ?? 0;
          const isNewer = nextRev > curRev || (nextRev === curRev && nextTs > curTs);
          if (isNewer && !res.readOnlyRecovery) {
            stateRef.current = res.state;
            confirmedRevisionRef.current = nextRev;
            mutationEpochRef.current += 1;
            pendingPersistRef.current = null;
            recordTsRef.current = nextTs;
            readOnlyRecoveryRef.current = false;
            undoStackRef.current = [];
            setState(res.state);
            setStorageMode(res.storageMode);
            setReadOnlyRecovery(false);
            setStorageWarning(res.warning ?? null);
            if (res.state.jobs.length === 0) {
              setSelectedJobDetailId(null);
              setFocusedJobId(null);
            }
            showToast('Synced latest changes from another LotusPay tab.');
          }
        })
        .catch(() => undefined);
    });
  }, [showToast]);

  // Online / offline & honest Service Worker cache readiness listeners (CS-19, B-04b)
  useEffect(() => {
    let active = true;
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    let reqSeq = 0;
    const refreshSwStatus = () => {
      const seq = ++reqSeq;
      void verifyOfflineCacheStatus().then((status) => {
        if (active && seq === reqSeq) setSwStatus(status);
      });
    };

    const onSwEvent = () => refreshSwStatus();
    window.addEventListener('lotuspay:sw-status-change', onSwEvent);
    refreshSwStatus();

    const workerCleanups: Array<() => void> = [];
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', onSwEvent);
      workerCleanups.push(() =>
        navigator.serviceWorker.removeEventListener('controllerchange', onSwEvent)
      );

      void navigator.serviceWorker
        .getRegistration()
        .then((reg) => {
          if (!active || !reg) return;
          const watchWorker = (w: ServiceWorker | null) => {
            if (!w) return;
            const onState = () => refreshSwStatus();
            w.addEventListener('statechange', onState);
            workerCleanups.push(() => w.removeEventListener('statechange', onState));
          };
          watchWorker(reg.installing);
          watchWorker(reg.waiting);
          watchWorker(reg.active);
          const onUpdateFound = () => {
            watchWorker(reg.installing);
            refreshSwStatus();
          };
          reg.addEventListener('updatefound', onUpdateFound);
          workerCleanups.push(() => reg.removeEventListener('updatefound', onUpdateFound));
          refreshSwStatus();
        })
        .catch(() => {
          if (active) setSwStatus('unavailable');
        });
    }

    // Never stay stuck on "Caching" forever if registration stalls or SW is absent (B-04b)
    const settleTimer = window.setTimeout(() => {
      const seq = ++reqSeq;
      void verifyOfflineCacheStatus().then((status) => {
        if (active && seq === reqSeq) setSwStatus(status === 'ready' ? 'ready' : 'unavailable');
      });
    }, 4000);

    return () => {
      active = false;
      window.clearTimeout(settleTimer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('lotuspay:sw-status-change', onSwEvent);
      for (const fn of workerCleanups) fn();
    };
  }, []);

  // Apply theme token attribute + mobile theme-color meta + pre-render hint
  useEffect(() => {
    if (!state) return;
    document.documentElement.setAttribute('data-theme', state.theme);
    persistThemeHint(state.theme);
    if (state.theme !== 'moonlit-lotus') {
      setLastLightTheme(state.theme);
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', THEME_META_COLORS[state.theme]);
    }
  }, [state?.theme]);

  // Synchronous last-chance flush on pagehide if an async IDB save is still in flight during immediate reload/close
  useEffect(() => {
    const onPageHide = () => {
      const pending = pendingPersistRef.current;
      if (!pending || conflictPendingRef.current || readOnlyRecoveryRef.current) return;
      const flushedRev = flushPendingStateSync(pending, confirmedRevisionRef.current);
      if (flushedRev !== null) {
        confirmedRevisionRef.current = Math.max(confirmedRevisionRef.current, flushedRev);
        pendingPersistRef.current = null;
      }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
    };
  }, []);

  // Scroll to top when switching top-level tabs (S3-Y7)
  const handleTabChange = useCallback((nextTab: TabId) => {
    setActiveTab(nextTab);
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
  }, []);

  // Centralized side-effect-safe persistence outside React state updaters (ORANGE-01, CS-01, LP-47, BLUE-NEW-01)
  const commitNextState = useCallback(
    (nextRaw: AppStateData): boolean => {
      if (readOnlyRecoveryRef.current) {
        setStorageWarning(
          'Read-only recovery mode is active so your previous record stays untouched. Restore a JSON backup or wipe in Profile before saving new edits.'
        );
        showToast('Read-only recovery active — restore or wipe in Profile to save.');
        return false;
      }

      if (conflictPendingRef.current) {
        showToast('Syncing newer changes from another tab — repeat your edit in a moment.');
        return false;
      }

      const prevRev = Math.max(stateRef.current?.revision ?? 0, confirmedRevisionRef.current);
      const next: AppStateData = {
        ...nextRaw,
        revision: Math.max(prevRev, nextRaw.revision ?? 0) + 1,
      };
      const enqueuedEpoch = mutationEpochRef.current;
      stateRef.current = next;
      pendingPersistRef.current = next;
      recordTsRef.current = Date.now();
      setState(next);

      const step = async () => {
        // BLUE-NEW-01: Abort stale queued writes after a conflict, external sync, or recovery switch
        if (
          conflictPendingRef.current ||
          enqueuedEpoch !== mutationEpochRef.current ||
          readOnlyRecoveryRef.current
        ) {
          if (pendingPersistRef.current === next) pendingPersistRef.current = null;
          return;
        }

        const res = await saveAppState(next, {
          expectedBaseRevision: confirmedRevisionRef.current,
        });

        if (res.conflict) {
          // LP-47 + BLUE-NEW-01: Hold barrier until persisted latest state finishes reconciling
          conflictPendingRef.current = true;
          mutationEpochRef.current += 1;
          pendingPersistRef.current = null;
          try {
            const latest = await loadAppState();
            stateRef.current = latest.state;
            confirmedRevisionRef.current = latest.state.revision ?? 0;
            recordTsRef.current = latest.recordTimestamp ?? Date.now();
            readOnlyRecoveryRef.current = latest.readOnlyRecovery;
            undoStackRef.current = [];
            setState(latest.state);
            setStorageMode(latest.storageMode);
            setReadOnlyRecovery(latest.readOnlyRecovery);
            if (latest.state.jobs.length === 0) {
              setSelectedJobDetailId(null);
              setFocusedJobId(null);
            }
            setStorageWarning(
              latest.warning ??
                res.error ??
                'Another LotusPay tab saved newer changes. Synced latest data so nothing was overwritten.'
            );
            showToast('Synced newer changes from another tab — repeat your edit if needed.');
          } catch {
            setStorageWarning(
              res.error ??
                'Another LotusPay tab saved newer changes. Reload this tab to sync the latest data.'
            );
          } finally {
            conflictPendingRef.current = false;
          }
          return;
        }

        if (!res.ok) {
          setStorageWarning(
            res.error ??
              'Could not save changes to device storage. Export a JSON backup in Profile right away!'
          );
          showToast('Warning: change could not be saved locally!');
        } else {
          confirmedRevisionRef.current = res.revision ?? next.revision ?? confirmedRevisionRef.current;
          if (res.recordTimestamp !== undefined) {
            recordTsRef.current = Math.max(recordTsRef.current, res.recordTimestamp);
          }
          if (res.revision !== undefined && stateRef.current && stateRef.current.revision === next.revision) {
            stateRef.current = { ...stateRef.current, revision: res.revision };
          }
          if (res.persistedTo === 'indexeddb' || res.persistedTo === 'localstorage') {
            setStorageMode(res.persistedTo);
          }
          setStorageWarning(null);
        }
        if (pendingPersistRef.current === next) {
          pendingPersistRef.current = null;
        }
      };

      persistQueueRef.current = persistQueueRef.current.then(step, step);
      return true;
    },
    [showToast]
  );

  // Async persistence for recovery-capable operations (LP-07, B-02b):
  // NEVER clears readOnlyRecovery synchronously before saveAppState resolves with ok === true!
  const commitNextStateAsync = useCallback(
    async (
      nextRaw: AppStateData,
      options?: { allowDuringRecovery?: boolean }
    ): Promise<boolean> => {
      if (readOnlyRecoveryRef.current && !options?.allowDuringRecovery) {
        setStorageWarning(
          'Read-only recovery mode is active so your previous record stays untouched. Restore a JSON backup or wipe in Profile before saving new edits.'
        );
        showToast('Read-only recovery active — restore or wipe in Profile to save.');
        return false;
      }

      const prevRev = stateRef.current?.revision ?? 0;
      const next: AppStateData = {
        ...nextRaw,
        revision: Math.max(prevRev, nextRaw.revision ?? 0) + 1,
      };

      const res = await saveAppState(next, { forceOverwrite: Boolean(options?.allowDuringRecovery) });
      if (!res.ok) {
        // Keep readOnlyRecovery === true if persistence failed! (B-02b)
        setStorageWarning(
          res.error ??
            'Could not save changes to device storage. Export a JSON backup in Profile right away!'
        );
        showToast('Warning: change could not be saved locally!');
        return false;
      }

      const committed: AppStateData =
        res.revision !== undefined ? { ...next, revision: res.revision } : next;
      stateRef.current = committed;
      confirmedRevisionRef.current = committed.revision ?? 0;
      mutationEpochRef.current += 1;
      pendingPersistRef.current = null;
      conflictPendingRef.current = false;
      recordTsRef.current = res.recordTimestamp ?? Date.now();
      readOnlyRecoveryRef.current = false;
      undoStackRef.current = [];
      setState(committed);
      setReadOnlyRecovery(false);
      if (res.persistedTo === 'indexeddb' || res.persistedTo === 'localstorage') {
        setStorageMode(res.persistedTo);
      }
      setStorageWarning(null);
      return true;
    },
    [showToast]
  );

  const persistUpdate = useCallback(
    (updater: (prev: AppStateData) => AppStateData): boolean => {
      const current = stateRef.current;
      if (!current) return false;
      const next = updater(current);
      return commitNextState(next);
    },
    [commitNextState]
  );

  // Narrow summary dependencies so theme/paycheck/toast changes skip recalculation (S2-GREEN #16)
  const summary = useMemo(() => {
    if (!state) return null;
    return calculatePeriodSummary(state.jobs, state.shifts, {
      basis,
      windowStart,
      windowEnd,
      yearMonth,
      netProfile: state.netProfile,
    });
  }, [state?.jobs, state?.shifts, state?.netProfile, basis, windowStart, windowEnd, yearMonth]);

  const selectedJobDetail: JobPeriodSummary | null = useMemo(() => {
    if (!summary || !selectedJobDetailId) return null;
    return summary.jobs.find((j) => j.jobId === selectedJobDetailId) ?? null;
  }, [summary, selectedJobDetailId]);

  // Context-aware default date for new shifts (CS-04, S3-W6)
  const defaultNewShiftDate = useMemo(() => {
    if (!summary) return windowStart;
    const today = localTodayYmd();
    if (today >= summary.windowStart && today <= summary.windowEnd) {
      return today;
    }
    if (state) {
      let latestInWindow: string | null = null;
      for (const s of state.shifts) {
        if (s.date >= summary.windowStart && s.date <= summary.windowEnd) {
          if (!latestInWindow || s.date > latestInWindow) {
            latestInWindow = s.date;
          }
        }
      }
      if (latestInWindow) return latestInWindow;
    }
    return summary.windowStart;
  }, [summary, state?.shifts, windowStart]);

  const handlePeriodStepDaysChange = useCallback(
    (days: 7 | 14) => {
      setPeriodStepDays(days);
      setWindowEnd(addDays(windowStart, days - 1));
    },
    [windowStart]
  );

  const handleStepPeriod = useCallback(
    (delta: -1 | 1) => {
      if (basis === 'pay_period') {
        const span = periodStepDays * delta;
        const nextStart = addDays(windowStart, span);
        const nextEnd = addDays(windowEnd, span);
        if (nextStart < '1900-01-01' || nextEnd > '2200-12-31') return;
        setWindowStart(nextStart);
        setWindowEnd(nextEnd);
      } else {
        const nextYm = shiftYearMonth(yearMonth, delta);
        if (nextYm < '1900-01' || nextYm > '2200-12') return;
        setYearMonth(nextYm);
      }
    },
    [basis, periodStepDays, windowStart, windowEnd, yearMonth]
  );

  const handleJumpToLatestShift = useCallback(() => {
    if (!stateRef.current) return;
    jumpWindowToState(stateRef.current);
    showToast('Jumped to your latest shift.');
  }, [jumpWindowToState, showToast]);

  const handleOpenAddShift = useCallback(() => {
    setShiftModalMode('create');
    setEditingShift(null);
    setShiftModalOpen(true);
  }, []);

  const handleOpenEditShift = useCallback((sh: Shift) => {
    setShiftModalMode('edit');
    setEditingShift(sh);
    setShiftModalOpen(true);
  }, []);

  const handleCloseShiftModal = useCallback(() => {
    setShiftModalOpen(false);
    setEditingShift(null);
  }, []);

  const handleCloseJobDetail = useCallback(() => {
    setSelectedJobDetailId(null);
  }, []);

  const handleDismissInstallGuide = useCallback(() => {
    persistInstallGuideDismissed();
    clearInstallQueryParam();
    setInstallGuideDismissed(true);
    setInstallModalOpen(false);
  }, []);

  const handleSaveShift = useCallback(
    (shift: Shift) => {
      const saved = persistUpdate((prev) => {
        const exists = prev.shifts.some((s) => s.id === shift.id);
        const shifts = exists
          ? prev.shifts.map((s) => (s.id === shift.id ? shift : s))
          : [...prev.shifts, shift];
        return { ...prev, shifts };
      });
      if (!saved) return;
      setShiftModalOpen(false);
      setEditingShift(null);
      showToast('Shift saved on this device.');
    },
    [persistUpdate, showToast]
  );

  const handleDuplicateShift = useCallback((shift: Shift) => {
    let nextDate = shift.date;
    try {
      nextDate = addDays(shift.date, 1);
    } catch {
      nextDate = shift.date;
    }
    const copy: Shift = {
      ...shift,
      id: makeId('shift'),
      date: nextDate,
      tags: shift.tags.map((t) => ({ ...t })),
    };
    setShiftModalMode('duplicate');
    setEditingShift(copy);
    setShiftModalOpen(true);
  }, []);

  // Bounded multi-item Undo stack so rapid double-deletes never drop earlier shifts/checks (LP-49)
  const handleUndoLast = useCallback(() => {
    const stack = undoStackRef.current;
    if (stack.length === 0) {
      setToast(null);
      return;
    }
    const entry = stack[stack.length - 1]!;
    undoStackRef.current = stack.slice(0, -1);

    if (entry.kind === 'shift') {
      persistUpdate((prev) => {
        if (prev.shifts.some((s) => s.id === entry.item.id)) return prev;
        const nextShifts = [...prev.shifts];
        nextShifts.splice(Math.min(entry.index, nextShifts.length), 0, entry.item);
        return { ...prev, shifts: nextShifts };
      });
    } else {
      persistUpdate((prev) => {
        if (prev.paychecks.some((p) => p.id === entry.item.id)) return prev;
        const nextPaychecks = [...prev.paychecks];
        nextPaychecks.splice(Math.min(entry.index, nextPaychecks.length), 0, entry.item);
        return { ...prev, paychecks: nextPaychecks };
      });
    }

    const remaining = undoStackRef.current.length;
    if (remaining > 0) {
      showToast({
        text: `Restored (${remaining} more undo available).`,
        undoLabel: 'Undo',
        onUndo: handleUndoLast,
      });
    } else {
      setToast(null);
    }
  }, [persistUpdate, showToast]);

  const handleDeleteShift = useCallback(
    (shiftId: string) => {
      const current = stateRef.current;
      if (!current) return;
      const idx = current.shifts.findIndex((s) => s.id === shiftId);
      if (idx === -1) return;
      const removed = current.shifts[idx]!;
      const saved = persistUpdate((prev) => ({
        ...prev,
        shifts: prev.shifts.filter((s) => s.id !== shiftId),
      }));
      if (!saved) return;
      const nextStack: UndoEntry[] = [
        ...undoStackRef.current,
        { kind: 'shift' as const, item: removed, index: idx },
      ].slice(-MAX_UNDO_STACK);
      undoStackRef.current = nextStack;
      showToast({
        text: nextStack.length > 1 ? `${nextStack.length} items removed.` : 'Shift removed.',
        undoLabel: 'Undo',
        onUndo: handleUndoLast,
      });
    },
    [handleUndoLast, persistUpdate, showToast]
  );

  const handleSaveJob = useCallback(
    (job: Job): boolean => {
      const saved = persistUpdate((prev) => {
        const exists = prev.jobs.some((j) => j.id === job.id);
        const jobs = exists ? prev.jobs.map((j) => (j.id === job.id ? job : j)) : [...prev.jobs, job];
        const conflict = overtimePoolConflicts(jobs).get(job.employerGroupId);
        if (conflict) throw new Error(conflict);
        return { ...prev, jobs, isDemoData: false };
      });
      if (saved) showToast(`Saved ${job.name}.`);
      return saved;
    },
    [persistUpdate, showToast]
  );

  const handleToggleArchiveJob = useCallback(
    (jobId: string) => {
      const current = stateRef.current;
      const target = current?.jobs.find((j) => j.id === jobId);
      if (!target) return;
      const willArchive = !target.archived;
      const saved = persistUpdate((prev) => ({
        ...prev,
        jobs: prev.jobs.map((j) => (j.id === jobId ? { ...j, archived: willArchive } : j)),
      }));
      if (!saved) return;
      showToast(
        willArchive
          ? `Archived ${target.name} (past pay history preserved).`
          : `Restored ${target.name} to active jobs.`
      );
    },
    [persistUpdate, showToast]
  );

  const handleSavePaycheck = useCallback(
    (rec: PaycheckRecord) => {
      const saved = persistUpdate((prev) => ({
        ...prev,
        paychecks: [rec, ...prev.paychecks],
      }));
      if (saved) showToast('Paycheck comparison saved.');
    },
    [persistUpdate, showToast]
  );

  const handleDeletePaycheck = useCallback(
    (id: string) => {
      const current = stateRef.current;
      if (!current) return;
      const idx = current.paychecks.findIndex((p) => p.id === id);
      if (idx === -1) return;
      const removed = current.paychecks[idx]!;
      const saved = persistUpdate((prev) => ({
        ...prev,
        paychecks: prev.paychecks.filter((p) => p.id !== id),
      }));
      if (!saved) return;
      const nextStack: UndoEntry[] = [
        ...undoStackRef.current,
        { kind: 'paycheck' as const, item: removed, index: idx },
      ].slice(-MAX_UNDO_STACK);
      undoStackRef.current = nextStack;
      showToast({
        text: nextStack.length > 1 ? `${nextStack.length} items removed.` : 'Saved check removed.',
        undoLabel: 'Undo',
        onUndo: handleUndoLast,
      });
    },
    [handleUndoLast, persistUpdate, showToast]
  );

  const handleChangeTheme = useCallback(
    (theme: ThemeId) => {
      persistUpdate((prev) => ({ ...prev, theme }));
    },
    [persistUpdate]
  );

  // 1-tap Light <-> Moonlit Lotus dark mode toggle (S3-Y6)
  const handleToggleDarkMode = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    if (current.theme === 'moonlit-lotus') {
      handleChangeTheme(lastLightTheme);
    } else {
      setLastLightTheme(current.theme);
      handleChangeTheme('moonlit-lotus');
    }
  }, [handleChangeTheme, lastLightTheme]);

  const handleChangeDefaultState = useCallback(
    (code: string) => {
      const st = getStateInfo(code);
      const saved = persistUpdate((prev) => ({
        ...prev,
        defaultState: st.code,
        netProfile: {
          ...prev.netProfile,
          stateWithholdingBps: st.referenceStateTaxBps,
        },
      }));
      if (saved) showToast(`Default state set to ${st.name}.`);
    },
    [persistUpdate, showToast]
  );

  const handleUpdateNetProfile = useCallback(
    (netProfile: NetProfile) => {
      persistUpdate((prev) => ({ ...prev, netProfile }));
    },
    [persistUpdate]
  );

  const handleImportBackup = useCallback(
    async (jsonText: string): Promise<boolean> => {
      const restored = importAppStateJsonString(jsonText);
      const saved = await commitNextStateAsync(restored, { allowDuringRecovery: true });
      if (!saved) return false;
      setSelectedJobDetailId(null);
      setFocusedJobId(null);
      // Automatically jump to the restored backup's latest shift period (TKT-002!)
      jumpWindowToState(restored);
      showToast('Backup restored safely.');
      return true;
    },
    [commitNextStateAsync, jumpWindowToState, showToast]
  );

  const executeLoadDemo = useCallback(async (): Promise<boolean> => {
    const demo = createDemoState();
    const withTheme: AppStateData = stateRef.current
      ? { ...demo, theme: stateRef.current.theme }
      : demo;
    const saved = await commitNextStateAsync(withTheme, { allowDuringRecovery: true });
    if (!saved) return false;
    setSelectedJobDetailId(null);
    setFocusedJobId(null);
    setBasis('pay_period');
    setPeriodStepDays(7);
    setWindowStart(DEMO_DEFAULT_WEEK_START);
    setWindowEnd(DEMO_DEFAULT_WEEK_END);
    setYearMonth(DEMO_DEFAULT_MONTH);
    showToast('Example nurse week loaded.');
    return true;
  }, [commitNextStateAsync, showToast]);

  const handleLoadDemo = useCallback(async (): Promise<boolean> => {
    // LP-07: Require explicit confirmation before overwriting a preserved corrupt record!
    if (readOnlyRecoveryRef.current) {
      setPendingRecoveryAction('load_demo');
      return false;
    }
    return executeLoadDemo();
  }, [executeLoadDemo]);

  const handleWipeAllData = useCallback(async (): Promise<boolean> => {
    const theme = stateRef.current?.theme ?? 'lotus-dawn';
    const { state: empty, saveResult } = await wipeAllLocalData(theme);
    if (!saveResult.ok) {
      // LP-09 & B-02b: Never clear readOnlyRecovery or falsely toast wiped if persistence failed!
      setStorageWarning(
        saveResult.error ?? 'Could not wipe local data — device storage is full or blocked.'
      );
      showToast('Warning: could not wipe local data on this device.');
      return false;
    }
    stateRef.current = empty;
    confirmedRevisionRef.current = saveResult.revision ?? empty.revision ?? 0;
    mutationEpochRef.current += 1;
    pendingPersistRef.current = null;
    conflictPendingRef.current = false;
    recordTsRef.current = Date.now();
    readOnlyRecoveryRef.current = false;
    undoStackRef.current = [];
    setState(empty);
    setReadOnlyRecovery(false);
    setSelectedJobDetailId(null);
    setFocusedJobId(null);
    setBasis('pay_period');
    jumpWindowToState(empty);
    if (saveResult.persistedTo === 'indexeddb' || saveResult.persistedTo === 'localstorage') {
      setStorageMode(saveResult.persistedTo);
    }
    setStorageWarning(null);
    showToast('All local data wiped.');
    return true;
  }, [jumpWindowToState, showToast]);

  const executeStartFresh = useCallback(async (): Promise<boolean> => {
    const theme = stateRef.current?.theme ?? 'lotus-dawn';
    const { state: empty, saveResult } = await wipeAllLocalData(theme);
    if (!saveResult.ok) {
      // B-02b: Check saveResult & keep recovery fenced if write fails!
      setStorageWarning(
        saveResult.error ?? 'Could not clear local data — device storage is full or blocked.'
      );
      showToast('Warning: could not clear local data on this device.');
      return false;
    }
    stateRef.current = empty;
    confirmedRevisionRef.current = saveResult.revision ?? empty.revision ?? 0;
    mutationEpochRef.current += 1;
    pendingPersistRef.current = null;
    conflictPendingRef.current = false;
    recordTsRef.current = Date.now();
    readOnlyRecoveryRef.current = false;
    undoStackRef.current = [];
    setState(empty);
    setReadOnlyRecovery(false);
    setSelectedJobDetailId(null);
    setFocusedJobId(null);
    setBasis('pay_period');
    jumpWindowToState(empty);
    if (saveResult.persistedTo === 'indexeddb' || saveResult.persistedTo === 'localstorage') {
      setStorageMode(saveResult.persistedTo);
    }
    setStorageWarning(null);
    setOpenBlankJobSignal((n) => n + 1);
    handleTabChange('jobs');
    showToast('Started fresh — add your first job.');
    return true;
  }, [handleTabChange, jumpWindowToState, showToast]);

  const handleStartFreshFromDemo = useCallback(async (): Promise<boolean> => {
    // LP-07: Require explicit confirmation before overwriting a preserved corrupt record!
    if (readOnlyRecoveryRef.current) {
      setPendingRecoveryAction('start_fresh');
      return false;
    }
    return executeStartFresh();
  }, [executeStartFresh]);

  const handleConfirmRecoveryAction = useCallback(async () => {
    const action = pendingRecoveryAction;
    if (!action) return;
    setRecoveryConfirmBusy(true);
    try {
      if (action === 'load_demo') {
        await executeLoadDemo();
      } else {
        await executeStartFresh();
      }
      setPendingRecoveryAction(null);
    } finally {
      setRecoveryConfirmBusy(false);
    }
  }, [executeLoadDemo, executeStartFresh, pendingRecoveryAction]);

  const handleAddFirstJob = useCallback(() => {
    setOpenBlankJobSignal((n) => n + 1);
    handleTabChange('jobs');
  }, [handleTabChange]);

  const handleSelectJobDetail = useCallback((js: JobPeriodSummary) => {
    setSelectedJobDetailId(js.jobId);
  }, []);

  if (!state || !summary) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center p-6">
        <LotusLogo size={52} />
        <p className="font-display mt-3 text-base font-bold">Loading LotusPay…</p>
        <p className="mt-1 text-xs" style={{ color: 'var(--lotus-ink-muted)' }}>
          Opening your local device pay notebook
        </p>
      </main>
    );
  }

  const navItems: Array<{ id: TabId; label: string; icon: React.FC<{ className?: string }> }> = [
    { id: 'overview', label: 'Overview', icon: Home },
    { id: 'jobs', label: 'Jobs & Rules', icon: Briefcase },
    { id: 'check', label: 'Check Pay', icon: FileCheck2 },
    { id: 'profile', label: 'Profile', icon: SlidersHorizontal },
  ];

  const isModalOpen =
    shiftModalOpen ||
    Boolean(selectedJobDetail) ||
    Boolean(pendingRecoveryAction) ||
    shareModalOpen ||
    installModalOpen;
  const showInstallBanner =
    !installModalOpen &&
    !installGuideDismissed &&
    !readOnlyRecovery &&
    !isStandaloneDisplayMode() &&
    isMobileOrIosBrowser();
  const isDark = state.theme === 'moonlit-lotus';

  return (
    <div className="min-h-screen pb-24 sm:pb-10">
      {/* Main app shell gets inert while a modal is open so keyboard/SR focus stays trapped (S3-Y1) */}
      <div inert={isModalOpen || undefined}>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-xl focus:px-4 focus:py-2 focus:text-sm focus:font-bold"
          style={{ backgroundColor: 'var(--lotus-primary)', color: 'var(--lotus-on-primary)' }}
        >
          Skip to content
        </a>

        {/* Top Botanical Header with safe-area notch support (S2-GREEN #21) */}
        <header
          className="sticky top-0 z-30 border-b backdrop-blur-md"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--lotus-surface) 90%, transparent)',
            borderColor: 'var(--lotus-border)',
            paddingTop: 'env(safe-area-inset-top)',
            paddingLeft: 'env(safe-area-inset-left)',
            paddingRight: 'env(safe-area-inset-right)',
          }}
        >
          <div className="mx-auto flex max-w-4xl items-center justify-between gap-2 px-4 py-3 sm:gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <LotusLogo size={38} />
              <div className="min-w-0">
                <h1 className="font-display text-lg font-extrabold leading-tight tracking-tight">
                  LotusPay
                </h1>
                <p
                  className="truncate text-[11px] font-medium"
                  style={{ color: 'var(--lotus-ink-muted)' }}
                >
                  Multi-Employer RN Pay · On-Device
                </p>
              </div>
            </div>

            {/* Desktop Navigation */}
            <nav aria-label="Main navigation" className="hidden items-center gap-1 sm:flex">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleTabChange(item.id)}
                    data-testid={`nav-desktop-${item.id}`}
                    aria-current={active ? 'page' : undefined}
                    className="touch-target inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs font-semibold transition"
                    style={{
                      backgroundColor: active ? 'var(--lotus-surface-muted)' : 'transparent',
                      color: active ? 'var(--lotus-primary)' : 'var(--lotus-ink-muted)',
                    }}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    {item.label}
                  </button>
                );
              })}
            </nav>

            {/* Share App QR + Night-Shift Dark Mode Toggle + Offline Badge */}
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              {!isOnline && (
                <span
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold"
                  style={{
                    backgroundColor: 'var(--lotus-warning-bg)',
                    color: 'var(--lotus-warning-ink)',
                  }}
                >
                  <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                  Offline
                </span>
              )}
              <button
                type="button"
                onClick={() => setShareModalOpen(true)}
                aria-label="Share LotusPay QR code with another nurse"
                data-testid="header-share-app-btn"
                className="lotus-btn-secondary touch-target inline-flex items-center justify-center gap-1.5 px-3 text-xs"
                title="Show QR code or send LotusPay install link to another nurse"
              >
                <QrCode className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Share<span className="hidden sm:inline"> App</span>
                </span>
              </button>
              <button
                type="button"
                onClick={handleToggleDarkMode}
                aria-label={isDark ? 'Switch to light Lotus theme' : 'Switch to Moonlit Lotus dark theme'}
                aria-pressed={isDark}
                data-testid="quick-theme-btn"
                className="lotus-btn-secondary touch-target inline-flex items-center justify-center px-3"
                title={
                  isDark
                    ? 'Switch back to light Lotus theme (all 4 palettes in Profile)'
                    : 'Switch to Moonlit Lotus night-shift dark mode (all 4 palettes in Profile)'
                }
              >
                {isDark ? (
                  <Sun className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <Moon className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>
        </header>

        {/* Main Content */}
        <main id="main-content" className="mx-auto max-w-4xl px-4 pt-5">
          {storageWarning && (
            <div
              role="alert"
              className="mb-4 rounded-2xl border p-3.5 text-xs"
              style={{
                backgroundColor: 'var(--lotus-warning-bg)',
                borderColor: 'var(--lotus-warning-border)',
                color: 'var(--lotus-warning-ink)',
              }}
            >
              {storageWarning}
            </div>
          )}

          {showInstallBanner && (
            <InstallGuideBanner
              onDismiss={handleDismissInstallGuide}
              onOpenShareModal={() => setShareModalOpen(true)}
            />
          )}

          {activeTab === 'overview' && (
            <OverviewTab
              jobs={state.jobs}
              shifts={state.shifts}
              summary={summary}
              basis={basis}
              periodStepDays={periodStepDays}
              onPeriodStepDaysChange={handlePeriodStepDaysChange}
              onBasisChange={setBasis}
              onStepPeriod={handleStepPeriod}
              onJumpToLatestShift={handleJumpToLatestShift}
              onAddShift={handleOpenAddShift}
              onEditShift={handleOpenEditShift}
              onDuplicateShift={handleDuplicateShift}
              onDeleteShift={handleDeleteShift}
              onSelectJobDetail={handleSelectJobDetail}
              onAddFirstJob={handleAddFirstJob}
              onLoadDemo={() => void handleLoadDemo()}
              onStartFresh={() => void handleStartFreshFromDemo()}
              isDemoData={state.isDemoData}
              readOnlyRecovery={readOnlyRecovery}
            />
          )}

          {activeTab === 'jobs' && (
            <JobsTab
              jobs={state.jobs}
              defaultState={state.defaultState}
              focusedJobId={focusedJobId}
              openBlankJobSignal={openBlankJobSignal}
              onClearFocusedJob={() => setFocusedJobId(null)}
              onSaveJob={handleSaveJob}
              onToggleArchiveJob={handleToggleArchiveJob}
            />
          )}

          {activeTab === 'check' && (
            <CheckPayTab
              jobs={state.jobs}
              shifts={state.shifts}
              paychecks={state.paychecks}
              netProfile={state.netProfile}
              defaultWindowStart={summary.windowStart}
              defaultWindowEnd={summary.windowEnd}
              onSavePaycheck={handleSavePaycheck}
              onDeletePaycheck={handleDeletePaycheck}
            />
          )}

          {activeTab === 'profile' && (
            <ProfileSettingsTab
              state={state}
              storageMode={storageMode}
              isOnline={isOnline}
              swReady={swReady}
              swStatus={swStatus}
              readOnlyRecovery={readOnlyRecovery}
              onChangeTheme={handleChangeTheme}
              onChangeDefaultState={handleChangeDefaultState}
              onUpdateNetProfile={handleUpdateNetProfile}
              onExportBackup={() => triggerBackupDownload(state)}
              onExportRawRescue={exportRawRescueBackup}
              onImportBackup={handleImportBackup}
              onLoadDemo={handleLoadDemo}
              onWipeAllData={handleWipeAllData}
              onOpenShareModal={() => setShareModalOpen(true)}
              onOpenInstallGuide={() => setInstallModalOpen(true)}
            />
          )}
        </main>

        {/* Mobile Bottom Navigation */}
        <nav
          aria-label="Mobile navigation"
          className="fixed right-0 bottom-0 left-0 z-30 border-t px-2 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur-md sm:hidden"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--lotus-surface) 94%, transparent)',
            borderColor: 'var(--lotus-border)',
          }}
        >
          <div className="mx-auto grid max-w-md grid-cols-4 gap-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleTabChange(item.id)}
                  data-testid={`nav-mobile-${item.id}`}
                  aria-current={active ? 'page' : undefined}
                  className="touch-target flex flex-col items-center justify-center rounded-xl py-1.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor: active ? 'var(--lotus-surface-muted)' : 'transparent',
                    color: active ? 'var(--lotus-primary)' : 'var(--lotus-ink-muted)',
                  }}
                >
                  <Icon className="mb-0.5 h-5 w-5" aria-hidden="true" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </nav>
      </div>

      {/* Modals */}
      {selectedJobDetail && (
        <JobDetailModal
          jobSummary={selectedJobDetail}
          onClose={handleCloseJobDetail}
          onEditJobRules={(jid) => {
            setSelectedJobDetailId(null);
            setFocusedJobId(jid);
            handleTabChange('jobs');
          }}
        />
      )}

      {shiftModalOpen && (
        <ShiftModal
          jobs={state.jobs}
          initialShift={editingShift}
          mode={shiftModalMode}
          defaultDate={defaultNewShiftDate}
          onSave={handleSaveShift}
          onClose={handleCloseShiftModal}
        />
      )}

      {pendingRecoveryAction && (
        <RecoveryConfirmDialog
          action={pendingRecoveryAction}
          busy={recoveryConfirmBusy}
          onExportRawRescue={async () => {
            const ok = await exportRawRescueBackup();
            showToast(
              ok
                ? 'Raw rescue backup downloaded to your device.'
                : 'No stored local record was found to rescue.'
            );
          }}
          onCancel={() => setPendingRecoveryAction(null)}
          onConfirm={handleConfirmRecoveryAction}
        />
      )}

      {shareModalOpen && <ShareAppModal onClose={() => setShareModalOpen(false)} />}

      {installModalOpen && <InstallGuideModal onClose={handleDismissInstallGuide} />}

      {/* Toast Notification with optional Undo + dismiss */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed right-4 bottom-24 z-50 flex items-center gap-2.5 rounded-2xl px-4 py-2.5 text-xs font-semibold shadow-lg sm:bottom-6"
          style={{
            backgroundColor: 'var(--lotus-ink)',
            color: 'var(--lotus-surface)',
          }}
        >
          <span>{toast.text}</span>
          {toast.onUndo && toast.undoLabel && (
            <button
              type="button"
              onClick={toast.onUndo}
              data-testid="toast-undo-btn"
              className="touch-target rounded-lg px-3 py-1.5 text-xs font-extrabold underline underline-offset-2"
              style={{
                backgroundColor: 'var(--lotus-primary)',
                color: 'var(--lotus-on-primary)',
              }}
            >
              {toast.undoLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              undoStackRef.current = [];
              setToast(null);
            }}
            aria-label="Dismiss notification"
            className="touch-target inline-flex items-center justify-center rounded-full opacity-80 hover:opacity-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
};

export default App;
