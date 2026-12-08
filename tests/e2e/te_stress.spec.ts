import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const FIXTURE_PATH = join(process.cwd(), 'tests', 'te-stress', 'ed_2month_fixture.json');
const SHOTS_DIR = join(process.cwd(), 'test-results', 'te-stress-shots');
mkdirSync(SHOTS_DIR, { recursive: true });

async function nav(page: Page, tab: 'overview' | 'jobs' | 'check' | 'profile', isMobile: boolean) {
  await page.getByTestId(isMobile ? `nav-mobile-${tab}` : `nav-desktop-${tab}`).click();
}

test('2-month ED multi-hospital browser stress & destructive input torture (ZERO-DEFECT PASS)', async ({
  page,
  context,
}, testInfo) => {
  const isMobile = testInfo.project.name.includes('phone');
  const tag = isMobile ? 'phone' : 'desktop';

  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => pageErrors.push(e.message));

  await page.goto('/');
  await expect(page.getByTestId('combined-gross-total')).toBeVisible();

  // 1. IMPORT 2-MONTH ED SCHEDULE (July-August 2026) via Profile JSON Restore UI
  await nav(page, 'profile', isMobile);
  await page.getByTestId('import-backup-input').setInputFiles(FIXTURE_PATH);

  // TKT-002 + P1-BLK-2 VERIFICATION: Overview jumps to a clean 14-day window containing Aug 2026 worked shifts
  // (NEVER stranded on $0.00 Nov 2026, AND Prev/Next steps non-overlapping 14-day spans matching "2 weeks"!)
  await nav(page, 'overview', isMobile);
  const labelAfterImport = await page.getByTestId('period-basis-label').textContent();
  const grossAfterImport = await page.getByTestId('combined-gross-total').textContent();
  console.log(`[TE-UI-${tag}] Immediately after importing Jul-Aug ED backup: period="${labelAfterImport}", gross="${grossAfterImport}"`);
  expect(labelAfterImport).toBe('Aug 10–23, 2026');
  expect(grossAfterImport).not.toBe('$0.00');
  await expect(page.getByRole('button', { name: '2 weeks' })).toHaveAttribute('aria-pressed', 'true');
  // Stepping Previous period must land on non-overlapping Jul 27 – Aug 9, 2026!
  await page.getByRole('button', { name: 'Previous period' }).click();
  await expect(page.getByTestId('period-basis-label')).toHaveText('Jul 27 – Aug 9, 2026');
  await page.getByRole('button', { name: 'Next period' }).click();
  await expect(page.getByTestId('period-basis-label')).toHaveText('Aug 10–23, 2026');

  // 2. Earned / Mo lands DIRECTLY on August 2026 (0 clicks back needed!)
  await page.getByRole('tab', { name: 'Earned / Mo' }).click();
  await expect(page.getByTestId('period-basis-label')).toHaveText('Earned in August 2026');
  const augGross = await page.getByTestId('combined-gross-total').textContent();
  const augOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(augOverflow, `${tag} Earned August horizontal overflow`).toBe(true);
  await page.screenshot({ path: join(SHOTS_DIR, `${tag}-te-01-earned-aug.png`), fullPage: true });

  // Step back 1 month -> July 2026 (July 4th holiday + unset Float rule + overlaps + cancelled shifts!)
  await page.getByRole('button', { name: 'Previous period' }).click();
  await expect(page.getByTestId('period-basis-label')).toHaveText('Earned in July 2026');
  const julGross = await page.getByTestId('combined-gross-total').textContent();
  console.log(`[TE-UI-${tag}] Earned July=${julGross}, Earned Aug=${augGross}`);
  await page.screenshot({ path: join(SHOTS_DIR, `${tag}-te-02-earned-jul.png`), fullPage: true });

  // TKT-005 VERIFICATION: Cancelled shifts toggle on Overview AND WCAG 2.2 AA axe-core WHILE expanded!
  const toggleCancelledBtn = page.getByTestId('toggle-cancelled-shifts-btn');
  await expect(toggleCancelledBtn).toBeVisible();
  await toggleCancelledBtn.click();
  await expect(page.getByText(/Cancelled/i).first()).toBeVisible();

  // WCAG 2.2 AA axe-core under heavy full-month multi-hospital load (with cancelled shifts visible!)
  const axeJul = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const julSevere = axeJul.violations.filter(
    (v) => v.impact === 'critical' || v.impact === 'serious' || v.impact === 'moderate'
  );
  expect(julSevere, `A11Y violations on July ED load (cancelled visible): ${JSON.stringify(julSevere.map((v) => v.id))}`).toEqual([]);
  await toggleCancelledBtn.click();

  // Open every single hospital's JobDetailModal on July and check it renders cleanly & closes via Escape
  for (const jid of ['hosp-rural', 'hosp-city', 'hosp-travel']) {
    await page.getByTestId(`job-card-${jid}`).click();
    await expect(page.getByTestId('job-detail-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('job-detail-modal')).toHaveCount(0);
  }

  // Switch to Paid / Mo for July & August
  await page.getByRole('tab', { name: 'Paid / Mo' }).click();
  await expect(page.getByTestId('period-basis-label')).toHaveText('Paid in July 2026');
  const paidJul = await page.getByTestId('combined-gross-total').textContent();
  await page.getByRole('button', { name: 'Next period' }).click();
  await expect(page.getByTestId('period-basis-label')).toHaveText('Paid in August 2026');
  const paidAug = await page.getByTestId('combined-gross-total').textContent();
  console.log(`[TE-UI-${tag}] Paid July=${paidJul}, Paid Aug=${paidAug}`);

  // 3. DESTRUCTIVE INPUT TORTURE: JobsTab (bad times, bad dates, huge numbers, continuous weekend span preset)
  await nav(page, 'jobs', isMobile);
  await page.getByTestId('edit-job-btn-hosp-rural').click();
  await page.getByRole('button', { name: '+ Night diff' }).click();
  await page.locator('#rule-start').fill('7pm');
  await page.getByTestId('confirm-add-rule-btn').click();
  await expect(page.getByTestId('job-editor-form')).toContainText(/Invalid HH:MM/i);

  // Invalid calendar date 2026-02-31 in Holiday rule
  await page.getByRole('button', { name: '+ Holiday' }).click();
  await page.locator('#rule-hdates').fill('2026-02-31');
  await page.getByTestId('confirm-add-rule-btn').click();
  await expect(page.getByTestId('job-editor-form')).toContainText(/Non-existent calendar date/i);

  // Protective guard: saving job while a rule draft is still open alerts instead of silently discarding it!
  await page.getByTestId('save-job-btn').click();
  await expect(page.getByTestId('job-editor-form')).toContainText(/open pay-rule box/i);
  await page.getByTestId('rule-builder-panel').getByRole('button', { name: 'Cancel' }).click();

  // Huge payday offset (999) clamps to 31
  await page.locator('#job-payday-offset').fill('999');
  await expect(page.locator('#job-payday-offset')).toHaveValue('31');

  // Edit current base rate on Rural ED -> verify saves cleanly
  await page.locator('#job-base-rate').fill('37.00');
  await page.getByTestId('save-job-btn').click();
  await expect(page.getByTestId('jobs-list-hosp-rural')).toContainText('$37.00/hr');

  // 4. DESTRUCTIVE INPUT TORTURE: ShiftModal (break 999 -> 480, identical 07:00-07:00 warning TKT-008, tag hours 50 rejected)
  await nav(page, 'overview', isMobile);
  await page.getByTestId('add-shift-hero-btn').click();
  await expect(page.getByTestId('shift-modal')).toBeVisible();
  await page.locator('#shift-start').fill('07:00');
  await page.locator('#shift-end').fill('07:00');
  await expect(page.getByTestId('shift-24h-warning')).toBeVisible();
  await page.locator('#shift-end').fill('19:00');
  await expect(page.getByTestId('shift-24h-warning')).toHaveCount(0);

  await page.locator('#shift-break').fill('999');
  await expect(page.locator('#shift-break')).toHaveValue('480');
  await page.getByTestId('shift-tag-pill-charge').click();
  await page.locator('#tag-hrs-charge').fill('50');
  await page.getByTestId('save-shift-btn').click();
  await expect(page.getByTestId('shift-modal')).toContainText(/cannot exceed 24 hours/i);
  await page.keyboard.press('Escape');

  // 5. DESTRUCTIVE INPUT TORTURE: CheckPayTab (reversed dates + comma/dollar currency parsing)
  await nav(page, 'check', isMobile);
  await page.locator('#chk-start').fill('2026-07-31');
  await page.locator('#chk-end').fill('2026-07-01');
  await page.getByTestId('check-pay-actual-input').fill('$1,000.00');
  await expect(page.getByText(/start date must be on or before end date/i)).toBeVisible();

  await page.locator('#chk-start').fill('2026-07-01');
  await page.locator('#chk-end').fill('2026-07-31');
  await page.getByTestId('check-pay-actual-input').fill('$1,000.00');
  await expect(page.getByTestId('check-pay-result')).toBeVisible();

  // 6. DESTRUCTIVE INPUT TORTURE: Profile (out-of-range withholding %, corrupt JSON upload)
  await nav(page, 'profile', isMobile);
  await page.locator('#net-fed').fill('999');
  await page.locator('#net-fed').blur();
  await expect(page.getByText(/Enter a percentage between 0% and 60%/i)).toBeVisible();
  await expect(page.locator('#net-fed')).not.toHaveValue('999');

  await page.locator('#net-state').fill('999');
  await page.locator('#net-state').blur();
  await expect(page.getByText(/Enter a percentage between 0% and 20%/i)).toBeVisible();
  await expect(page.locator('#net-state')).not.toHaveValue('999');

  // Upload corrupt JSON -> rejects cleanly without crashing or losing the 2-month ED schedule!
  await page.getByTestId('import-backup-input').setInputFiles({
    name: 'corrupt.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{bad json'),
  });
  await expect(page.getByText(/Could not restore backup/i)).toBeVisible();

  // 7. TKT-001 VERIFICATION: REAL OFFLINE RELOAD WITH FULL 2-MONTH ED SCHEDULE -> ZERO 503 / ZERO CONSOLE ERRORS!
  await page.evaluate(async () => {
    if ('serviceWorker' in navigator) await navigator.serviceWorker.ready;
  });
  await page.reload();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('combined-gross-total')).toBeVisible();
  await context.setOffline(false);

  expect(consoleErrors, `Console errors (must be 0, including zero 503!): ${consoleErrors.join('; ')}`).toEqual([]);
  expect(pageErrors, `Page errors: ${pageErrors.join('; ')}`).toEqual([]);
});
