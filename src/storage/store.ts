import {
  appStateJsonSchema,
  createDemoState,
  createEmptyState,
  deserializeAppState,
  exportAppStateJsonString,
  serializeAppState,
  type AppStateData,
  type ThemeId,
} from '../engine';

const DB_NAME = 'lotuspay_local_db';
const DB_VERSION = 1;
const STORE_NAME = 'app_state';
const RECORD_KEY = 'primary_v1';
const LS_FALLBACK_KEY = 'lotuspay_state_v1';
const LS_WIPED_MARKER_KEY = 'lotuspay_wiped_v1';
const THEME_CACHE_KEY = 'lotuspay_theme_v1';
const SYNC_CHANNEL_NAME = 'lotuspay-sync-v1';
const TAB_INSTANCE_ID = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const VALID_THEMES: ReadonlySet<ThemeId> = new Set([
  'lotus-dawn',
  'lavender-lotus',
  'jade-pond',
  'moonlit-lotus',
]);

let dbPromise: Promise<IDBDatabase> | null = null;
let writeQueue: Promise<unknown> = Promise.resolve();

function safeLocalStorageGet(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Writes to localStorage safely.
 * LP-08: Only removes LS_FALLBACK_KEY on QuotaExceededError when `clearStaleOnFailure` is true
 * (i.e. primary IndexedDB write succeeded). Never deletes the ONLY persisted user copy!
 */
function safeLocalStorageSet(key: string, val: string, clearStaleOnFailure = false): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, val);
    return true;
  } catch {
    if (clearStaleOnFailure && key === LS_FALLBACK_KEY) {
      try {
        localStorage.removeItem(key);
      } catch {
        // ignore
      }
    }
    return false;
  }
}

function safeLocalStorageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function persistThemeHint(theme: ThemeId): void {
  safeLocalStorageSet(THEME_CACHE_KEY, theme, false);
}

function readCachedThemeHint(): ThemeId {
  const raw = safeLocalStorageGet(THEME_CACHE_KEY);
  if (raw && VALID_THEMES.has(raw as ThemeId)) {
    return raw as ThemeId;
  }
  return 'lotus-dawn';
}

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      dbPromise = null;
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      dbPromise = null;
      reject(err);
    };

    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      const blockedTimer = setTimeout(() => {
        fail(new Error('IndexedDB open timed out'));
      }, 3000);

      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onblocked = () => {
        clearTimeout(blockedTimer);
        fail(new Error('IndexedDB upgrade blocked by another tab'));
      };
      req.onsuccess = () => {
        clearTimeout(blockedTimer);
        if (settled) {
          req.result.close();
          return;
        }
        settled = true;
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        clearTimeout(blockedTimer);
        fail(req.error ?? new Error('Failed to open IndexedDB'));
      };
    } catch (err) {
      fail(err instanceof Error ? err : new Error('IndexedDB open threw'));
    }
  });
  return dbPromise;
}

async function withIdbRetry<T>(op: (db: IDBDatabase) => Promise<T>): Promise<T> {
  try {
    const db = await openDatabase();
    return await op(db);
  } catch (err) {
    // iOS Safari closes idle IDB handles (InvalidStateError) — clear cache and retry once!
    if (err instanceof Error && (err.name === 'InvalidStateError' || err.message.includes('closing'))) {
      dbPromise = null;
      const db = await openDatabase();
      return await op(db);
    }
    throw err;
  }
}

async function idbGet(): Promise<unknown | null> {
  return withIdbRetry(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.get(RECORD_KEY);
        let value: unknown = null;
        req.onsuccess = () => {
          value = req.result ?? null;
        };
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(tx.error ?? req.error ?? new Error('Failed to read IndexedDB'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB read aborted'));
      })
  );
}

async function idbPut(value: unknown): Promise<void> {
  return withIdbRetry(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.put(value, RECORD_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to write IndexedDB'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted'));
      })
  );
}

async function idbDelete(): Promise<void> {
  return withIdbRetry(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        store.delete(RECORD_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to clear IndexedDB'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB delete aborted'));
      })
  );
}

