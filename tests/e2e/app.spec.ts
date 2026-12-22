import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createDemoState, exportAppStateJsonString, type Shift } from '../../src/engine';

const SHOTS_DIR = join(process.cwd(), 'test-results', 'shots');
mkdirSync(SHOTS_DIR, { recursive: true });

test('a conflicting imported overtime pool stays incomplete until an explicit employer setting resolves it', async ({ page }, testInfo) => {
  const state = createDemoState();
  const b = { ...state.jobs[0]!, id: 'policy-b', name: 'Weekend nursing', payRules: [] };
  const a = { ...b, id: 'policy-a', name: 'Archived nursing', archived: true, overtimePolicy: 'none' as const };
  const shifts: Shift[] = ['16', '17', '18', '19', '20'].map(day => ({
    id: 's-' + day, jobId: b.id, date: '2026-11-' + day, startTime: '08:00', endTime: '18:00',
    unpaidBreakMinutes: 0, tags: [], status: 'worked',
  }));
  const isMobile = testInfo.project.name.includes('phone');
  await page.goto('/');
  await navigateTab(page, 'profile', isMobile);
  await page.getByTestId('import-backup-input').setInputFiles({ name: 'pool.json', mimeType: 'application/json',
    buffer: Buffer.from(exportAppStateJsonString({ ...state, jobs: [a, b], shifts, paychecks: [] })) });
  await navigateTab(page, 'overview', isMobile);
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$2,000.00');
  await expect(page.getByTestId('overtime-pool-banner')).toContainText('Conflicting overtime policy');
  await page.getByTestId('job-card-policy-b').click();
  await page.getByRole('button', { name: 'Edit overtime settings' }).click();
  await page.getByTestId('save-job-btn').click();
  await expect(page.getByRole('alert')).toContainText('Separate employer');
  await page.getByTestId('job-employer-group-select').selectOption('__SEPARATE__');
  await page.getByTestId('save-job-btn').click();
  await navigateTab(page, 'overview', isMobile);
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$2,200.00');
  await expect(page.getByTestId('overtime-pool-banner')).toHaveCount(0);
  await navigateTab(page, 'jobs', isMobile);
  await page.getByTestId('edit-job-btn-policy-b').click();
  await page.getByTestId('job-employer-group-select').selectOption(a.employerGroupId);
  await expect(page.locator('#job-ot')).toHaveValue('flsa_40');
  await page.getByTestId('save-job-btn').click();
  await expect(page.getByRole('alert')).toContainText('Conflicting overtime policy');
  await page.locator('#job-ot').selectOption('none');
  await page.getByTestId('save-job-btn').click();
  await navigateTab(page, 'overview', isMobile);
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$2,000.00');
  await expect(page.getByTestId('overtime-pool-banner')).toHaveCount(0);
});

test('a nurse can resolve a boundary break, edit it and reopen the correct amount offline', async ({ page, context }, testInfo) => {
  const state = createDemoState();
  const job = { ...state.jobs[0]!, payRules: [] };
  const shift = (date: string, startTime: string, endTime: string, unpaidBreakMinutes = 0): Shift =>
    ({ id: date, jobId: job.id, date, startTime, endTime, unpaidBreakMinutes, status: 'worked', tags: [] });
  const shifts = ['16', '17', '18', '19'].map(d => shift('2026-11-' + d, '08:00', '18:00'));
  shifts.push(shift('2026-11-22', '20:00', '08:00', 30));
  const isMobile = testInfo.project.name.includes('phone');
  await page.goto('/');
  await navigateTab(page, 'profile', isMobile);
  await page.getByTestId('import-backup-input').setInputFiles({ name: 'boundary.json', mimeType: 'application/json',
    buffer: Buffer.from(exportAppStateJsonString({ ...state, jobs: [job], shifts, paychecks: [] })) });
  await navigateTab(page, 'overview', isMobile);
  await page.getByRole('tab', { name: 'Earned / Mo' }).click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$2,060.00');
  await page.getByTestId('break-time-banner').getByRole('button').click();
  await page.getByRole('button', { name: 'Add break time' }).click();
  await page.getByLabel('Break start', { exact: true }).fill('22:00');
  await page.getByTestId('save-shift-btn').click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$2,130.00');
  await expect(page.getByTestId('break-time-banner')).toHaveCount(0);
  await page.getByTestId('shift-row-2026-11-22').getByRole('button', { name: /Edit shift/ }).click();
  await page.getByLabel('Break start', { exact: true }).fill('02:00');
  await page.getByTestId('save-shift-btn').click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$2,140.00');
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('tab', { name: 'Earned / Mo' }).click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$2,140.00');
});

