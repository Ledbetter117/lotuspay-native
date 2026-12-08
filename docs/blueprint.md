# LotusPay — Multi-Employer Nursing Pay Planner (Design Blueprint v1.0)

- **Date:** 2026-12-03
- **Repository:** `lotuspay` (standalone local-first PWA)
- **Engineering Posture:** Local-first static TypeScript PWA with exact `BigInt` integer-cent payroll math, strict schema validation, and WCAG 2.2 AA botanical theming
- **Legal & Payroll References:** DOL Fact Sheet #54, 29 CFR § 778.207, 29 U.S.C. § 207(j), Iowa Code Ch. 91A/91D, CA Labor Code §§ 510 & 556, and *Alvarado v. Dart Container*.

---

## 1. Overview & Problem Solved

A registered nurse working across multiple hospitals, facilities, or agencies cannot trust single-job shift trackers or plain spreadsheets to calculate near-exact pay across different base rates, pay calendars, paydays, shift differentials, tagged premiums (charge, preceptor, flip pay, holiday), and employer-isolated overtime.

**Core outcome:** Log a shift on a phone in < 15 seconds, see `"Gross pay (estimate)"` at a glance for any pay period or month (`Earned in Month` vs. `Paid in Month`), drill down by job → pay component (`hours × rate = amount`) with plain-English explanations, and compare expected pay against a real paycheck (`Check my pay`) without accounting expertise — inside a colourful, joyful, botanical **lotus flower** interface.

---

## 2. Five Costly-to-Change Decisions (Settled for v1)

| # | Decision | v1 Settlement | Reversibility / v2 Upgrade Path |
|---|---|---|---|
| 1 | **Tenancy model** | Single-user local device (zero accounts, zero multi-tenant server) | Clean `StorageAdapter` interface allows adding Supabase/Postgres auth + RLS in v2 without touching UI or pay engine |
| 2 | **Sensitive-data posture** | All job rates, shifts, notes, and paycheck comparisons stay strictly on-device (`IndexedDB` + `localStorage` fallback); zero SSNs, payroll logins, bank credentials, patient data, or outbound telemetry | Zero PII leaves device; one-tap JSON backup export/restore + complete wipe button |
| 3 | **Record identity & policy versioning** | UUID v4 IDs for Jobs, PayRules, Shifts, Paychecks; dated `rateHistory` on every Job (`effectiveDate` -> `baseRateCents`); calculation snapshots include rule provenance & schema version (`v1`) | Schema version field (`schemaVersion: 1`) supports forward migrations cleanly |
| 4 | **Offline & mobile packaging** | Local-first static PWA (`Vite + React 19 + TS`, `manifest.webmanifest`, scoped offline Service Worker `lotuspay-cache-v1`), installable to iOS/Android Home Screen | Pure static `dist/` wraps directly into Capacitor (Apple App Store / Google Play) or Tauri (Linux / Windows / macOS) with zero rewrite |
| 5 | **License & visual posture** | MIT/ISC/OFL-clean open-source dependencies (React, Tailwind 4, Lucide ISC, Zod MIT, Fontsource OFL-1.1); custom botanical SVG lotus art; zero proprietary font bundling or generic dark-dashboard templates | 100% clean `package.json` dependency licenses verified prior to delivery |

---

## 3. Exact Mathematical & Payroll Rule Specification (`src/engine/`)

### 3.1 Fixed-Point Exact Arithmetic (`src/engine/money.ts`)
- **Zero binary floating-point money math.** All currency rates and amounts are stored and manipulated as **exact decimal strings / integer minor units** (`BigInt` scaled rational arithmetic: exact numerator/denominator or micro-units `1e-6`, quantized once per component line item to exact cents via `ROUND_HALF_UP`).
- Minute-accurate duration math (`integer minutes`, where `12.5h = 750 min`) eliminates binary float drift (`0.1 + 0.2 !== 0.3`).