function recordVersionScore(raw: unknown): { rev: number; ts: number } {
  if (!raw || typeof raw !== 'object') return { rev: -1, ts: -1 };
  const obj = raw as { revision?: unknown; exportedAt?: unknown };
  const rev = typeof obj.revision === 'number' && Number.isFinite(obj.revision) ? obj.revision : 0;
  const ts = typeof obj.exportedAt === 'string' ? Date.parse(obj.exportedAt) || 0 : 0;
  return { rev, ts };
}

function isNewerRecord(a: { rev: number; ts: number }, b: { rev: number; ts: number }): boolean {
  if (a.rev !== b.rev) return a.rev > b.rev;
  return a.ts > b.ts;
}

async function readHighestStoredVersion(): Promise<{ rev: number; ts: number }> {
  let best = { rev: -1, ts: -1 };
  try {
    const idbRaw = await idbGet();
    if (idbRaw !== null) {
      // Only consider parseable records so corrupt records do not distort revision math
      try {
        deserializeAppState(idbRaw);
        const s = recordVersionScore(idbRaw);
        if (isNewerRecord(s, best)) best = s;
      } catch {
        // ignore corrupt IDB record
      }
    }
  } catch {
    // IDB unavailable
  }

  const lsRaw = safeLocalStorageGet(LS_FALLBACK_KEY);
  if (lsRaw !== null) {
    try {
      const parsed: unknown = JSON.parse(lsRaw);
      deserializeAppState(parsed);
      const s = recordVersionScore(parsed);
      if (isNewerRecord(s, best)) best = s;
    } catch {
      // ignore corrupt LS record
    }
  }
  return best;
}

function notifyOtherTabs(revision: number): void {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
      ch.postMessage({ type: 'STATE_UPDATED', revision, senderId: TAB_INSTANCE_ID });
      ch.close();
    }
  } catch {
    // Ignore unsupported environments
  }
}

export function subscribeCrossTabSync(onExternalUpdate: () => void): () => void {
  const cleanups: Array<() => void> = [];
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
      ch.onmessage = (ev) => {
        if (ev.data?.type === 'STATE_UPDATED' && ev.data?.senderId !== TAB_INSTANCE_ID) {
          onExternalUpdate();
        }
      };
      cleanups.push(() => ch.close());
    }
  } catch {
    // Fallback to storage event only
  }

  const onStorage = (e: StorageEvent) => {
    if (e.key === LS_FALLBACK_KEY || e.key === LS_WIPED_MARKER_KEY) {
      onExternalUpdate();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
    cleanups.push(() => window.removeEventListener('storage', onStorage));
  }

  return () => {
    for (const fn of cleanups) fn();
  };
}

export interface LoadStateResult {
  state: AppStateData;
  storageMode: 'indexeddb' | 'localstorage' | 'memory';
  /** True when a corrupt stored record was preserved untouched — automatic saves should be blocked until user restores or wipes! */
  readOnlyRecovery: boolean;
  recordTimestamp?: number;
  warning?: string;
}

export interface SaveStateResult {
  ok: boolean;
  persistedTo: 'indexeddb' | 'localstorage' | 'none';
  revision?: number;
  recordTimestamp?: number;
  conflict?: boolean;
  error?: string;
}

export interface SaveStateOptions {
  /** Base revision this edit was derived from; if storage has moved ahead, reject instead of silently clobbering (LP-47). */
  expectedBaseRevision?: number;
  /** Explicitly allow replacing existing storage regardless of revision (restore backup / load demo). */
  forceOverwrite?: boolean;
}

