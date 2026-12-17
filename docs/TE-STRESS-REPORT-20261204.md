# LotusPay — 2-Month ED Evaluation T&E Stress Test & Issue Ticket Register

> **Archived Historical Snapshot — Superseded (`2026-12-13`):**
> This report records a point-in-time **Web-only** T&E stress run executed on **2026-12-04** against the earlier `v1.0.0` browser PWA baseline. The `GO` verdict below applies solely to that 2026-12-04 Web-only snapshot and is **superseded** by the **2026-12-13 full-stack audit and remediation** covering the Web PWA, native iOS Swift packages and app, Windows EAS kit, release packaging, and CI gates. Do not treat this archived report as a current full-stack release sign-off.

- **Date:** 2026-12-04
- **Target Repo:** `lotuspay` (initial probe baseline `8b2c4a8`, closed at hardened release)
- **Synthetic Source Calendars (Read-Only):** External synthetic ED shift-calendar simulation files (`sample_01_clean.gold.json`, `sample_05_clean.gold.json`, `sample_13_clean.gold.json`, `sample_17_clean.gold.json`)
- **Generated Stress Fixture:** `tests/te-stress/ed_2month_fixture.json` (deterministic seed `20261204`, 62 days: `2026-07-01` – `2026-08-31`)
- **Harnesses Executed:**
  - Engine adversarial probes: `npx vitest run tests/te-stress/ed_two_month_probes.test.ts` (7/7 probes executed)
  - Live browser chaos & torture: `npx playwright test tests/e2e/te_stress.spec.ts` (`phone-390x844` + `desktop-1280x800`)

---

## 1. Simulation Setup — 3 Market-Variable Hospitals (2 Months, 49 Shifts)

| Hospital | Market Tier | Base Rate | Cadence & Payday | OT Policy | Break Policy | Active Pay Rules | Assigned Shifts |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Prairie View Rural ED** | Rural IA CAH | `$34.50/hr` → `$36.25/hr` (Aug 1 raise) | Biweekly (+5d) | FLSA § 7(j) 8-and-80 | `midpoint` | Evening `+$2.25`, Night `+$3.75`, Weekend `+$2.00`, Charge `+$1.75`, Flip `+$15`, Holiday `1.5×` (Jul 4) | 16 (1 unset `Float` tag) |
| **Metro Valley ED** | Metro City IA Level-1 | `$44.75/hr` | Weekly (+5d, **Sun** start) | FLSA >40h | `non_window_first` | Night `+$5.25` (**majority >=50%**), Weekend `+$3.50`, Charge `+$2.50`, Flip **`1.5× base`**, Holiday `1.5×` | 16 |
| **Pacific Crest Travel ED** | Travel Contract CA | `$78.50/hr` | Semimonthly (`1–15`/`16–end`, +4d) | CA Daily + 7th-day | `proportional` | Night `+$6.00` vs Crisis Flip `+$22.00` (**non-stacking group**), Charge `+$3.00`, Call-back `$150` flat, Holiday `1.5×` | 17 |

**Shift Mix:** `49` total (`40` worked, `7` scheduled Aug 25–31 forecast, `2` cancelled; `12` Flip, `2` Charge, `1` unset Float; real cross-hospital overlaps preserved).

### 2-Month Conservation & Health Telemetry (What Held Strong)
- **Full 62-Day Gross Conservation:**
  - `Earned July 2026`: **`$16,305.89`** (`256h`, `1` overlap flagged, `incomplete=true` for unset `Float`)
  - `Earned August 2026`: **`$11,844.42`** (`179h`, scheduled forecast **`+$5,787.44`**, `2` overlaps flagged)
  - `Sum(Earned Jul + Earned Aug)` = **`$28,150.31`** === `Full 62-day window` (**`$28,150.31`**) === `Sum(Paid Jul $9,654.05 + Paid Aug $16,330.46 + Paid Sep $2,165.80)` (**`$28,150.31`**) — **zero 1-cent drift!**