async function navigateTab(page: Page, tab: 'overview' | 'jobs' | 'check' | 'profile', isMobile: boolean) {
  const testId = isMobile ? `nav-mobile-${tab}` : `nav-desktop-${tab}`;
  await page.getByTestId(testId).click();
}

async function expectAccessible(page: Page, label: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const actionable = results.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious' || v.impact === 'moderate'
  );
  expect(
    actionable,
    `${label} had WCAG 2.2 AA violations: ${JSON.stringify(
      actionable.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length })),
      null,
      2
    )}`
  ).toEqual([]);
}

test('full multi-employer RN workflow, WCAG 2.2 AA a11y, focus trap, Undo, in-place rule edit, offline PWA reload, and persistence', async ({
  page,
  context,
}, testInfo) => {
  const isMobile = testInfo.project.name.includes('phone');
  const tag = isMobile ? 'phone' : 'desktop';

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const outboundRequests: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith('http://127.0.0.1:4179') && !url.startsWith('blob:') && !url.startsWith('data:')) {
      outboundRequests.push(url);
    }
  });

  // 1. Open app & verify canonical demo week ($1,494.75) + zero horizontal overflow + instant share bars
  await page.goto('/');
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');
  await expect(page.getByTestId('scheduled-forecast-pill')).toContainText('+$510.00');
  await expect(page.getByTestId('period-basis-label')).toHaveText('Nov 16–22, 2026');
  await expect(page.getByTestId('job-share-bars')).toContainText('$1,046.75');
  await expect(page.getByTestId('job-share-bars')).toContainText('$448.00');

  const noOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1
  );
  expect(noOverflow, 'No horizontal overflow on initial load').toBe(true);

  await page.screenshot({ path: join(SHOTS_DIR, `${tag}-01-overview-lotus-dawn.png`), fullPage: true });
  await expectAccessible(page, `${tag} Overview (Lotus Dawn)`);

  // 2. Progressive disclosure + Focus Trap + Escape key dismissal on JobDetailModal
  await page.getByTestId('job-card-job-a-icu').click();
  await expect(page.getByTestId('job-detail-modal')).toBeVisible();
  await expect(page.getByTestId('job-detail-gross')).toHaveText('$1,046.75');
  await expect(page.getByTestId('job-detail-modal')).toContainText('$48.00');
  await expect(page.getByTestId('job-detail-modal')).toContainText('$18.75');
  // Verify Shift+Tab wraps inside modal (WAI-ARIA focus trap)
  await page.keyboard.press('Shift+Tab');
  const focusInsideModal = await page.evaluate(() => {
    const modal = document.querySelector('[data-testid="job-detail-modal"]');
    return Boolean(modal && modal.contains(document.activeElement));
  });
  expect(focusInsideModal, 'Modal focus trap keeps focus inside JobDetailModal').toBe(true);
  await page.getByTestId('job-detail-modal').getByRole('button', { name: /Night differential/i }).click();
  await expect(page.getByTestId('job-detail-modal')).toContainText('19:00–07:00');
  await expectAccessible(page, `${tag} JobDetailModal`);
  if (isMobile) {
    await page.screenshot({ path: join(SHOTS_DIR, `${tag}-02-job-detail-modal.png`) });
  }
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('job-detail-modal')).toHaveCount(0);

  // 3. Step back one week to verify Job C FLSA weighted overtime ($2,860.00)
  await page.getByRole('button', { name: 'Previous period' }).click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$2,860.00');
  await page.getByRole('button', { name: 'Next period' }).click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  // 4. Verify Earned in Month vs Paid in Month separation
  await page.getByRole('tab', { name: 'Earned / Mo' }).click();
  await expect(page.getByTestId('period-basis-label')).toHaveText('Earned in November 2026');
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$4,354.75');

  await page.getByRole('tab', { name: 'Paid / Mo' }).click();
  await expect(page.getByTestId('period-basis-label')).toHaveText('Paid in November 2026');
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$3,906.75');

  await page.getByRole('tab', { name: 'Pay Period' }).click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  // 5. Check My Pay ($440.00 with comma/dollar sign -> -$8.00, names Charge RN $8.00, save + note + delete + Undo!)
  await navigateTab(page, 'check', isMobile);
  await page.getByTestId('check-pay-demo-btn').click();
  await expect(page.getByTestId('check-pay-expected')).toHaveText('$448.00');
  await expect(page.getByTestId('check-pay-actual')).toHaveText('$440.00');
  await expect(page.getByTestId('check-pay-diff')).toHaveText('−$8.00');
  await expect(page.getByTestId('check-pay-cause-1')).toContainText('Charge RN ($8.00)');
  // Test "$440.00" with $ sign + saving note & verifying note renders
  await page.getByTestId('check-pay-actual-input').fill('$440.00');
  await page.locator('#chk-notes').fill('Missing 4h charge on stub');
  await page.getByTestId('save-paycheck-btn').click();
  await expect(page.getByText('Missing 4h charge on stub')).toBeVisible();
  await page.screenshot({ path: join(SHOTS_DIR, `${tag}-03-check-pay.png`), fullPage: true });
  await expectAccessible(page, `${tag} Check Pay`);

  // 6. Unset Flip tag honesty test + ShiftModal a11y + Delete & Undo safety
  await navigateTab(page, 'overview', isMobile);
  await page.getByTestId('shift-row-shift-b-sat').getByRole('button', { name: /Edit shift/i }).click();
  await expect(page.getByTestId('shift-modal')).toBeVisible();
  await expectAccessible(page, `${tag} ShiftModal`);
  await page.getByTestId('shift-tag-pill-flip').click();
  await expect(page.getByTestId('shift-modal')).toContainText('rule not set');
  await page.getByTestId('save-shift-btn').click();

  await expect(page.getByTestId('incomplete-rule-banner')).toBeVisible();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  // Delete shift + Undo restores exact total!
  await page.getByTestId('shift-row-shift-b-sat').getByRole('button', { name: /Delete shift/i }).click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,046.75');
  await page.getByTestId('toast-undo-btn').click();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,494.75');

  // 7. Configure Flip +$20/hr rule, edit it in-place (S3-W1), & verify Employer OT Grouping select
  await navigateTab(page, 'jobs', isMobile);
  await expectAccessible(page, `${tag} Jobs List`);
  await page.getByTestId('edit-job-btn-job-b-agency').click();
  await expectAccessible(page, `${tag} Job Editor`);
  const empSelect = page.getByTestId('job-employer-group-select');
  await empSelect.selectOption('emp-riverside');
  await expect(empSelect).toHaveValue('emp-riverside');
  await empSelect.selectOption('__SEPARATE__');
  await expect(empSelect).toHaveValue('__SEPARATE__');

  await page.getByTestId('preset-flip-hourly-btn').click();
  await page.getByTestId('confirm-add-rule-btn').click();
  // Edit newly added Flip rule in-place without deleting it!
  await page.getByRole('button', { name: /Edit rule Flip pay/i }).click();
  await expect(page.getByTestId('rule-builder-panel')).toContainText('Edit pay rule');
  await page.getByTestId('confirm-add-rule-btn').click();
  await page.getByTestId('save-job-btn').click();

  await navigateTab(page, 'overview', isMobile);
  await expect(page.getByTestId('incomplete-rule-banner')).toHaveCount(0);
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,654.75');

  // 8. Profile: toggle Optional Net Take-Home + Zero-PII Diagnostics + verify ALL 4 botanical Lotus themes + a11y + 1-tap Dark Mode toggle!
  await navigateTab(page, 'profile', isMobile);
  await page.getByTestId('toggle-net-profile').click();
  await page.getByTestId('copy-diagnostics-btn').click();
  await expect(page.getByTestId('diagnostics-preview')).toContainText('App version: v1.1.0');
  await expect(page.getByTestId('diagnostics-preview')).not.toContainText('Riverside');
  await expectAccessible(page, `${tag} Profile (Lotus Dawn)`);

  await page.getByTestId('theme-card-lavender-lotus').click();
  await navigateTab(page, 'overview', isMobile);
  await expect(page.getByTestId('combined-net-estimate')).toBeVisible();
  await page.screenshot({ path: join(SHOTS_DIR, `${tag}-06-overview-lavender-lotus.png`), fullPage: true });
  await expectAccessible(page, `${tag} Overview (Lavender Lotus)`);

  // Verify 1-tap Moon/Sun toggle switches Lavender -> Moonlit Lotus -> back to Lavender!
  await page.getByTestId('quick-theme-btn').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'moonlit-lotus');
  await page.getByTestId('quick-theme-btn').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'lavender-lotus');

  await navigateTab(page, 'profile', isMobile);
  await page.getByTestId('theme-card-jade-pond').click();
  await navigateTab(page, 'overview', isMobile);
  await page.screenshot({ path: join(SHOTS_DIR, `${tag}-04-overview-jade-pond.png`), fullPage: true });
  await expectAccessible(page, `${tag} Overview (Jade Pond)`);

  await navigateTab(page, 'profile', isMobile);
  await page.getByTestId('theme-card-moonlit-lotus').click();
  await navigateTab(page, 'overview', isMobile);
  await page.screenshot({ path: join(SHOTS_DIR, `${tag}-05-overview-moonlit-lotus.png`), fullPage: true });
  await expectAccessible(page, `${tag} Overview (Moonlit Lotus)`);

  // 9. Wait for Service Worker precache ready, then test REAL OFFLINE RELOAD (PWA boot offline!)
  await page.evaluate(async () => {
    if ('serviceWorker' in navigator) {
      await navigator.serviceWorker.ready;
    }
  });
  await page.reload();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,654.75');

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,654.75');
  await expect(page.getByTestId('combined-net-estimate')).toBeVisible();
  await context.setOffline(false);

  // 10. Export JSON Backup -> Wipe All Local Data -> Restore Backup round-trip
  await navigateTab(page, 'profile', isMobile);
  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('export-backup-btn').click();
  const download = await downloadPromise;
  const backupPath = join(SHOTS_DIR, `${tag}-backup.json`);
  await download.saveAs(backupPath);

  await page.getByTestId('wipe-data-start-btn').click();
  await page.getByTestId('wipe-data-confirm-btn').click();
  await navigateTab(page, 'overview', isMobile);
  await expect(page.getByRole('heading', { name: 'Welcome to LotusPay' })).toBeVisible();

  await navigateTab(page, 'profile', isMobile);
  await page.getByTestId('import-backup-input').setInputFiles(backupPath);
  await navigateTab(page, 'overview', isMobile);
  await expect(page.getByTestId('combined-gross-total')).toHaveText('$1,654.75');

  // 11. Zero runtime errors & zero outbound requests!
  expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
  expect(pageErrors, `Page errors: ${pageErrors.join('; ')}`).toEqual([]);
  expect(outboundRequests, `Unexpected outbound network requests: ${outboundRequests.join('; ')}`).toEqual([]);
});