export async function loadAppState(): Promise<LoadStateResult> {
  let idbRaw: unknown | null = null;
  let idbAvailable = true;
  try {
    idbRaw = await idbGet();
  } catch {
    idbAvailable = false;
  }

  const lsRawStr = safeLocalStorageGet(LS_FALLBACK_KEY);
  const wipedMarkerStr = safeLocalStorageGet(LS_WIPED_MARKER_KEY);
  let idbParsed: AppStateData | null = null;
  let lsParsed: AppStateData | null = null;
  let idbScore = { rev: -1, ts: -1 };
  let lsScore = { rev: -1, ts: -1 };
  let sawCorruptData = false;

  if (idbRaw !== null) {
    try {
      idbParsed = deserializeAppState(idbRaw);
      idbScore = recordVersionScore(idbRaw);
    } catch {
      sawCorruptData = true;
    }
  }

  if (lsRawStr !== null) {
    try {
      const lsObj: unknown = JSON.parse(lsRawStr);
      lsParsed = deserializeAppState(lsObj);
      lsScore = recordVersionScore(lsObj);
    } catch {
      sawCorruptData = true;
    }
  }

  // Pick the NEWER valid copy between IDB and localStorage, and re-sync the lagging mirror!
  if (idbParsed && lsParsed) {
    if (isNewerRecord(lsScore, idbScore)) {
      if (idbAvailable) {
        await idbPut(serializeAppState(lsParsed)).catch(() => undefined);
      }
      persistThemeHint(lsParsed.theme);
      return {
        state: lsParsed,
        storageMode: idbAvailable ? 'indexeddb' : 'localstorage',
        readOnlyRecovery: false,
        recordTimestamp: lsScore.ts,
      };
    }
    if (isNewerRecord(idbScore, lsScore)) {
      safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serializeAppState(idbParsed)), true);
    }
    persistThemeHint(idbParsed.theme);
    return {
      state: idbParsed,
      storageMode: 'indexeddb',
      readOnlyRecovery: false,
      recordTimestamp: idbScore.ts,
    };
  }

  if (idbParsed) {
    // LP-49: Eagerly heal corrupt or missing localStorage mirror whenever IDB loads a valid state
    if (sawCorruptData || lsRawStr === null) {
      safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serializeAppState(idbParsed)), true);
    }
    persistThemeHint(idbParsed.theme);
    return {
      state: idbParsed,
      storageMode: 'indexeddb',
      readOnlyRecovery: false,
      recordTimestamp: idbScore.ts,
    };
  }

  if (lsParsed) {
    if (idbAvailable) {
      await idbPut(serializeAppState(lsParsed)).catch(() => undefined);
    }
    persistThemeHint(lsParsed.theme);
    return {
      state: lsParsed,
      storageMode: idbAvailable ? 'indexeddb' : 'localstorage',
      readOnlyRecovery: false,
      recordTimestamp: lsScore.ts,
      warning: sawCorruptData
        ? 'Recovered your latest saved data cleanly from the local backup mirror.'
        : undefined,
    };
  }

  // Both present records were corrupt — NEVER overwrite untouched stored data!
  if (sawCorruptData) {
    return {
      state: createEmptyState(),
      storageMode: 'memory',
      readOnlyRecovery: true,
      warning:
        'Saved local data could not be read cleanly. Your existing record was left untouched (read-only recovery). Restore a JSON backup in Profile or wipe to reset.',
    };
  }

  // LP-09: Respect an intentional wipe tombstone — NEVER resurrect Demo Week ($1,494.75) after a wipe!
  if (wipedMarkerStr !== null) {
    const parsedRev = Number(wipedMarkerStr);
    const wipedRev = Number.isFinite(parsedRev) && parsedRev > 0 ? Math.floor(parsedRev) : Date.now();
    const empty: AppStateData = {
      ...createEmptyState(readCachedThemeHint()),
      isDemoData: false,
      revision: wipedRev,
    };
    return {
      state: empty,
      storageMode: idbAvailable ? 'indexeddb' : 'localstorage',
      readOnlyRecovery: false,
      recordTimestamp: wipedRev,
    };
  }

  // Brand-new device with zero prior data: initialize cleanly with Demo Week
  const demo: AppStateData = { ...createDemoState(), revision: 1 };
  const serialized = appStateJsonSchema.parse(serializeAppState(demo));
  persistThemeHint(demo.theme);

  if (idbAvailable) {
    try {
      await idbPut(serialized);
      safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serialized), true);
      return {
        state: demo,
        storageMode: 'indexeddb',
        readOnlyRecovery: false,
        recordTimestamp: recordVersionScore(serialized).ts,
      };
    } catch {
      // fall through
    }
  }
  if (safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serialized), false)) {
    return {
      state: demo,
      storageMode: 'localstorage',
      readOnlyRecovery: false,
      recordTimestamp: recordVersionScore(serialized).ts,
    };
  }
  return {
    state: demo,
    storageMode: 'memory',
    readOnlyRecovery: false,
    warning:
      'Browser local storage is restricted in this session. Export a JSON backup to save changes.',
  };
}