- **Destructive UI Input Torture (All Defended Cleanly):**
  - Rejected `"7pm"` rule time, `"2026-02-31"` holiday date, `50h` tag hours, reversed Check Pay dates, and corrupt `"{bad json"` backup upload without crash or state loss.
  - Clamped `paydayOffsetDays: 999 → 31`, `unpaidBreakMinutes: 999 → 480`, `federalWithholding: 999 → 60%`, `stateWithholding: 999 → 20%`, and saved multi-rate-history base rate edits (`$37.00/hr`) cleanly.
- **Accessibility & Layout Under Full 2-Month Load:**
  - `0` page errors, `0` horizontal overflow on `390×844` phone and `1280×800` desktop, `0` critical/serious/moderate `@axe-core/playwright` WCAG 2.2 AA violations on heavy 23-shift monthly views.

---

## 2. Opened Issue Tickets (10 Real Findings to Fix in Next QA Wave)

### P1 — High Severity (4 Tickets)

#### `TKT-001` — Offline PWA Precache Stampede (`81` Concurrent Fetches) Causes `503` Console Errors on Offline Reload
- **Severity:** `P1` (High — Live Playwright Failure!)
- **Observed In:** `tests/e2e/te_stress.spec.ts` (both `phone-390x844` and `desktop-1280x800` failed with 4× `"Failed to load resource: the server responded with a status of 503 ()"` during offline reload).
- **Root Cause:** `vite.config.ts:13-16` puts all 81 files (including 70+ unused cyrillic/greek/vietnamese & legacy `.woff` font variants from `@fontsource`) into `dist/precache-manifest.json`. `public/sw.js:18-27` fires all 81 `fetch()` calls concurrently in one unbounded `Promise.all` and silently swallows individual failures in `.catch(() => {})`. When the browser switches offline, dropped font assets return `503`.
- **Expected Fix:** Emit only essential runtime assets (`.html`, `.js`, `.css`, `.svg`, `.webmanifest`, and `-latin-*.woff2`) into `precache-manifest.json` (~12 files) AND precache sequentially / in bounded batches (e.g., 4 at a time) with 1 retry so offline reload achieves `0` console errors reliably.

#### `TKT-002` — Backup Restore Leaves Nurse Stranded on Stale Date Window Showing `$0.00`
- **Severity:** `P1` (High — Real User Data Visibility Trap)
- **Observed In:** `tests/e2e/te_stress.spec.ts` — immediately after restoring `ed_2month_fixture.json` (July–August 2026, `$28,150.31`), Overview remained pinned to **`Nov 16–22, 2026`** and displayed **`$0.00` ("No shifts logged in this window yet")**.
- **Root Cause:** `src/App.tsx:66-68, 249-254` (`handleImportBackup`) never updates `windowStart`, `windowEnd`, or `yearMonth` to match the imported shifts' dates.
- **Expected Fix:** On backup import (and on initial load when non-demo shifts exist outside the default week), automatically align `windowStart`/`windowEnd`/`yearMonth` to the week/month of the most recent non-cancelled shift, and add a quick `"Jump to latest shift"` / `"Today"` shortcut on Overview.

#### `TKT-003` — Cannot Model Standard Continuous Multi-Day Hospital Weekend Differential (`Fri 19:00 → Mon 07:00`) as One Rule
- **Severity:** `P1` (High — Common Real-World RN Payroll Rule)
- **Observed In:** `tests/te-stress/ed_two_month_probes.test.ts` Probe 2 — setting `daysOfWeek: [5, 6, 0, 1]`, `windowStartMin: 1140 (19:00)`, `windowEndMin: 420 (07:00)` gives **Saturday `07:00–19:00` = `0` minutes (`$0.00`)** and erroneously gives **Friday `00:00–07:00` = `420` minutes**!
- **Root Cause:** `src/engine/calculator.ts:111-130` checks `daysOfWeek` and daily clock window independently rather than supporting a continuous weekly span (`weekSpanStartDay`/`Min` → `weekSpanEndDay`/`Min`, e.g., `Fri 19:00 → Mon 07:00`, 60 continuous hours).
- **Expected Fix:** Add continuous weekly-span support (`kind: 'time_window'` optional `spanStartDay`/`spanEndDay` or dedicated `weekly_span` mode) with a 1-tap `"+ Weekend (Fri 19:00–Mon 07:00)"` preset in `JobsTab.tsx`.

