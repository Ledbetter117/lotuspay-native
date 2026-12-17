import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createDemoState, exportAppStateJsonString } from '../../src/engine';

const DIST_DIR = resolve(process.cwd(), 'dist');

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

async function nav(page: Page, tab: 'overview' | 'jobs' | 'check' | 'profile', isMobile: boolean) {
  await page.getByTestId(isMobile ? `nav-mobile-${tab}` : `nav-desktop-${tab}`).click();
}

async function readStorage(page: Page): Promise<{ lsRaw: string | null; idbRaw: unknown }> {
  return page.evaluate(async () => {
    const lsRaw = localStorage.getItem('lotuspay_state_v1');
    let idbRaw: unknown = null;
    try {
      idbRaw = await new Promise((resolvePromise, rejectPromise) => {
        const req = indexedDB.open('lotuspay_local_db', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('app_state')) {
            req.result.createObjectStore('app_state');
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('app_state', 'readonly');
          const g = tx.objectStore('app_state').get('primary_v1');
          g.onsuccess = () => resolvePromise(g.result ?? null);
          g.onerror = () => rejectPromise(g.error);
          tx.oncomplete = () => db.close();
        };
        req.onerror = () => rejectPromise(req.error);
      });
    } catch {
      idbRaw = null;
    }
    return { lsRaw, idbRaw };
  });
}

async function seedStorage(
  page: Page,
  opts: { idbValue?: unknown; lsValue?: string | null }
): Promise<void> {
  await page.evaluate(
    async ({ idbVal, lsVal }) => {
      if (lsVal === null) localStorage.removeItem('lotuspay_state_v1');
      else if (lsVal !== undefined) localStorage.setItem('lotuspay_state_v1', lsVal);

      if (idbVal !== undefined) {
        await new Promise<void>((resolvePromise, rejectPromise) => {
          const req = indexedDB.open('lotuspay_local_db', 1);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains('app_state')) {
              req.result.createObjectStore('app_state');
            }
          };
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('app_state', 'readwrite');
            const store = tx.objectStore('app_state');
            if (idbVal === null) store.delete('primary_v1');
            else store.put(idbVal, 'primary_v1');
            tx.oncomplete = () => {
              db.close();
              resolvePromise();
            };
            tx.onerror = () => rejectPromise(tx.error);
          };
          req.onerror = () => rejectPromise(req.error);
        });
      }
    },
    { idbVal: opts.idbValue, lsVal: opts.lsValue }
  );
}

