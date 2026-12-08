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
const THEME_CACHE_KEY = 'lotuspay_theme_v1';
const SYNC_CHANNEL_NAME = 'lotuspay-sync-v1';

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

function safeLocalStorageSet(key: string, val: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, val);
    return true;
  } catch {
    // If quota exceeded, clear stale mirror so loadAppState never resurrects old data!
    try {
      if (key === LS_FALLBACK_KEY) localStorage.removeItem(key);
    } catch {
      // ignore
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
  safeLocalStorageSet(THEME_CACHE_KEY, theme);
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

function notifyOtherTabs(revision: number): void {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
      ch.postMessage({ type: 'STATE_UPDATED', revision });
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
        if (ev.data?.type === 'STATE_UPDATED') {
          onExternalUpdate();
        }
      };
      cleanups.push(() => ch.close());
    }
  } catch {
    // Fallback to storage event only
  }

  const onStorage = (e: StorageEvent) => {
    if (e.key === LS_FALLBACK_KEY) {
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
  warning?: string;
}

export interface SaveStateResult {
  ok: boolean;
  persistedTo: 'indexeddb' | 'localstorage' | 'none';
  error?: string;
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
      };
    }
    persistThemeHint(idbParsed.theme);
    return {
      state: idbParsed,
      storageMode: 'indexeddb',
      readOnlyRecovery: false,
    };
  }

  if (idbParsed) {
    persistThemeHint(idbParsed.theme);
    return { state: idbParsed, storageMode: 'indexeddb', readOnlyRecovery: false };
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

  // Brand-new device with zero prior data: initialize cleanly with Demo Week
  const demo: AppStateData = { ...createDemoState(), revision: 1 };
  const serialized = appStateJsonSchema.parse(serializeAppState(demo));
  persistThemeHint(demo.theme);

  if (idbAvailable) {
    try {
      await idbPut(serialized);
      safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serialized));
      return { state: demo, storageMode: 'indexeddb', readOnlyRecovery: false };
    } catch {
      // fall through
    }
  }
  if (safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serialized))) {
    return { state: demo, storageMode: 'localstorage', readOnlyRecovery: false };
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
 * Serialized write queue: validates through Zod BEFORE writing, persists to IndexedDB + localStorage,
 * returns honest status (never silently swallows total persistence failure!), and notifies other tabs.
 */
export function saveAppState(state: AppStateData): Promise<SaveStateResult> {
  const run = async (): Promise<SaveStateResult> => {
    const parsedCheck = appStateJsonSchema.safeParse(serializeAppState(state));
    if (!parsedCheck.success) {
      const firstIssue = parsedCheck.error.issues[0]?.message ?? 'Invalid pay data.';
      return {
        ok: false,
        persistedTo: 'none',
        error: `Could not save locally: ${firstIssue}`,
      };
    }

    const serialized = parsedCheck.data;
    persistThemeHint(state.theme);

    let idbOk = false;
    try {
      await idbPut(serialized);
      idbOk = true;
    } catch {
      idbOk = false;
    }

    const lsOk = safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serialized));

    if (!idbOk && !lsOk) {
      return {
        ok: false,
        persistedTo: 'none',
        error:
          'Device storage is full or blocked — changes are only in memory right now. Export a JSON backup in Profile!',
      };
    }

    notifyOtherTabs(serialized.revision ?? 0);
    return {
      ok: true,
      persistedTo: idbOk ? 'indexeddb' : 'localstorage',
    };
  };

  const next = writeQueue.then(run, run);
  writeQueue = next.catch(() => undefined);
  return next;
}

export function wipeAllLocalData(theme: ThemeId): Promise<{ state: AppStateData; saveResult: SaveStateResult }> {
  const run = async () => {
    try {
      await idbDelete();
    } catch {
      // ignore
    }
    safeLocalStorageRemove(LS_FALLBACK_KEY);
    const empty: AppStateData = { ...createEmptyState(theme), revision: Date.now() };
    const serialized = appStateJsonSchema.parse(serializeAppState(empty));
    persistThemeHint(theme);

    let idbOk = false;
    try {
      await idbPut(serialized);
      idbOk = true;
    } catch {
      idbOk = false;
    }
    const lsOk = safeLocalStorageSet(LS_FALLBACK_KEY, JSON.stringify(serialized));
    notifyOtherTabs(serialized.revision ?? 0);

    return {
      state: empty,
      saveResult: {
        ok: idbOk || lsOk,
        persistedTo: (idbOk ? 'indexeddb' : lsOk ? 'localstorage' : 'none') as SaveStateResult['persistedTo'],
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
 * Rescue export for ErrorBoundary — dumps raw stored JSON straight from IndexedDB/localStorage
 * without running any pay calculations so user shifts are NEVER trapped behind a render crash.
 */
export async function exportRawRescueBackup(): Promise<boolean> {
  let rawText: string | null = null;
  try {
    const idbRaw = await idbGet();
    if (idbRaw !== null) rawText = JSON.stringify(idbRaw, null, 2);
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
}
