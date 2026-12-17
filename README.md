<div align="center">
  <img src="assets/social-banner.png" alt="LotusPay v1.1.0 — Offline-First Multi-Employer Nursing Pay Planner" width="100%" />
</div>

<br />

<div align="center">
  <img src="assets/lotus-icon.svg" alt="LotusPay branding emblem" width="76" height="76" />
  <h1>LotusPay</h1>
  <p><strong>Offline-first shift pay planner for nurses working across multiple hospitals and agencies.</strong><br />Install straight to your iPhone Home Screen from GitHub Pages in Safari (zero sideloading, zero accounts, zero cloud) — or build the standalone native SwiftUI iOS edition.</p>

  <!-- status:begin checked=2026-12-16 state=release-candidate-v1.1.0 -->
  <p><sub>Verified 2026-12-16 · v1.1.0 · TypeScript · React · Swift · IndexedDB · BigInt integer cents · 99 Vitest · 23 Chromium Playwright · 66 portable Swift · 34 Python verifiers · 20 precached PWA URLs · MIT + SIL OFL-1.1</sub></p>
  <!-- status:end -->
</div>

## Install directly on iPhone (Zero Sideloading)

Once GitHub Pages is enabled (**Settings → Pages → GitHub Actions**), LotusPay deploys automatically via [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml):

1. Open your GitHub Pages URL (`https://<your-user>.github.io/lotuspay-native/`) in **iPhone Safari**.
2. Tap **Share** → **Add to Home Screen** → **Add**.
3. Launch **LotusPay** from your Home Screen — runs full-screen, standalone, and `100%` offline (even in Airplane Mode). [Full iPhone install & backup guide](docs/IPHONE-INSTALL-GUIDE.md)

*(Optional native SwiftUI `.ipa` edition: `ios/` includes the full SwiftUI app + `PayCore`/`LotusData`/`LotusReports` packages and optional Windows/Expo EAS tooling in [docs/WINDOWS-IPHONE.md](docs/WINDOWS-IPHONE.md).)*

## Walkthrough & iPhone screens (`v1.1.0`)

<div align="center">
  <img src="assets/demo-walkthrough.gif" alt="LotusPay v1.1.0 interactive iPhone walkthrough" width="215" />
  <img src="assets/screen-dawn.png" alt="LotusPay overview screen in Lotus Dawn theme" width="205" />
  <img src="assets/screen-moonlit.png" alt="LotusPay night-shift dark mode in Moonlit Lotus theme" width="205" />
  <img src="assets/screen-check-pay.png" alt="LotusPay Check My Pay discrepancy view" width="205" />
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
| Security posture, privacy policy, data boundary, and release history | [Privacy policy](PRIVACY.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md) |

## Core capabilities

- Multi-employer pay profiles keeping staff hospital, PRN, and agency base-rate histories (including mid-period raises), pay periods, paydays, and optional shared-employer overtime pooling separate.
- Shift differential and premium modeling covering time-of-day windows, continuous weekend spans (`Fri 19:00` to `Mon 07:00`), charge and flip pay, holiday calendars, unpaid meal breaks, and spring-forward / fall-back daylight-saving shifts.
- Pure `BigInt` integer-cent payroll math (`ROUND_HALF_UP`) implementing FLSA weighted regular-rate overtime (`29 CFR § 778.207`), FLSA Hospital 8-and-80 overtime (`FLSA § 7(j)`), and California daily and 7th-day overtime (`CA Labor Code § 510`, including the `§ 556` exemption and `Alvarado` flat-sum regular-rate logic).
- Cash-flow clarity separating shifts worked (`Earned / Mo`) from paydays (`Paid / Mo`), paired with **Check My Pay** to compare an actual pay stub against expected totals with ranked likely discrepancy causes without altering saved shifts.
- Local-first durability via IndexedDB with a `localStorage` mirror, monotonic cross-tab revision sync, JSON backup and restore, read-only recovery mode on storage failure, zero-pay-data support diagnostics, and four high-contrast themes (`Lotus Dawn`, `Lavender Lotus`, `Jade Pond`, and night-shift `Moonlit Lotus`).

## Automated verification gates