test('nurse-first ?install=1 iPhone Safari guide, persistent banner dismissal, and offline Share App QR modal pass WCAG 2.2 AA across themes', async ({
  page,
  context,
}, testInfo) => {
  const isMobile = testInfo.project.name.includes('phone');
  const tag = isMobile ? 'phone' : 'desktop';
  const outboundRequests: string[] = [];

  page.on('request', (req) => {
    const url = req.url();
    if (!url.startsWith('http://127.0.0.1:4179') && !url.startsWith('blob:') && !url.startsWith('data:')) {
      outboundRequests.push(url);
    }
  });

  // 1. Visiting /?install=1 opens the zero-jargon 3-step Safari Home Screen guided modal
  await page.goto('/?install=1');
  const installModal = page.getByTestId('install-guide-modal');
  await expect(installModal).toBeVisible();
  await expect(installModal).toContainText('Save LotusPay to Your iPhone (No App Store Needed)');
  await expect(installModal).toContainText('Add to Home Screen');
  await expectAccessible(page, `${tag} InstallGuideModal (Lotus Dawn)`);
  if (isMobile) {
    await page.screenshot({ path: join(SHOTS_DIR, `${tag}-07-install-guide-modal.png`) });
  }

  // Dismissing cleans ?install=1 from URL and persists in localStorage across reload
  await page.getByTestId('install-guide-dismiss-btn').click();
  await expect(installModal).toHaveCount(0);
  await expect(page.getByTestId('install-guide-banner')).toHaveCount(0);
  expect(page.url()).not.toContain('install=1');

  await page.reload();
  await expect(page.getByTestId('install-guide-modal')).toHaveCount(0);
  await expect(page.getByTestId('install-guide-banner')).toHaveCount(0);

  // 2. Open Share App QR modal from top header button (works 100% offline with zero network requests!)
  await page.evaluate(async () => {
    if ('serviceWorker' in navigator) await navigator.serviceWorker.ready;
  });
  await context.setOffline(true);
  await page.getByTestId('header-share-app-btn').click();
  const shareModal = page.getByTestId('share-app-modal');
  await expect(shareModal).toBeVisible();
  await expect(shareModal).toContainText('Share LotusPay With Another Nurse');
  await expect(shareModal).toContainText('never your shifts, hospitals, or pay rates');
  await expect(page.getByTestId('share-app-qr-svg')).toBeVisible();
  await expect(page.getByTestId('share-app-qr-svg')).toHaveAttribute(
    'aria-label',
    /https:\/\/ledbetter117\.github\.io\/lotuspay-native\/\?install=1/
  );
  await expectAccessible(page, `${tag} ShareAppModal Offline (Lotus Dawn)`);
  if (isMobile) {
    await page.screenshot({ path: join(SHOTS_DIR, `${tag}-08-share-app-qr-modal.png`) });
  }

  await page.getByTestId('share-modal-copy-btn').click();
  await expect(page.getByTestId('share-modal-feedback')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(shareModal).toHaveCount(0);
  await context.setOffline(false);

  // 3. Switch to Moonlit Lotus dark mode and open Share App QR modal from Profile card -> verify WCAG 2.2 AA
  await navigateTab(page, 'profile', isMobile);
  await expect(page.getByTestId('profile-share-app-card')).toBeVisible();
  await page.getByTestId('theme-card-moonlit-lotus').click();
  await page.getByTestId('profile-share-app-btn').click();
  await expect(page.getByTestId('share-app-modal')).toBeVisible();
  await expectAccessible(page, `${tag} ShareAppModal (Moonlit Lotus)`);
  await page.getByTestId('share-app-close-btn').click();
  await expect(page.getByTestId('share-app-modal')).toHaveCount(0);

  expect(outboundRequests, `Unexpected outbound requests: ${outboundRequests.join('; ')}`).toEqual([]);
});