#### `TKT-004` — Duplicate Case-Insensitive Shift Tags Double-Pay in Engine
- **Severity:** `P1` (High — Pay Accuracy Bug)
- **Observed In:** `tests/te-stress/ed_two_month_probes.test.ts` Probe 3 — a shift carrying `[{ tagKey: 'charge', minutes: 240 }, { tagKey: 'CHARGE', minutes: 240 }]` emits **2 Charge RN lines** (`$20.00` instead of `$10.00`).
- **Root Cause:** `src/engine/calculator.ts:435-520` iterates `shift.tags` without deduplicating by `normalizeTagKey(tag.tagKey)`, and `src/engine/schema.ts` permits duplicate normalized tag keys on import.
- **Expected Fix:** Deduplicate `shift.tags` by `normalizeTagKey(tag.tagKey)` inside `calculateShiftDetail` (merging/taking max minutes cleanly or keeping first) AND reject/deduplicate duplicate tag keys in `schema.ts`.

---

### P2 — Medium Severity (5 Tickets)

#### `TKT-005` — Cancelled Shifts Vanish Permanently With No UI Way to View, Un-Cancel, or Delete
- **Severity:** `P2` (Medium — Unrecoverable User Action)
- **Observed In:** `tests/e2e/te_stress.spec.ts` — the 2 cancelled shifts in `ed_2month_fixture.json` are completely invisible in the app. Marking any shift `Cancelled` in `ShiftModal` hides it permanently with zero UI recovery path.
- **Root Cause:** `src/components/OverviewTab.tsx:83-85` hard-filters `if (s.status === 'cancelled') return false;`.
- **Expected Fix:** Show a subtle `"Show cancelled (N)"` toggle chip above the shift list whenever cancelled shifts exist in the period, rendering them dimmed with `"Cancelled (excluded)"` badge and Edit/Delete actions so nurses can un-cancel or remove them.

