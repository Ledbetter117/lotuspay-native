# LotusPay for iPhone

The native SwiftUI app records shifts, estimates pay and checks actual paychecks on the device. The source kit includes the Xcode project and all three Swift packages. Windows verified 39 Swift tests. An Apple SDK build, signing and offline device acceptance remain pending. [Local iPhone build and installation](ios/README.md)

## Browser edition and backup migration

<div align="center">
  <img src="assets/lotus-icon.svg" alt="LotusPay icon" width="80" height="80" />
  <h1>LotusPay</h1>
  <p>Offline-first shift pay planner (runs in desktop browsers and installs on iPhone Home Screen) for nurses working across multiple hospitals or agencies.</p>

  <!-- status:begin checked=2026-12-11 state=local-release-candidate -->
  <p><sub>Browser checks 2026-12-11 · TypeScript · React · IndexedDB · BigInt integer cents · 64 Vitest tests + 8 Playwright runs · MIT License</sub></p>
  <!-- status:end -->
</div>

<div align="center">
  <img src="assets/screen-dawn.png" alt="LotusPay overview screen in Lotus Dawn theme" width="220" />
  <img src="assets/screen-moonlit.png" alt="LotusPay night-shift dark mode in Moonlit Lotus theme" width="220" />
  <img src="assets/screen-check-pay.png" alt="LotusPay Check My Pay discrepancy view" width="220" />
</div>

LotusPay tracks shift differentials, overtime rules, and expected gross pay across separate hospitals and staffing agencies on a single phone. All shift logs, pay rates, and pay-stub checks stay locally on the device in IndexedDB with zero accounts, zero cloud sync, and zero telemetry.

<details>
<summary>Preview additional themes (Lavender Lotus and Jade Pond)</summary>

<div align="center">
  <img src="assets/screen-lavender.png" alt="LotusPay in Lavender Lotus theme" width="220" />
  <img src="assets/screen-jade.png" alt="LotusPay in Jade Pond theme" width="220" />
</div>

</details>

## What you want to inspect

| If you want to inspect | Start here |
| :--- | :--- |
| Try in a desktop browser or install on an iPhone Home Screen | [Browser & iPhone guide](docs/IPHONE-INSTALL-GUIDE.md) |
| Package the standalone SwiftUI app for a registered iPhone | [iPhone source and signed installation](docs/IOS-NATIVE-PACKAGING.md) |
| Automated pay-math, browser, and accessibility scripts | [Package scripts](package.json) |
| Security posture, data boundary, and release history | [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md) |

## Core capabilities

- Multi-employer pay profiles keeping staff hospital, PRN, and agency base-rate histories (including mid-period raises), pay periods, paydays, and optional shared-employer overtime pooling separate.
- Shift differential and premium modeling covering time-of-day windows, continuous weekend spans (`Fri 19:00` to `Mon 07:00`), charge and flip pay, holiday calendars, unpaid meal breaks, and spring-forward / fall-back daylight-saving shifts.
- Pure `BigInt` integer-cent payroll math (`ROUND_HALF_UP`) implementing FLSA weighted regular-rate overtime (`29 CFR § 778.207`), FLSA Hospital 8-and-80 overtime (`FLSA § 7(j)`), and California daily and 7th-day overtime (`CA Labor Code § 510`, including the `§ 556` exemption and `Alvarado` flat-sum regular-rate logic).
- Cash-flow clarity separating shifts worked (`Earned / Mo`) from paydays (`Paid / Mo`), paired with **Check My Pay** to compare an actual pay stub against expected totals with ranked likely discrepancy causes without altering saved shifts.
- Local-first durability via IndexedDB with a `localStorage` mirror, monotonic cross-tab revision sync, JSON backup and restore, read-only recovery mode on storage failure, zero-pay-data support diagnostics, and four high-contrast themes (`Lotus Dawn`, `Lavender Lotus`, `Jade Pond`, and night-shift `Moonlit Lotus`).

## Automated verification gates

| Gate | Where it runs / tool | What it checks |
| :--- | :--- | :--- |
| Secret & invariant hygiene | GitHub Actions CI (`pr-guard.yml`: Gitleaks + CSP / `BigInt` grep checks) | Checks for leaked tokens, offline CSP rules, and floating-point currency regressions on push/PR |
| Static type safety | Local & CI (`tsc --noEmit`) | Full TypeScript strict-mode check across pay engine and UI |
| Pay-math & stress suite | 64 Vitest unit, property, and stress tests | FLSA weighted OT, 8-and-80, CA daily/7th-day, DST shifts, mid-period raises |
| Browser end-to-end | 2 Playwright E2E specs, 8 phone and desktop runs | Offline reload, shift logging, break timing, employer pooling, paycheck variance and theme persistence |
| Accessibility | Local & CI (`@axe-core/playwright`) | Automated WCAG 2.2 AA contrast and landmark scans across all four themes |

## What was verified, what failed first, and what remains unverified

- The Windows browser verification passed strict TypeScript compilation, 64 Vitest tests and 8 Playwright runs, including offline reload and automated accessibility checks.
- **What failed first (caught in pre-release audit):** Early draft documentation mis-cited California daily overtime under `§ 556` instead of `CA Labor Code § 510` (fixed to cite `§ 510` alongside the `§ 556` exemption and `Alvarado` flat-sum regular-rate logic). Pre-release hardening also replaced real-hospital demo strings across source and tests with synthetic names, pinned all GitHub Action references to 40-character commit SHAs, and scoped workflow permissions to job-level least privilege.
- **Not yet verified live:** Offline installation is verified in Chromium mobile emulation and the requesting RN reviewed the interface (prompting the `Lavender Lotus` theme); a real-device iPhone Safari install check runs alongside public HTTPS deployment.

## Open the browser edition

LotusPay runs directly in any modern desktop or mobile browser over HTTPS with zero install, or installs as an offline iPhone Home Screen app (see [docs/IPHONE-INSTALL-GUIDE.md](docs/IPHONE-INSTALL-GUIDE.md)):

1. **Desktop preview (zero install):** Open the hosted HTTPS URL in Chrome, Edge, Firefox, or Safari to inspect shift profiles, differentials, and Check My Pay directly.
2. **iPhone Home Screen install:** Open the hosted HTTPS URL in iPhone Safari, tap **Share**, then **Add to Home Screen**, then **Add**.
3. **Offline launch:** Launch **LotusPay** from the Home Screen. The stamped Service Worker caches the app shell for offline use.

## Run and verify locally

Requires Node.js `22` (`.nvmrc`):

```bash
npm ci
npm run dev
```

Open `http://127.0.0.1:5179` in a browser. Run the browser verification suite with the following command.

```bash
npm run verify
```

To build a static zero-backend release archive (`release/lotuspay-v1.0.0-iphone-pwa.zip` and `release/SHA256SUMS.txt`):

```bash
npm run build
npm run package:release
```

## Scope and ownership

LotusPay is a personal shift-pay estimator, not employer payroll software, legal advice, or tax advice. I defined the nursing pay rules, multi-employer shift workflows, and test cases from bedside nursing experience on personal time, using AI-assisted coding and automated test suites; zero patient data and zero employer system integrations are included. MIT License.
