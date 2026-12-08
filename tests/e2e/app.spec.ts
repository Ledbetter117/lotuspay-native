import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const SHOTS_DIR = join(process.cwd(), 'test-results', 'shots');
mkdirSync(SHOTS_DIR, { recursive: true });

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
  await expect(page.getByTestId('diagnostics-preview')).toContainText('App version: v1.0.0');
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