/**
 * Serialized write queue: checks for cross-tab staleness (LP-47), validates through Zod BEFORE writing,
 * persists to IndexedDB + localStorage without deleting the last good LS copy on quota failure (LP-08),
 * returns honest status, and notifies other tabs.
 */
export function saveAppState(
  state: AppStateData,
  options?: SaveStateOptions
): Promise<SaveStateResult> {
  const run = async (): Promise<SaveStateResult> => {
    const stored = await readHighestStoredVersion();

    // LP-47: Prevent stale concurrent tab from silently clobbering another tab's newer edit/delete
    if (
      !options?.forceOverwrite &&
      options?.expectedBaseRevision !== undefined &&
      stored.rev > options.expectedBaseRevision
    ) {
      return {
        ok: false,
        persistedTo: 'none',
        conflict: true,
        error:
          'Another LotusPay tab saved newer changes. Synced the latest data so nothing was overwritten.',
      };
    }

    const monotonicRev = Math.max(state.revision ?? 0, stored.rev + 1);
    const stateToSave: AppStateData =
      monotonicRev === state.revision ? state : { ...state, revision: monotonicRev };

    const parsedCheck = appStateJsonSchema.safeParse(serializeAppState(stateToSave));
    if (!parsedCheck.success) {
      const firstIssue = parsedCheck.error.issues[0]?.message ?? 'Invalid pay data.';
      return {
        ok: false,
        persistedTo: 'none',
        error: `Could not save locally: ${firstIssue}`,
      };
    }

    const serialized = parsedCheck.data;
    persistThemeHint(stateToSave.theme);

    let idbOk = false;
    try {
      await idbPut(serialized);
      idbOk = true;
    } catch {
      idbOk = false;
    }

    // LP-08: Only clear stale LS mirror on quota error when IDB write genuinely succeeded!
    const lsOk = safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serialized), idbOk);

    if (!idbOk && !lsOk) {
      return {
        ok: false,
        persistedTo: 'none',
        error:
          'Device storage is full or blocked — changes are only in memory right now. Export a JSON backup in Profile!',
      };
    }

    if (stateToSave.jobs.length > 0 || stateToSave.shifts.length > 0 || stateToSave.isDemoData) {
      safeLocalStorageRemove(LS_WIPED_MARKER_KEY);
    }

    notifyOtherTabs(serialized.revision ?? monotonicRev);
    return {
      ok: true,
      persistedTo: idbOk ? 'indexeddb' : 'localstorage',
      revision: serialized.revision ?? monotonicRev,
      recordTimestamp: recordVersionScore(serialized).ts,
    };
  };

  const next = writeQueue.then(run, run);
  writeQueue = next.catch(() => undefined);
  return next;
}

/**
 * Synchronous last-chance localStorage flush for `pagehide` when an async IndexedDB write is still
 * in flight during an immediate reload/tab close. Respects LP-07 (never overwrites corrupt JSON),
 * LP-08 (never deletes existing LS on quota error), LP-09 (never clobbers a newer wipe tombstone),
 * and LP-47 (never clobbers a newer revision saved by another tab).
 */
export function flushPendingStateSync(
  state: AppStateData,
  expectedBaseRevision: number
): number | null {
  const wipedRaw = safeLocalStorageGet(LS_WIPED_MARKER_KEY);
  if (wipedRaw !== null) {
    const wipedRev = Number(wipedRaw);
    if (Number.isFinite(wipedRev) && wipedRev > expectedBaseRevision) {
      return null;
    }
  }

  let lsRev = -1;
  const lsRaw = safeLocalStorageGet(LS_FALLBACK_KEY);
  if (lsRaw !== null) {
    try {
      const parsed: unknown = JSON.parse(lsRaw);
      deserializeAppState(parsed);
      lsRev = recordVersionScore(parsed).rev;
    } catch {
      return null;
    }
    if (lsRev > expectedBaseRevision) {
      return null;
    }
  }

  const monotonicRev = Math.max(state.revision ?? 0, lsRev + 1);
  const stateToSave: AppStateData =
    monotonicRev === state.revision ? state : { ...state, revision: monotonicRev };

  const parsedCheck = appStateJsonSchema.safeParse(serializeAppState(stateToSave));
  if (!parsedCheck.success) return null;

  const serialized = parsedCheck.data;
  persistThemeHint(stateToSave.theme);
  const lsOk = safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serialized), false);
  if (!lsOk) return null;

  if (stateToSave.jobs.length > 0 || stateToSave.shifts.length > 0 || stateToSave.isDemoData) {
    safeLocalStorageRemove(LS_WIPED_MARKER_KEY);
  }
  return serialized.revision ?? monotonicRev;
}