#### `TKT-006` — `Check My Pay` Misses 30-Minute Auto Meal Deductions on Overtime (`1.5×`/`2.0×`) Shifts & Mid-Period Raises
- **Severity:** `P2` (Medium — Diagnostic Accuracy)
- **Observed In:** `tests/te-stress/ed_two_month_probes.test.ts` Probe 4a — on Rural ED (Hospital 8-and-80, `$34.50/hr`), a 12h shift with an auto-deducted 30m lunch loses **`$26.01`** (overtime + differential impact), NOT straight-time `$17.25`. `comparePaycheck` fails to flag the 30-minute meal deduction (`caughtMeal = false`).
- **Root Cause:** `src/engine/reconcile.ts:144-169` only checks multiples of `0.5h × workedCalcs[0].baseRateCents` (`1.0×` straight time on the first shift's base rate).
- **Expected Fix:** When `zeroBreakShifts.length > 0`, also simulate/test `1.5×` weighted regular rate (when `overtimeMinutes > 0n`) and check every distinct base rate in `zeroBreakShifts` (handling mid-period raises!).

#### `TKT-007` — Multi-Week Custom `pay_period` Window Under-Scales Per-Paycheck Fixed Deductions
- **Severity:** `P2` (Medium — Net Estimator Accuracy)
- **Observed In:** `tests/te-stress/ed_two_month_probes.test.ts` Probe 4b — evaluating `Metro Valley ED` (weekly cadence, `$85/wk` fixed pre-tax deduction) over a 14-day custom `pay_period` (`2026-07-05..2026-07-18`) deducts `$85` only once (`$149.44`) instead of twice (`$234.44`).
- **Root Cause:** `src/engine/calculator.ts:1084-1094` only runs the overlapping pay-period counter when `options.basis === 'earned_month'`.
- **Expected Fix:** Count distinct pay periods of `job` overlapping `[windowStart, windowEnd]` for `basis === 'pay_period'` too whenever the window spans `> 1` pay period of that job.

#### `TKT-008` — Identical Start & End Time (`07:00`–`07:00`) Silently Bills a 24-Hour Shift as "Overnight"
- **Severity:** `P2` (Medium — Typo Guardrail)
- **Observed In:** `tests/te-stress/ed_two_month_probes.test.ts` Probe 5 — `startTime: "07:00"`, `endTime: "07:00"` silently computes `24h` (`$1,956.00` on Travel ED), while `src/components/ShiftModal.tsx:78` displays the misleading `"Overnight shift — automatically continues into next morning"` pill.
- **Expected Fix:** Distinguish `startTime === endTime` in `ShiftModal.tsx` with a prominent amber warning banner: `"Start and end time are identical — this calculates as a full 24-hour shift. Confirm if intentional."`

#### `TKT-009` — Overview `Pay Period` Navigation Is Hardcoded to 7-Day Monday–Sunday Steps
- **Severity:** `P2` (Medium — Multi-Cadence UX)
- **Observed In:** `src/App.tsx:148-154` — stepping `< Prev / Next >` on `Pay Period` always shifts by `7` days even when the nurse's primary jobs are biweekly (14 days), semimonthly (`1–15`/`16–end`), or use a Sunday workweek.
- **Expected Fix:** Add a compact `1 wk` / `2 wk` / `Job period` selector (or snap to the selected job's actual pay-period window) alongside `< Prev / Next >` on `Pay Period` view.

---

### P3 — Low Severity / UX Polish (1 Ticket)

#### `TKT-010` — Busy Monthly Shift List (23+ Shifts) Lacks Quick Job Filter & Phone Toast Overlaps Warning Card
- **Severity:** `P3` (Low — Usability Polish)
- **Observed In:** `test-results/te-stress-shots/phone-te-02-earned-jul.png` and `desktop-te-01-earned-aug.png` — scrolling 24 mixed-hospital shift cards on a phone works with `0` overflow, but adding quick job-filter chips (`All` | per-hospital) and making the toast tap-to-dismiss cleanly avoids visual overlap with top/bottom alert banners.

---

## 3. Resolution Ledger — Multi-Pass Independent QA & Hardening (`GO`)

- **Teardown Executed:** 4 independent fresh-context audit tracks (Security/Schema, Storage/Resilience, Pay-Math/Performance, UX/Accessibility) followed by atomic hardening across engine, schema, PWA/SW, storage, CSS/tokens, UI components, and tests, then a final independent fresh-context release verification pass.
- **Final Independent Release Verdict:** **`GO`** (initial pass caught 2 real P1 edge cases + 6 P2/minor items; all fixed, re-verified on disk, and cleared with `0` P0/P1/P2 blockers!).

### Ticket Closure Table (`10/10 CLOSED`)

| Ticket | Status | Verification Proof |
| :--- | :--- | :--- |
| **`TKT-001`** | **CLOSED** | Switched `src/styles/lotus.css` to Latin-only `@fontsource` imports (CSS gzip `15.80 kB → 7.10 kB`), `vite.config.ts` emits 14 essential assets (`0.65 kB` manifest) + stamps content-hashed cache name into `dist/sw.js`, `public/sw.js` batches 4-at-a-time with retry + spec-valid `new Response(null, { status: 204 })` fallback. Playwright offline reload passes with **`0` console errors / `0` 503s**. |
| **`TKT-002`** | **CLOSED** | `src/App.tsx` (`computeWindowForLatestShift`) automatically jumps Overview to the latest worked shift's clean 7- or 14-day window on backup import (and non-demo startup) + adds `"Jump to latest shift"` shortcut (`OverviewTab.tsx`). |
| **`TKT-003`** | **CLOSED** | Continuous multi-day weekly span (`spanStartDay`/`spanEndDay`, e.g., `Fri 19:00 → Mon 07:00`) added across `types.ts`, `schema.ts`, `calculator.ts`, and `JobsTab.tsx` (`+ Weekend (Fri 19–Mon 07)` preset). Probe 2 passes: Sat `07–19` = `720m`, Fri `00–07` = `0m`. |
| **`TKT-004`** | **CLOSED** | Case-insensitive `deduplicateShiftTags` added in `calculator.ts` and `ShiftModal.tsx`. Probe 3 passes: `charge` + `CHARGE` emits `1` line (`$10.00`). |
| **`TKT-005`** | **CLOSED** | Added `"Show cancelled (N)"` toggle (`toggle-cancelled-shifts-btn`) in `OverviewTab.tsx` using accessible dashed-muted card styling (no contrast-lowering opacity). Verified by `@axe-core/playwright` **while expanded**. |
| **`TKT-006`** | **CLOSED** | `reconcile.ts` checks every distinct base rate across `zeroBreakShifts` plus `1.5×` weighted regular-rate 30m meal units when `overtimeMinutes > 0n`. Probe 4a passes (`caughtOtMeal === true`). |
| **`TKT-007`** | **CLOSED** | `calculator.ts` (`computeRationalPeriodScale`) + `net.ts` apply exact rational per-period scaling across both `earned_month` and multi-week `pay_period` windows. Probe 4b passes (`$234.44` = 6% ret + `2× $85`). |
| **`TKT-008`** | **CLOSED** | `ShiftModal.tsx` distinguishes `startTime === endTime` with an explicit amber `role="alert"` 24-hour shift warning (`shift-24h-warning`). Verified in `te_stress.spec.ts`. |
| **`TKT-009`** | **CLOSED** | Added `1 week` / `2 weeks` window-length toggle on Overview `Pay Period` (`App.tsx` + `OverviewTab.tsx`), maintaining strict `(windowEnd - windowStart + 1) === stepDays` non-overlapping stepping across all cadences. |
| **`TKT-010`** | **CLOSED** | Added per-hospital filter chips on Overview shifts list (with auto-reset if an archived job leaves `summary.jobs`) and tap-to-dismiss + Undo toast (`touch-target` 44px controls). |

### Major QA & Hardening Closures
- **Security & Schema:** Strict `1900–2200` payroll year schema bounds with ±2 yr internal civil-date arithmetic margin (zero boundary crash on `1900-01-01`/`2200-12-31`), `FORBIDDEN_PROTO_KEYS` + null-prototype maps, duplicate ID & dangling `jobId` referential integrity checks, untrimmed string rejection, `5 MB` pre-read file guard, strict `daysOfWeek` check, 1,000-overlap cap (`<= 50` warnings).
- **Storage & Resilience:** `db.onclose`/`onblocked`/`InvalidStateError` retry, monotonic `revision` IDB vs localStorage conflict resolution, `readOnlyRecovery` mode protecting untouched corrupt records, serialized `writeQueue` outside React state updaters returning honest save status, `BroadcastChannel` + `storage` cross-tab sync, ErrorBoundary Raw Rescue JSON Export & Reset.
- **Pay Math & Performance:** Telescoped exact 0¢ cross-month OT conservation, CA Labor Code § 510 & § 556 7th-day exemption + *Alvarado v. Dart Container* flat-bonus OT math & honest explanation, canonical employer-group OT normalization, pooled projected scheduled OT, archived job historical pay preservation, 21-day pre-filter + O(1) `shiftCalcById`, narrow `useMemo` deps.
- **UX, Tokens & WCAG 2.2 AA:** In-place Pay Rule editing, backdated raise preservation, dynamic job-aware shift tags + automatic holiday badge, `$`/`,` currency parsing, Check Pay quick period dropdown + saved notes/Open reload, Tailwind v4 `@layer components` cascade fix, `16px` no-zoom inputs, `--lotus-control-border >= 3.0:1`, Hero dark scrim pills (`> 7.5:1`), WAI-ARIA modal focus trap + background `inert`, pre-render theme apply (zero 3 a.m. white flash), 1-tap Light ↔ `Moonlit Lotus` header toggle, Undo toast on shift/paycheck delete.

### Final Verification Gate Summary (Observed Commands & Counts)
- `npm run typecheck` (`tsc --noEmit`): **PASS (0 errors)**
- `npx vitest run`: **PASS — 6/6 test files, 52/52 tests** (`tokens.test.ts`, `mutant_selftest.test.ts`, `ed_two_month_probes.test.ts`, `worked_examples.test.ts`, `properties.test.ts`, `stress.test.ts`)
- `npm run build` (`vite build`): **PASS** (`dist/precache-manifest.json` 14 files / `0.71 kB`, stamped cache version)
- `npx playwright test --reporter=list`: **PASS — 4/4 tests** (`phone-390x844` + `desktop-1280x800` × `app.spec.ts` & `te_stress.spec.ts`), **`0` console errors, `0` HTTP 503s, `0` page errors, `0` outbound requests, `0` WCAG 2.2 AA violations**
- Independent Blind Release Verification: **`GO`**