### 3.2 Shift Time, Overnight Rollover & Unpaid Breaks
- **Overnight rollover:** If `endMinutes <= startMinutes`, shift ends the next calendar day (`19:00 → 07:30 = 750 min = 12.5h`; `07:00 → 07:00 = 1440 min = 24.0h`).
- **DST safety:** Timestamps use civil calendar date + wall-clock local time intervals (`YYYY-MM-DD`, `HH:MM`), with optional explicit `dstDurationMode` (`wall_clock` default or `actual_elapsed` when `dstOffsetMinutes` is provided for spring-forward `-60m` / fall-back `+60m`).
- **Paid minutes:** `max(0, elapsedMinutes - unpaidBreakMinutes)`.
- **Break-window placement (configurable per job):**
  - `non_window_first` (default — preserves full window hours when shift spans outside the differential window, e.g., Job B 08:00–16:30 w/ 30m break = 8.0h base; or Job A 19:00–07:30 w/ 0m break = 12.5h base / 12h night / 7.5h weekend),
  - `proportional` (scales time-window overlap proportionally to `paidMinutes / elapsedMinutes`),
  - `midpoint` (carves the unpaid break interval out of the exact center of the shift before intersecting time windows).

### 3.3 Job Isolation, Rate Versioning & Pay Rule Types
- **Strict isolation:** Every job carries its own `employerGroupId` (default = `job.id`, or shared `employerGroupId` when a nurse works two roles/units for the *same* legal hospital payroll!), its own `rateHistory`, pay-period cadence (`weekly`, `biweekly`, `semimonthly`, `monthly`) + `paydayOffsetDays`, and its own `payRules[]`. One job's rule NEVER applies to another job.
- **Dated base rates:** Each shift resolves the latest `rateHistory` entry with `effectiveDate <= shift.date`.
- **Supported Pay Rule Types:**
  1. `time_window` (`night`, `evening`, `weekend`, custom):
     - Window specification: `daysOfWeek` (`0=Sun..6=Sat`), `startTime` → `endTime` (supports overnight wrap like `19:00–07:00`), `rateCentsPerHour`, plus `windowMode`:
       - `exact_overlap` (default — minute-exact intersection with shift paid intervals; matches Job A Shift 2 `12.0h` night + `7.5h` weekend), or
       - `majority_shift` (pays differential on full paid shift hours if `>= 50%` of shift overlaps window).
  2. `tag_hourly` (`charge`, `preceptor`, `flip` additive `+$X/hr`, `callback`, custom): pays `taggedHours × rateCentsPerHour` (capped or warned if `taggedHours > paidHours`).
  3. `tag_multiplier` (`flip` multiplier e.g. `1.5× base`, `holiday` `1.5×` or `2.0× base`): adds the **incremental premium** `(multiplier - 1) × baseRate × taggedHours` on top of Base Pay so total pay for those hours equals exactly `multiplier × baseRate` (NEVER double-counting base!).
  4. `holiday_date` (configured holiday calendar dates for the job): pays incremental multiplier or `+$X/hr` for hours falling on configured holiday dates.
  5. `flat_shift` (flat per-shift bonus when tagged or matched).
- **Stacking vs. exclusive:** Each rule supports `stacking: 'stack' | 'replace_lower_in_group'` + optional `exclusionGroup`.
- **Missing / unset rule honesty (HARD RULE):** If a shift carries a tag (e.g., `"flip"`) and its Job has no matching active rule for that tag, the engine emits an explicit component entry with `status: 'rule_not_set'`, label `"rule not set, not included"`, `$0.00` impact (never altering the calculated total), and sets `incomplete: true` on the shift, job, and period summary!