/**
 * LP-09: Atomic in-place wipe with explicit tombstone.
 * Never deletes IDB/LS before writing the empty record, so another open tab's `storage` event
 * never sees an empty browser and never resurrects Demo Week ($1,494.75).
 * Propagates real write errors honestly when both IDB and localStorage fail.
 */
export function wipeAllLocalData(
  theme: ThemeId
): Promise<{ state: AppStateData; saveResult: SaveStateResult }> {
  const run = async () => {
    const stored = await readHighestStoredVersion();
    const nextRevision = Math.max(Date.now(), stored.rev + 1);
    const empty: AppStateData = {
      ...createEmptyState(theme),
      isDemoData: false,
      revision: nextRevision,
    };
    const serialized = appStateJsonSchema.parse(serializeAppState(empty));
    persistThemeHint(theme);

    // Record intentional-wipe tombstone BEFORE overwriting primary keys so sibling tabs never re-seed Demo
    const prevWipedMarker = safeLocalStorageGet(LS_WIPED_MARKER_KEY);
    safeLocalStorageSet(LS_WIPED_MARKER_KEY, String(nextRevision), false);

    let idbOk = false;
    try {
      await idbPut(serialized);
      idbOk = true;
    } catch {
      idbOk = false;
    }

    // Overwrite localStorage atomically in-place (no remove-then-set race window!)
    const lsOk = safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serialized), idbOk);

    // If IDB put failed (e.g., corrupted store) while LS succeeded, attempt best-effort IDB cleanup after LS holds empty
    if (!idbOk && lsOk) {
      await idbDelete().catch(() => undefined);
    }

    if (!idbOk && !lsOk) {
      // Restore prior tombstone state so a failed wipe never leaves a dangling wipe marker (BLUE-NEW-04)
      if (prevWipedMarker === null) {
        safeLocalStorageRemove(LS_WIPED_MARKER_KEY);
      } else {
        safeLocalStorageSet(LS_WIPED_MARKER_KEY, prevWipedMarker, false);
      }
      return {
        state: empty,
        saveResult: {
          ok: false,
          persistedTo: 'none' as const,
          error: 'Could not wipe local data — device storage is full or blocked.',
        },
      };
    }

    notifyOtherTabs(nextRevision);

    return {
      state: empty,
      saveResult: {
        ok: true,
        persistedTo: (idbOk ? 'indexeddb' : 'localstorage') as SaveStateResult['persistedTo'],
        revision: nextRevision,
      },
    };
  };

  const next = writeQueue.then(run, run);
  writeQueue = next.catch(() => undefined);
  return next;
}

function localDateStamp(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function triggerBackupDownload(state: AppStateData): void {
  const json = exportAppStateJsonString(state);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lotuspay-backup-${localDateStamp()}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Defer revocation cleanly for async iOS Safari / WebKit downloads (CS-11 / ORANGE-06)
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Rescue export for ErrorBoundary & Profile read-only recovery — dumps raw stored JSON straight
 * from IndexedDB/localStorage without running any pay calculations so user shifts are NEVER trapped.
 */
export async function exportRawRescueBackup(): Promise<boolean> {
  let rawText: string | null = null;
  try {
    const idbRaw = await idbGet();
    if (idbRaw !== null) {
      rawText = typeof idbRaw === 'string' ? idbRaw : JSON.stringify(idbRaw, null, 2);
    }
  } catch {
    // Try localStorage
  }
  if (!rawText) {
    rawText = safeLocalStorageGet(LS_FALLBACK_KEY);
  }
  if (!rawText) return false;

  const blob = new Blob([rawText], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lotuspay-rescue-backup-${localDateStamp()}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

export async function forceResetLocalStorage(): Promise<void> {
  try {
    await idbDelete();
  } catch {
    // ignore
  }
  safeLocalStorageRemove(LS_FALLBACK_KEY);
  safeLocalStorageRemove(LS_WIPED_MARKER_KEY);
}