async function startCustomDistServer(
  interceptor?: (reqPath: string, req: IncomingMessage, res: ServerResponse) => boolean
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const reqPath = reqUrl.pathname;
    if (interceptor && interceptor(reqPath, req, res)) return;

    let rel = reqPath.replace(/^\/+/, '');
    if (!rel) rel = 'index.html';
    const filePath = resolve(DIST_DIR, rel);
    if (!filePath.startsWith(DIST_DIR) || !existsSync(filePath) || !statSync(filePath).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = extname(filePath);
    res.writeHead(200, {
      'Content-Type': MIME_BY_EXT[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(readFileSync(filePath));
  });

  await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', () => resolvePromise()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind local dist server');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/`,
    close: () => new Promise<void>((resolvePromise) => server.close(() => resolvePromise())),
  };
}

test('LP-07 + B-02b: readOnlyRecovery exports raw corrupt bytes, Cancel preserves store, and failed restore keeps recovery fenced', async ({
  page,
}, testInfo) => {
  const isMobile = testInfo.project.name.includes('phone');
  await page.goto('/');
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  const corruptRecord = {
    schemaVersion: 1,
    corruptMarker: 'precious-corrupt-nurse-ledger',
    jobs: [{ id: 'cedar-icu', name: 'Cedar Valley ICU (PRICELESS)' }],
    shifts: [{ id: 's1', jobId: 'ORPHAN_JOB', date: '2026-11-20', startTime: '07:00', endTime: '19:00' }],
  };
  await seedStorage(page, {
    idbValue: corruptRecord,
    lsValue: JSON.stringify(corruptRecord),
  });

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Welcome to LotusPay' })).toBeVisible();
  await expect(page.locator('[role="alert"]').first()).toContainText('read-only recovery');

  // 1. Add first job attempt blocked during readOnlyRecovery MUST keep editor open (no draft loss!)
  await page.getByTestId('welcome-add-first-job-btn').click();
  await page.locator('#job-name').fill('Draft Preserved ICU');
  await page.locator('#job-base-rate').fill('50.00');
  await page.getByTestId('save-job-btn').click();
  await expect(page.getByTestId('job-editor-form')).toBeVisible();
  await expect(page.locator('#job-name')).toHaveValue('Draft Preserved ICU');

  // 2. Profile exposes raw rescue export and NEVER exports an empty {jobs:[], shifts:[]} shell
  await nav(page, 'profile', isMobile);
  await expect(page.getByRole('button', { name: /Export Raw Rescue Backup/i })).toBeVisible();
  const [rescueDl] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-backup-btn').click(),
  ]);
  const dlPath = await rescueDl.path();
  expect(dlPath).toBeTruthy();
  const rescueText = readFileSync(dlPath!, 'utf8');
  expect(rescueText).toContain('precious-corrupt-nurse-ledger');
  expect(rescueText).toContain('Cedar Valley ICU (PRICELESS)');

  // 3. Clicking "Load example week" during readOnlyRecovery opens confirmation; Cancel preserves corrupt IDB + LS!
  await nav(page, 'overview', isMobile);
  await page.getByRole('button', { name: /Load example week/i }).click();
  await expect(page.getByTestId('recovery-confirm-dialog')).toBeVisible();
  await page.getByTestId('recovery-confirm-cancel-btn').click();
  await expect(page.getByTestId('recovery-confirm-dialog')).toHaveCount(0);

  const afterCancel = await readStorage(page);
  expect((afterCancel.idbRaw as { corruptMarker?: string })?.corruptMarker).toBe(
    'precious-corrupt-nurse-ledger'
  );
  expect(afterCancel.lsRaw).toContain('precious-corrupt-nurse-ledger');

  // 3b. G-RES-03: Clicking "Start fresh" during readOnlyRecovery opens confirmation; Cancel preserves corrupt IDB + LS!
  await page.getByTestId('welcome-start-fresh-btn').click();
  await expect(page.getByTestId('recovery-confirm-dialog')).toBeVisible();
  await expect(page.getByTestId('recovery-confirm-proceed-btn')).toContainText('Overwrite & Start Fresh');
  await page.getByTestId('recovery-confirm-cancel-btn').click();
  await expect(page.getByTestId('recovery-confirm-dialog')).toHaveCount(0);

  const afterStartFreshCancel = await readStorage(page);
  expect((afterStartFreshCancel.idbRaw as { corruptMarker?: string })?.corruptMarker).toBe(
    'precious-corrupt-nurse-ledger'
  );
  expect(afterStartFreshCancel.lsRaw).toContain('precious-corrupt-nurse-ledger');

  // 4. B-02b: If storage write fails during recovery restore, readOnlyRecovery MUST stay true!
  await nav(page, 'profile', isMobile);
  await page.evaluate(() => {
    const origPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () {
      throw new DOMException('Simulated IDB write failure', 'QuotaExceededError');
    };
    const origSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === 'lotuspay_state_v1') {
        throw new DOMException('Simulated LS quota failure', 'QuotaExceededError');
      }
      return origSet.call(this, k, v);
    };
    (window as unknown as { __restoreOrigPut?: unknown }).__restoreOrigPut = origPut;
  });

  const validBackup = exportAppStateJsonString(createDemoState());
  await page.getByTestId('import-backup-input').setInputFiles({
    name: 'restore.json',
    mimeType: 'application/json',
    buffer: Buffer.from(validBackup),
  });
  await expect(page.getByText(/Read-only recovery mode:/i)).toBeVisible();
  await expect(page.getByRole('button', { name: /Export Raw Rescue Backup/i })).toBeVisible();
  await expect(page.getByText(/Could not save restored backup/i)).toBeVisible();

  // 5. B-02b + LP-09 + BLUE-NEW-04: Total wipe write failure MUST surface error, NEVER clear readOnlyRecovery, NEVER toast wiped, and NEVER leave a dangling wipe tombstone!
  await page.getByTestId('wipe-data-start-btn').click();
  await page.getByTestId('wipe-data-confirm-btn').click();
  await expect(page.getByText(/Read-only recovery mode:/i)).toBeVisible();
  await expect(page.getByText(/Could not wipe local data/i).first()).toBeVisible();
  await expect(page.getByText('All local data wiped.')).toHaveCount(0);
  const danglingTombstone = await page.evaluate(() => localStorage.getItem('lotuspay_wiped_v1'));
  expect(danglingTombstone).toBeNull();
});

test('LP-08: localStorage QuotaExceededError with IndexedDB unavailable preserves existing localStorage copy', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
  });

  await page.goto('/');
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  // Make a user edit so localStorage holds $1,046.75
  await page.getByTestId('shift-row-shift-b-sat').getByRole('button', { name: /Delete shift/i }).click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,046.75');
  await page.waitForTimeout(250);

  const lsBefore = await page.evaluate(() => localStorage.getItem('lotuspay_state_v1'));
  expect(lsBefore).toBeTruthy();

  // Trigger QuotaExceededError on next write while IDB is unavailable
  await page.evaluate(() => {
    const origSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === 'lotuspay_state_v1') {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      return origSet.call(this, k, v);
    };
  });
  await page.getByTestId('quick-theme-btn').click();
  await page.waitForTimeout(250);

  // Existing localStorage copy MUST NOT be deleted!
  const lsAfter = await page.evaluate(() => localStorage.getItem('lotuspay_state_v1'));
  expect(lsAfter).toBe(lsBefore);

  // Reloading must preserve the nurse's $1,046.75 state (never reset to $1,494.75 Demo Week!)
  await page.reload();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,046.75');
});

test('LP-09 + LP-47 + LP-49: 2-tab wipe stays empty across reload, stale tab never clobbers delete, IDB heals corrupt LS, and multi-item Undo restores double-delete', async ({
  context,
}, testInfo) => {
  const isMobile = testInfo.project.name.includes('phone');

  // 1. LP-09: 2-tab wipe keeps both tabs empty (Welcome / $0.00, NEVER resurrecting $1,494.75 Demo!)
  const tabA = await context.newPage();
  await tabA.goto('/');
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  const tabB = await context.newPage();
  await tabB.goto('/');
  await expect(tabB.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  await nav(tabB, 'profile', isMobile);
  await tabB.getByTestId('wipe-data-start-btn').click();
  await tabB.getByTestId('wipe-data-confirm-btn').click();

  await expect(tabA.getByRole('heading', { name: 'Welcome to LotusPay' })).toBeVisible({
    timeout: 5000,
  });

  await tabB.reload();
  await expect(tabB.getByRole('heading', { name: 'Welcome to LotusPay' })).toBeVisible();
  await tabA.reload();
  await expect(tabA.getByRole('heading', { name: 'Welcome to LotusPay' })).toBeVisible();

  const wipedStore = await readStorage(tabB);
  expect((wipedStore.idbRaw as { jobs?: unknown[]; isDemoData?: boolean })?.jobs).toEqual([]);
  expect((wipedStore.idbRaw as { isDemoData?: boolean })?.isDemoData).toBe(false);

  // 2. LP-49: Rapid double-delete multi-item Undo restores BOTH shifts cleanly
  await tabA.getByRole('button', { name: /Load example week/i }).click();
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  await tabA.getByTestId('shift-row-shift-b-sat').getByRole('button', { name: /Delete shift/i }).click();
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,046.75');
  await tabA.getByTestId('shift-row-shift-a-mon').getByRole('button', { name: /Delete shift/i }).click();
  await expect(tabA.getByTestId('combined-gross-total')).not.toHaveText('$1,046.75');

  await tabA.getByTestId('toast-undo-btn').click();
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,046.75');
  await tabA.getByTestId('toast-undo-btn').click();
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  // 3. LP-49: IDB-valid + LS-corrupt eagerly heals localStorage on load
  await seedStorage(tabA, { lsValue: '{CORRUPT_MIRROR_JSON' });
  await tabA.reload();
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,494.75');
  const healedStore = await readStorage(tabA);
  expect(healedStore.lsRaw).not.toBe('{CORRUPT_MIRROR_JSON');
  expect(healedStore.lsRaw).toContain('"schemaVersion":1');

  // 4. LP-47: Equal-revision stale concurrent tab MUST NOT silently clobber Tab A's shift delete
  const staleTab = await context.newPage();
  await staleTab.addInitScript(() => {
    const origAdd = window.addEventListener.bind(window);
    window.addEventListener = (type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
      if (type === 'storage') return;
      return origAdd(type, fn, opts);
    };
    (window as unknown as { BroadcastChannel?: unknown }).BroadcastChannel = undefined;
  });
  await staleTab.goto('/');
  await expect(staleTab.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  // Tab A deletes shift-b-sat -> $1,046.75
  await tabA.getByTestId('shift-row-shift-b-sat').getByRole('button', { name: /Delete shift/i }).click();
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,046.75');
  await tabA.waitForTimeout(250);

  // Stale tab (still on old revision) toggles dark mode -> conflict guard must sync instead of clobbering!
  await staleTab.getByTestId('quick-theme-btn').click();
  await staleTab.waitForTimeout(350);

  await tabA.reload();
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,046.75');

  await staleTab.close();
  await tabB.close();
  await tabA.close();
});

test('BLUE-NEW-01: 2 rapid mutations in a stale tab after Tab A deletes a shift never overwrite Tab A delete', async ({
  context,
}) => {
  const tabA = await context.newPage();
  await tabA.goto('/');
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  const staleTab = await context.newPage();
  await staleTab.addInitScript(() => {
    const origAdd = window.addEventListener.bind(window);
    window.addEventListener = (
      type: string,
      fn: EventListenerOrEventListenerObject,
      opts?: boolean | AddEventListenerOptions
    ) => {
      if (type === 'storage') return;
      return origAdd(type, fn, opts);
    };
    (window as unknown as { BroadcastChannel?: unknown }).BroadcastChannel = undefined;
  });
  await staleTab.goto('/');
  await expect(staleTab.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  // Tab A deletes shift-b-sat -> persisted $1,046.75
  await tabA.getByTestId('shift-row-shift-b-sat').getByRole('button', { name: /Delete shift/i }).click();
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,046.75');
  await tabA.waitForTimeout(300);

  // Stale Tab B fires 2 rapid back-to-back mutations in the same JS tick before the first save resolves:
  // 1) delete shift-a-mon (also pushes to undo stack) + 2) toggle dark mode
  await staleTab.evaluate(() => {
    const delBtn = document.querySelector(
      '[data-testid="shift-row-shift-a-mon"] button[aria-label*="Delete shift"]'
    ) as HTMLButtonElement | null;
    const themeBtn = document.querySelector('[data-testid="quick-theme-btn"]') as HTMLButtonElement | null;
    delBtn?.click();
    themeBtn?.click();
  });

  // Conflict barrier must reconcile staleTab to Tab A's $1,046.75, clear stale undo, and preserve Tab A's delete
  await expect(staleTab.getByTestId('combined-gross-total')).toHaveText('$1,046.75', { timeout: 5000 });
  await expect(staleTab.getByTestId('shift-row-shift-a-mon')).toBeVisible();
  await expect(staleTab.getByTestId('shift-row-shift-b-sat')).toHaveCount(0);
  await expect(staleTab.getByTestId('toast-undo-btn')).toHaveCount(0);

  // Reload Tab A to prove storage was NEVER overwritten by stale Tab B's 2nd click
  await tabA.reload();
  await expect(tabA.getByTestId('combined-gross-total')).toHaveText('$1,046.75');
  await expect(tabA.getByTestId('shift-row-shift-b-sat')).toHaveCount(0);

  await staleTab.close();
  await tabA.close();
});

test('LP-28 + LP-45: visiting /manifest.webmanifest does not poison offline shell and /deep/nested/route renders offline', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.waitForTimeout(300);

  // Visit non-HTML manifest.webmanifest directly online
  await page.goto('/manifest.webmanifest');
  await page.waitForTimeout(250);

  // Go offline -> reloading / must STILL boot full interactive UI (LP-28)
  await context.setOffline(true);
  await page.goto('/');
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  // Offline deep nested missing route must ALSO boot full interactive UI instead of blank screen (LP-45)
  await page.goto('/deep/nested/route');
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');
  await context.setOffline(false);
});

test('LP-29 + B-04b: flaky 503 during SW update preserves working offline cache, and failed SW registration never reports false offline-ready', async ({
  browser,
}, testInfo) => {
  const isMobile = testInfo.project.name.includes('phone');
  const origSw = readFileSync(join(DIST_DIR, 'sw.js'), 'utf8');
  let swOverride: string | null = null;
  let failMainJs = false;
  let failManifest404 = false;
  let failSwScript = false;

  const srv = await startCustomDistServer((reqPath, _req, res) => {
    if (failSwScript && reqPath === '/sw.js') {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('SW unavailable');
      return true;
    }
    if (failManifest404 && reqPath === '/precache-manifest.json') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Manifest missing');
      return true;
    }
    if (swOverride && reqPath === '/sw.js') {
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(swOverride);
      return true;
    }
    if (failMainJs && reqPath.includes('/assets/index-') && reqPath.endsWith('.js')) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Simulated flaky Wi-Fi 503');
      return true;
    }
    return false;
  });

  try {
    // Part A (LP-29): Install working SW, then trigger flaky 503 update -> old working cache MUST survive offline!
    const ctx1 = await browser.newContext(
      isMobile ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : {}
    );
    const page1 = await ctx1.newPage();
    await page1.goto(srv.baseUrl);
    await expect(page1.getByTestId('combined-gross-total')).toHaveText('$1,494.75');
    await page1.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page1.waitForTimeout(400);

    // Verify Profile truthfully reports Online (offline-ready) once controller + verified cache are active
    await nav(page1, 'profile', isMobile);
    await expect(page1.locator('section').filter({ hasText: 'On-Device Privacy' })).toContainText(
      'Online (offline-ready)'
    );
    const workingCaches = await page1.evaluate(() => caches.keys());
    expect(workingCaches.length).toBeGreaterThan(0);
    const originalCacheName = workingCaches[0]!;

    // Trigger flaky SW v2 where assets/index-*.js returns 503 during install
    failMainJs = true;
    swOverride = origSw.replace(
      /const CACHE_NAME = '[^']+';/,
      "const CACHE_NAME = 'lotuspay-cache-flaky-v2';"
    );
    await page1.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
    });
    await page1.waitForTimeout(1000);

    const cachesAfterFlaky = await page1.evaluate(() => caches.keys());
    expect(cachesAfterFlaky).toContain(originalCacheName);
    expect(cachesAfterFlaky).not.toContain('lotuspay-cache-flaky-v2');

    // Part A2 (BLUE-NEW-02): If precache-manifest.json returns 404 (falling back to FALLBACK_SHELL without JS/CSS),
    // activate MUST NOT purge the prior working cache!
    failMainJs = false;
    failManifest404 = true;
    swOverride = origSw.replace(
      /const CACHE_NAME = '[^']+';/,
      "const CACHE_NAME = 'lotuspay-cache-manifest404-v3';"
    );
    await page1.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      await reg?.update();
    });
    await page1.waitForTimeout(1000);
    const cachesAfterManifest404 = await page1.evaluate(() => caches.keys());
    expect(cachesAfterManifest404).toContain(originalCacheName);
    failManifest404 = false;

    // Go offline and reload -> app STILL boots completely from surviving working cache!
    await ctx1.setOffline(true);
    await page1.reload();
    await expect(page1.getByTestId('combined-gross-total')).toHaveText('$1,494.75');
    await ctx1.close();

    // Part B (B-04b): When SW registration fails, Profile NEVER shows false-green "Online (offline-ready)" or stays stuck on "Caching"
    failMainJs = false;
    swOverride = null;
    failSwScript = true;
    const ctx2 = await browser.newContext(
      isMobile ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : {}
    );
    const page2 = await ctx2.newPage();
    await page2.goto(srv.baseUrl);
    await expect(page2.getByTestId('combined-gross-total')).toHaveText('$1,494.75');
    await nav(page2, 'profile', isMobile);
    await expect(page2.locator('section').filter({ hasText: 'On-Device Privacy' })).toContainText(
      'Online (offline cache unavailable)',
      { timeout: 5000 }
    );
    await ctx2.close();
  } finally {
    await srv.close();
  }
});

test('LP-30 + LP-31 + LP-32 + LP-44 + LP-46 + LP-49 + W-02: 390x844 mobile inputs >=16px, 52-char wrap, 0 PII crash leak, 0 CSP violations, archived UX, touch targets, and OFL-1.1.txt served', async ({
  page,
}, testInfo) => {
  const isMobile = testInfo.project.name.includes('phone');
  test.skip(!isMobile, 'Dedicated 390x844 mobile viewport & compliance canary');

  const cspViolations: Array<{ directive: string; blockedURI: string }> = [];
  await page.addInitScript(() => {
    const w = window as unknown as {
      __cspViolations?: Array<{ directive: string; blockedURI: string }>;
      __copiedDiag?: string | null;
      __throwsLeft?: number;
    };
    w.__cspViolations = [];
    window.addEventListener('securitypolicyviolation', (e) => {
      w.__cspViolations!.push({
        directive: e.effectiveDirective || e.violatedDirective,
        blockedURI: e.blockedURI,
      });
    });

    w.__copiedDiag = null;
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (txt: string) => {
          w.__copiedDiag = txt;
        },
      },
      configurable: true,
    });

    // Arm a controlled ErrorBoundary crash test on demand
    const origBigToStr = BigInt.prototype.toString;
    w.__throwsLeft = 0;
    BigInt.prototype.toString = function (...args) {
      if ((w.__throwsLeft ?? 0) > 0) {
        w.__throwsLeft!--;
        throw new Error('Cedar ICU 55.75 2026-12-12 123456789 $1,494.75');
      }
      return origBigToStr.apply(this, args);
    };
  });

  await page.goto('/');
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  // 1. LP-44: Zero CSP securitypolicyviolation events on load
  const initialCsp = await page.evaluate(
    () => (window as unknown as { __cspViolations?: Array<{ directive: string; blockedURI: string }> }).__cspViolations ?? []
  );
  cspViolations.push(...initialCsp);
  expect(cspViolations, `Unexpected CSP violations: ${JSON.stringify(cspViolations)}`).toEqual([]);

  // 2. W-02 + WP-1: OFL-1.1.txt, THIRD-PARTY-NOTICES.txt, and PRIVACY.txt are served cleanly & precached (20 URLs)
  const oflResp = await page.request.get('/OFL-1.1.txt');
  expect(oflResp.status()).toBe(200);
  const oflBody = await oflResp.text();
  expect(oflBody).toContain('SIL OPEN FONT LICENSE Version 1.1');
  expect(oflBody).toContain('The Inter Project Authors');
  expect(oflBody).toContain('The Plus Jakarta Sans Project Authors');

  const noticesResp = await page.request.get('/THIRD-PARTY-NOTICES.txt');
  expect(noticesResp.status()).toBe(200);
  const noticesBody = await noticesResp.text();
  expect(noticesBody).toContain('tailwindcss');
  expect(noticesBody).toContain('Feather Icons');
  expect(noticesBody).toContain('Reserved Font Name');

  const privacyResp = await page.request.get('/PRIVACY.txt');
  expect(privacyResp.status()).toBe(200);
  const privacyBody = await privacyResp.text();
  expect(privacyBody).toContain('7 days');
  expect(privacyBody).toContain('Zero Outbound Network Calls or Telemetry');
  expect(privacyBody).toContain('NSPrivacyTracking = false');

  const precacheResp = await page.request.get('/precache-manifest.json');
  expect(precacheResp.status()).toBe(200);
  const precacheJson = (await precacheResp.json()) as { urls: string[] };
  expect(precacheJson.urls).toContain('OFL-1.1.txt');
  expect(precacheJson.urls).toContain('THIRD-PARTY-NOTICES.txt');
  expect(precacheJson.urls).toContain('PRIVACY.txt');
  expect(precacheJson.urls.length).toBe(20);

  // Helper to verify every visible <input> (non-checkbox/non-file) and <select> computes to >= 16px (LP-31)
  const assertAllInputsAtLeast16px = async (screenLabel: string) => {
    const undersized = await page.evaluate(() => {
      const els = [...document.querySelectorAll('input, select')];
      const bad: Array<{ tag: string; id: string; fontSize: number }> = [];
      for (const el of els) {
        if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'file' || el.type === 'hidden')) {
          continue;
        }
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        const fs = parseFloat(style.fontSize);
        if (fs < 16) {
          bad.push({ tag: el.tagName.toLowerCase(), id: el.id || el.getAttribute('aria-label') || '', fontSize: fs });
        }
      }
      return bad;
    });
    expect(undersized, `${screenLabel} had inputs/selects < 16px: ${JSON.stringify(undersized)}`).toEqual([]);
  };

  // Helper to assert real 390px viewport width with ZERO horizontal expansion (LP-32)
  const assertNoOverflow390 = async (screenLabel: string) => {
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(
      metrics.scrollWidth,
      `${screenLabel} expanded horizontally past 390px: ${JSON.stringify(metrics)}`
    ).toBeLessThanOrEqual(390);
  };

  // 3. LP-31 + LP-49: Check ShiftModal inputs >=16px AND "Add custom tag" button >=44x44px
  await page.getByTestId('add-shift-hero-btn').click();
  await expect(page.getByTestId('shift-modal')).toBeVisible();
  await page.getByTestId('shift-tag-pill-charge').click();
  await assertAllInputsAtLeast16px('ShiftModal');
  const addTagBox = await page.getByRole('button', { name: 'Add custom tag' }).boundingBox();
  expect(addTagBox?.width ?? 0).toBeGreaterThanOrEqual(44);
  expect(addTagBox?.height ?? 0).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Escape');

  // 4. LP-31: Check CheckPayTab inputs >=16px
  await nav(page, 'check', true);
  await assertAllInputsAtLeast16px('CheckPayTab');

  // 5. LP-31 + LP-32: Create 52-char unbroken job name, verify ALL Job Editor + Rule Builder inputs >=16px & scrollWidth <= 390 everywhere!
  await nav(page, 'jobs', true);
  await page.getByTestId('add-job-btn').click();
  const longUnbrokenName = 'CedarRegionalMedicalCenterIntensiveCareUnitNightRole'; // 52 unbroken chars
  expect(longUnbrokenName.length).toBe(52);
  await page.locator('#job-name').fill(longUnbrokenName);
  await page.locator('#job-employer').fill(longUnbrokenName);
  await page.locator('#job-base-rate').fill('48.50');
  await page.getByTestId('preset-weekend-frimon-btn').click();
  await assertAllInputsAtLeast16px('JobsTab Editor + Rule Builder');
  await assertNoOverflow390('JobsTab Editor with 52-char unbroken name');
  await page.getByTestId('rule-builder-panel').getByRole('button', { name: 'Cancel' }).click();
  await page.getByTestId('save-job-btn').click();
  await assertNoOverflow390('JobsTab List with 52-char unbroken name');

  // Edit the new 52-char job again to verify editor header + employer group select don't expand past 390px!
  await page.getByRole('button', { name: 'Edit Job & Rules' }).last().click();
  await assertNoOverflow390('JobsTab Re-edit with 52-char unbroken name');
  await page.getByRole('button', { name: 'Back to jobs' }).click();

  await nav(page, 'overview', true);
  await assertNoOverflow390('Overview with 52-char unbroken name');

  // 6. LP-46: Archive ALL jobs -> empty week must NOT trap user on Welcome card, and Profile keeps archived deductions visible!
  await nav(page, 'jobs', true);
  const archiveButtons = page.getByRole('button', { name: 'Archive' });
  while ((await archiveButtons.count()) > 0) {
    await archiveButtons.first().click();
  }
  await assertNoOverflow390('JobsTab Archived List with 52-char unbroken name');

  await nav(page, 'overview', true);
  await page.getByRole('button', { name: 'Next period' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome to LotusPay' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Previous period' })).toBeVisible();
  await expect(page.getByTestId('jump-latest-shift-btn')).toBeVisible();

  await nav(page, 'profile', true);
  await page.getByTestId('toggle-net-profile').click();
  await assertAllInputsAtLeast16px('ProfileSettingsTab');
  await assertNoOverflow390('ProfileSettingsTab with archived 52-char job');
  await expect(page.getByTestId('deduction-row-job-a-icu')).toBeVisible();
  await expect(page.getByTestId('about-disclaimer-card')).toBeVisible();
  await expect(page.getByTestId('about-disclaimer-card')).toContainText('AS IS');
  await expect(page.getByTestId('safari-itp-notice')).toContainText('7 days');
  await expect(page.getByTestId('ofl-license-link')).toHaveAttribute('href', './OFL-1.1.txt');
  await expect(page.getByTestId('third-party-notices-link')).toHaveAttribute('href', './THIRD-PARTY-NOTICES.txt');
  await expect(page.getByTestId('privacy-policy-link')).toHaveAttribute('href', './PRIVACY.txt');
  await page.locator('#profile-state').selectOption('AK');
  await expect(page.getByTestId('state-daily-ot-notice')).toBeVisible();
  await assertNoOverflow390('ProfileSettingsTab with AK statutory daily-OT notice');
  await page.locator('#profile-state').selectOption('IA');
  await expect(page.getByTestId('state-daily-ot-notice')).toHaveCount(0);

  // 7. LP-30: Trigger real ErrorBoundary crash containing "Cedar ICU 55.75 2026-12-12 123456789 $1,494.75" -> 0 PII in screen OR copied diagnostics!
  await nav(page, 'overview', true);
  await page.getByTestId('jump-latest-shift-btn').click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  await page.evaluate(() => {
    (window as unknown as { __throwsLeft?: number }).__throwsLeft = 10;
  });
  await page.getByRole('button', { name: 'Previous period' }).click();
  await expect(page.getByRole('heading', { name: 'LotusPay paused safely' })).toBeVisible({
    timeout: 5000,
  });

  const onScreenDetail = (await page.getByTestId('error-boundary-safe-detail').textContent()) || '';
  await page.getByRole('button', { name: /Copy Support Diagnostics/i }).click();
  await page.waitForTimeout(150);
  const copiedDiag =
    (await page.evaluate(() => (window as unknown as { __copiedDiag?: string | null }).__copiedDiag)) || '';

  for (const sensitive of ['Cedar', 'ICU', '55.75', '2026-12-12', '123456789', '1,494.75']) {
    expect(onScreenDetail, `ErrorBoundary screen leaked "${sensitive}"`).not.toContain(sensitive);
    expect(copiedDiag, `Copied diagnostics leaked "${sensitive}"`).not.toContain(sensitive);
  }
  expect(copiedDiag).toContain('Error code:');
});

test('ORANGE-r2-04: tagTimeNeeded (LP-18) and baseRateNeeded (LP-20) show Known gross subtotal, banners, JobDetail alerts, and never "Incomplete ( unset)"', async ({
  page,
}, testInfo) => {
  const isMobile = testInfo.project.name.includes('phone');
  const demo = createDemoState();
  const baseJob = demo.jobs[0]!;
  const tagTimeJob = {
    ...baseJob,
    id: 'job-tag-time',
    name: 'Overnight Tag RN',
    employerGroupId: 'emp-tag-time',
    rateHistory: [
      { effectiveDate: '2026-11-01', baseRateCents: 4000n },
      { effectiveDate: '2026-11-17', baseRateCents: 6000n },
    ],
    payRules: [
      {
        id: 'cb-rule',
        name: 'Call-back',
        kind: 'tag_multiplier' as const,
        tagKey: 'callback',
        multiplierBps: 15000n,
        stacking: 'stack' as const,
        includeInRegularRate: true,
      },
    ],
  };
  const baseRateJob = {
    ...baseJob,
    id: 'job-base-rate',
    name: 'Pre-Rate History RN',
    employerGroupId: 'emp-base-rate',
    rateHistory: [{ effectiveDate: '2026-12-01', baseRateCents: 4500n }],
    payRules: [],
  };
  const shifts = [
    {
      id: 'sh-tag-time',
      jobId: tagTimeJob.id,
      date: '2026-11-16',
      startTime: '19:00',
      endTime: '07:00',
      unpaidBreakMinutes: 0,
      tags: [{ tagKey: 'callback', label: 'Call-back', minutes: 240 }],
      status: 'worked' as const,
    },
    {
      id: 'sh-base-rate',
      jobId: baseRateJob.id,
      date: '2026-11-16',
      startTime: '07:00',
      endTime: '19:00',
      unpaidBreakMinutes: 0,
      tags: [],
      status: 'worked' as const,
    },
  ];

  await page.goto('/');
  await nav(page, 'profile', isMobile);
  await page.getByTestId('import-backup-input').setInputFiles({
    name: 'incomplete-reasons.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      exportAppStateJsonString({
        ...demo,
        jobs: [tagTimeJob, baseRateJob],
        shifts,
        paychecks: [],
        isDemoData: false,
      })
    ),
  });

  await nav(page, 'overview', isMobile);
  await expect(page.getByRole('region', { name: 'Pay summary hero' })).toContainText('Known gross subtotal');
  await expect(page.getByTestId('base-rate-banner')).toBeVisible();
  await expect(page.getByTestId('tag-time-banner')).toBeVisible();
  await expect(page.getByTestId('job-card-job-tag-time')).toContainText('Known subtotal · tag time needed');
  await expect(page.getByTestId('job-card-job-tag-time')).not.toContainText('Incomplete ( unset)');
  await expect(page.getByTestId('job-card-job-base-rate')).toContainText('Known subtotal · base rate needed');
  await expect(page.getByTestId('job-card-job-base-rate')).not.toContainText('Incomplete ( unset)');

  // JobDetailModal surfaces both issues cleanly
  await page.getByTestId('job-card-job-tag-time').click();
  await expect(page.getByTestId('job-detail-modal')).toContainText('Known gross subtotal');
  await expect(page.getByTestId('job-detail-tag-time-alert')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByTestId('job-card-job-base-rate').click();
  await expect(page.getByTestId('job-detail-modal')).toContainText('Known gross subtotal');
  await expect(page.getByTestId('job-detail-base-rate-alert')).toBeVisible();
  await page.keyboard.press('Escape');
});