### 3.4 Employer-Isolated Overtime (`FLSA` + `8-and-80` + State Presets)
- **Never pool hours across different employers.** Overtime groups shifts strictly by `employerGroupId`.
- **Full-context boundary calculation:** Even when displaying a partial calendar month (e.g., Nov 1–30), overtime computes across the complete underlying 7-day workweek (or 14-day 8-and-80 period) before allocating earnings to the display window, preventing false OT resets at month boundaries.
- **Supported Overtime Modes:**
  1. `flsa_40` (Default for **Iowa** & federal FLSA, 29 CFR § 778.207):
     - Workweek = 7 consecutive days starting on job's `workweekStartDay` (default Monday `00:00` → Sunday `24:00`).
     - Straight-time pool for regular rate = sum of base pay + shift differentials + non-discretionary tagged hourly premiums (e.g., charge/preceptor/night/weekend) across the employer's workweek.
     - `regularRate = straightTimePool / totalPaidHours`.
     - `otHours = max(0, totalPaidHours - 40)`.
     - `otPremium = otHours × 0.5 × regularRate` (half-time premium added to straight-time pool so OT hours earn exactly `1.5 × regularRate`, matching Job C `$2,860.00`).
  2. `healthcare_8_80` (FLSA § 7(j) / DOL Fact Sheet #54):
     - 14-day anchor period. Daily OT = `sum(max(0, dayHours - 8))` per workday; period OT = `max(0, total14DayHours - 80)`; **crediting daily OT against the 80-hour threshold** (`effectiveOtHours = max(dailyOtHours, periodOtHours)` so hours are never double-counted) × `0.5 × weightedRegularRate`.
  3. `california_daily` (when user switches state to CA): daily `>8h` at `1.5×`, `>12h` at `2.0×`, weekly `>40h` (non-daily-OT hours) at `1.5×`, 7th consecutive workday rules.
  4. `none` (exempt / per-diem non-OT if user explicitly sets).

### 3.5 Earned vs. Paid Views & Planned vs. Worked Separation
- **Earned in [Month/Period]:** Shifts whose work dates fall inside the selected period.
- **Paid in [Month]:** Shifts belonging to pay periods whose **payday** falls inside the selected calendar month (explicitly showing which prior-month work is included and which late-month work pays next month).
- **Worked vs. Scheduled:** Scheduled future shifts are tracked separately from worked shifts and clearly badged (`Forecast`) so projected pay never impersonates earned pay.

### 3.6 Check My Pay (`src/engine/reconcile.ts`)
- Compares **Gross vs. Gross** or **Net vs. Net** for the same job & period.
- `differenceCents = actualPaycheckCents - expectedCents` (e.g., `$440.00 − $448.00 = −$8.00`).
- **Never mutates expected pay** and **never labels a difference an "employer error"**.
- Ranks likely plain-language causes to verify on the itemized pay statement (referencing Iowa Code § 91A.6 right to itemized hours/wages/deductions):
  1. Exact or near-exact match to a specific pay component (e.g., Charge `$8.00` matches `−$8.00` difference!),
  2. Unset/incomplete rules on tagged shifts,
  3. Automatic 30-minute meal-break deduction difference (`0.5h × baseRate`),
  4. Overtime regular-rate exclusion (employer calculated OT on base rate instead of weighted regular rate with differentials),
  5. Pay-period cutoff / payday boundary timing or rounding.

### 3.7 Optional Estimated Take-Home (`src/engine/net.ts`)
- Disabled by default; gross pay works 100% independently.
- When opted in: person-level filing status + federal/state effective withholding estimate (with Iowa 2026 flat-rate reference configurable by user) + **per-employer** pre-tax (401k/403b %, health/dental/vision/HSA per paycheck) and post-tax deductions.
- Explicitly badged `"Estimated take-home (not tax advice)"` and lists any unconfigured deduction inputs rather than treating missing settings as certified zero.

---

## 4. 13-Layer `APP-BOX` Disposition Matrix (Local-First Static Mobile PWA)

| Layer | Status in v1 | Implementation / Reason | Proof That Can Fail |
|---|---|---|---|
| 1. Front end foundations | **Implemented** | React 19 + TS + Tailwind v4 + DTCG Lotus tokens + Lucide + Zod + 7 UI states | Playwright phone (`390×844`) & desktop (`1280×800`) E2E click-through + `axe-core` WCAG 2.2 AA (0 serious issues) + visual screenshot review |
| 2. Back end logic | **Implemented (client-side pure engine)** | Deterministic `src/engine/` with strict Zod input boundary validation | Frozen external acceptance suite + planted-mutant self-test + 1,000-case `fast-check` property tests |
| 3. Database & storage | **Implemented (on-device)** | `IndexedDB` primary store + versioned schema (`v1`) + JSON export/import/wipe | Automated write → reload → export → wipe → restore round-trip E2E test |
| 4. Auth & permissions | **N/A (v1 local-first)** | Single-user on-device app per Founder privacy ruling (*"data stays on her device"*) | Verified zero auth tokens / zero outbound network requests in Playwright network audit |
| 5. Hosting & deployment | **Implemented (static build)** | Reproducible Vite static `dist/` + SHA-256 build manifest; ready for GitHub Pages / Cloudflare Pages / Capacitor / Tauri | `npm run build` + `dist/` asset integrity check + preview server E2E verification |
| 6. Cloud & compute | **N/A (v1 static)** | Zero backend compute required; `$0` running cost | Verified static bundle runs completely offline with network disabled |
| 7. CI/CD & version control | **Implemented** | Single deterministic `npm run verify` script (`typecheck + test + mutant-check + build + e2e`) | Planted defect fails `npm run verify` non-zero |
| 8. Row-level security | **N/A (v1 single-user local)** | No multi-tenant database in v1; revisit if cloud sync is commissioned in v2 | Confirmed no multi-user backend or shared remote storage exists |
| 9. Rate limiting | **N/A (v1 local-first)** | Zero remote API endpoints | Confirmed zero outbound API calls |
| 10. Caching & CDN | **Implemented** | Scoped PWA Service Worker (`lotuspay-cache-v1`) with versioned cache eviction | Service worker registration & cache-prefix verification in build/unit check |
| 11. Load balancing | **N/A** | Static client-side assets | Documented; unnecessary for static PWA |
| 12. Error tracking | **Implemented (local)** | React ErrorBoundary + safe local diagnostic export (zero pay amounts/PII in error templates) | ErrorBoundary unit test catches thrown render error cleanly |
| 13. Availability | **Implemented (offline-first)** | Offline-capable PWA + local backup/restore drill | Offline reload & backup restore tested in Playwright |

---

## 5. Visual Design — Authentic Botanical Lotus Flower (`tokens/lotus.tokens.json`)

- **Explicitly excludes:** Terminal dark, generic enterprise dashboard, clinical utility gray, fitness tracker neon, and "Lotus Cars" red/racing themes.
- **4 Switchable Botanical Lotus Themes (all WCAG 2.2 AA verified):**
  1. **Lotus Dawn** *(Default)*: Warm silk-pearl canvas (`#FDF8FA`), crisp elevated petal-white cards (`#FFFFFF`), radiant sacred-lotus rose primary (`#B8256A`, contrast `>= 5.8:1` on white), serene botanical pond jade (`#0F766E`, contrast `>= 5.4:1`), golden stamen accent (`#B45309`), deep plum ink (`#23121E`, contrast `> 14:1`).
  2. **Lavender Lotus**: Soft wisteria-blossom canvas paired with deep botanical plum/violet accents and full WCAG 2.2 AA contrast.
  3. **Jade Pond**: Misty celadon canvas (`#F3FAF8`), botanical emerald-jade primary (`#0D6E64`), lotus blossom coral-rose secondary (`#BE2968`), deep spruce ink (`#102624`).
  4. **Moonlit Lotus** *(Night-shift 0300 mode)*: Deep tranquil midnight-plum canvas (`#140E1A`), velvety twilight cards (`#1F1629`), luminous soft-rose petal primary (`#F472B6`), glowing jade accent (`#34D399`), warm moonlight text (`#FAF3F7`, contrast `> 13:1`).
- **Accessibility:** Colour NEVER carries meaning alone (every job chip pairs colour dot/gradient with job name & badge); `>= 44×44px` touch targets on mobile; `prefers-reduced-motion` honoured; full keyboard focus rings.