| Gate | Where it runs / tool | What it checks |
| :--- | :--- | :--- |
| Secret, notices & invariant hygiene | GitHub Actions CI (`pr-guard.yml`: Gitleaks + commit-email / `Info.plist` / CSP / `BigInt` / `ios/` checks) | Checks for leaked tokens, `@gmail.com`/noreply commit metadata, `ITSAppUsesNonExemptEncryption=false`, `notices:check` runtime license allowlist, offline CSP rules, floating-point currency regressions, and forbidden `ios/` outbound-network/commercial/secret artifacts on push/PR |
| Static type safety | Local & CI (`tsc --noEmit`) | Full TypeScript strict-mode check across pay engine and UI |
| Pay-math, conformance & stress suite | `99` Vitest tests across `8` files (including shared `conformance/vectors.json`) | FLSA weighted OT, 8-and-80, CA daily/7th-day/§ 556/*Alvarado*, AK/CO/NV statutory daily-OT notices, DST shifts, mid-period raises, and TypeScript↔Swift parity vectors |
| Browser end-to-end | `3` Playwright E2E specs (`23` Chromium phone + desktop runs; `12` WebKit `390×844` runs verified 2026-12-13) | Offline reload (`20` precached URLs incl. `OFL-1.1.txt`, `THIRD-PARTY-NOTICES.txt`, `PRIVACY.txt`), in-app disclaimers & Safari 7-day ITP notice, shift logging, break/tag/rate boundaries, employer pooling, multi-tab conflict barriers, read-only recovery, paycheck variance, and theme persistence |
| Accessibility | Local & CI (`@axe-core/playwright`) | Automated WCAG 2.2 AA contrast and landmark scans across all four themes |
| Portable Swift & Python verifiers | `66` portable Swift tests + `34` Python verifier tests | Swift `PayCore`/`LotusData`/`LotusReports` (including `conformance/vectors.json`), `swiftc -frontend -parse` on `LotusPayApp`/`LotusPayUITests`, iOS artifact/USB preflight, `Info.plist` export flag, notices allowlist, deterministic `SOURCE_DATE_EPOCH` release ZIPs, and clean-export sentinels |

## What was verified, what failed first, and what remains unverified

- **Verified on Windows (2026-12-16, current snapshot):** `npm run notices:check`, strict TypeScript compilation (`tsc --noEmit`), `99` Vitest tests across `8` files (including shared `conformance/vectors.json`), `23` Chromium Playwright runs across `3` E2E specs (phone `390×844` + desktop `1280×800`, offline reload with `20` precached URLs, fault canaries, WCAG 2.2 AA scans, and in-app disclaimers/Safari ITP notice), `66` portable Swift package tests + `swiftc -frontend -parse` across `ios/LotusPayApp` & `ios/LotusPayUITests`, `34` Python verifier tests (`12` iOS artifact + `12` USB install + `10` packaging/Sentinel/determinism/notices), and byte-reproducible `SOURCE_DATE_EPOCH` `lotuspay-v1.1.0-iphone-pwa.zip` checksum packaging.
- **Verified on local macOS / Xcode 26.6 / iOS 26.5 Simulator (2026-12-13 pre-hardening v1.1.0 snapshot, before Dec 16 `ProfileView.swift`/`Info.plist`/bundle-ID edits):** `22/22` `PayCoreTests`, `20/20` `LotusDataTests` (including `7/7` Darwin Core Data tests with `LotusPay1 → LotusPay2` migration), `31/31` `LotusReportsTests`, `Release generic/platform=iOS` Archive (`ARCHIVE SUCCEEDED`), `6/7` Simulator Core Data (`FileProtectionType.complete` xattrs are not simulated on host APFS), `10/10` native SwiftUI XCUITests (`OfflineEntryTests`), and `12/12` WebKit `390×844` iPhone Safari Playwright runs.
- **What failed first (caught in pre-release audits):** Early draft documentation mis-cited California daily overtime under `§ 556` instead of `CA Labor Code § 510` (fixed to cite `§ 510` alongside `§ 556` and *Alvarado*). Pre-release hardening also replaced real-hospital test strings across source and tests with synthetic names, moved the iOS bundle ID off RFC 6762 `.local` to `io.github.ledbetter117.lotuspay`, added `THIRD-PARTY-NOTICES.txt` + `PRIVACY.txt` to the offline precache manifest (`18 → 20` URLs), pinned all GitHub Action references to 40-character commit SHAs, and scoped workflow permissions to job-level least privilege.
- **Not yet verified (explicitly unverified):** Re-running macOS Xcode `Release` Archive and iOS Simulator `OfflineEntryTests` (`ios-simulator.yml` on `macos-15`) after the 2026-12-16 `ProfileView.swift`, `Info.plist`, and bundle-ID updates; physical iPhone hardware checks (`ios/DEVICE-CHECK.md`, on-device `FileProtectionType.complete` enforcement, real iPhone Safari Home Screen install over HTTPS, and signed `.ipa` install/upgrade); and live GitHub remote/Pages deployment (`0` remotes pushed locally).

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

To build a static zero-backend release archive (`release/lotuspay-v1.1.0-iphone-pwa.zip` and `release/SHA256SUMS.txt`):

```bash
npm run build
npm run package:release
```

## Scope, licenses, and trademarks

LotusPay is a personal shift-pay estimator, not employer payroll software, legal advice, or tax advice, and is provided `"AS IS"` without warranty. I defined the nursing pay rules, multi-employer shift workflows, and test cases from bedside nursing experience on personal time, using AI-assisted coding and automated test suites; zero patient data and zero employer system integrations are included.

- **Licenses:** Application source code is licensed under the [MIT License](LICENSE). Bundled Inter and Plus Jakarta Sans font files in the Web PWA are licensed separately under the [SIL Open Font License 1.1](public/OFL-1.1.txt) (see [Third-Party Notices](public/THIRD-PARTY-NOTICES.txt) and [Privacy Policy](PRIVACY.md)).
- **Trademarks:** Apple, iPhone, iOS, Safari, SwiftUI, and Xcode are trademarks of Apple Inc., registered in the U.S. and other countries. LotusPay is an independent open-source project for iPhone and web browsers and is not affiliated with, endorsed by, or sponsored by Apple Inc. or any healthcare employer or financial-services company.
