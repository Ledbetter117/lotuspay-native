<div align="center">
  <img src="assets/social-banner.png" alt="LotusPay v1.1.0: Offline-First Multi-Employer Nursing Pay Planner" width="100%" />
</div>

<br />

<div align="center">
  <img src="assets/lotus-icon.svg" alt="LotusPay branding emblem" width="76" height="76" />
  <h1>LotusPay</h1>
  <p><strong>Offline-first shift pay planner for nurses working across multiple hospitals and agencies.</strong><br />Save straight to your iPhone Home Screen in Safari (no App Store, no account, no cloud), or build the standalone native SwiftUI iOS edition.</p>
</div>

## Install on iPhone in 15 Seconds (No App Store, No Account, Free)

<table>
  <tr>
    <td align="center" width="230">
      <a href="https://ledbetter117.github.io/lotuspay-native/?install=1">
        <img src="assets/install-qr.png" alt="Scan with iPhone Camera to open LotusPay in Safari" width="196" height="196" />
      </a>
      <br />
      <sub><strong>Point your iPhone Camera here</strong></sub>
    </td>
    <td valign="middle">
      <p>
        <a href="https://ledbetter117.github.io/lotuspay-native/?install=1"><strong>👉 Open LotusPay on iPhone or Computer (<code>ledbetter117.github.io/lotuspay-native</code>)</strong></a>
      </p>
      <ol>
        <li>Scan the QR code with your <strong>iPhone Camera</strong> (or tap the link above in <strong>iPhone Safari</strong>).</li>
        <li>Tap <strong>Share</strong> (square with an up arrow) &rarr; <strong>Add to Home Screen</strong> &rarr; <strong>Add</strong>.</li>
        <li>Open <strong>LotusPay</strong> from your Home Screen. It runs full-screen and works 100% offline on shift, even in Airplane Mode.</li>
      </ol>
      <p><sub>Already opened it? Tap <strong>Share App</strong> at the top of LotusPay to show your QR code to another nurse across the breakroom table. <a href="docs/IPHONE-INSTALL-GUIDE.md">Full iPhone install &amp; backup guide</a></sub></p>
    </td>
  </tr>
</table>

<div align="center">
  <!-- status:begin checked=2026-12-22 state=live-v1.1.0 -->
  <p><sub>Verified 2026-12-22 · v1.1.0 · TypeScript · React · Swift · IndexedDB · BigInt integer cents · 102 Vitest · 25 Chromium Playwright · 73 Swift package + 10 XCUITest · 34 Python verifiers · 20 precached PWA URLs · MIT + SIL OFL-1.1</sub></p>
  <!-- status:end -->
</div>

## Walkthrough & iPhone screens (`v1.1.0`)

<div align="center">
  <img src="assets/demo-walkthrough.gif" alt="LotusPay v1.1.0 interactive iPhone walkthrough" width="215" />
  <img src="assets/screen-dawn.png" alt="LotusPay overview screen in Lotus Dawn theme" width="205" />
  <img src="assets/screen-moonlit.png" alt="LotusPay night-shift dark mode in Moonlit Lotus theme" width="205" />
  <img src="assets/screen-check-pay.png" alt="LotusPay Check My Pay discrepancy view" width="205" />
</div>

LotusPay tracks shift differentials, overtime rules, and expected gross pay when you juggle a staff hospital job alongside PRN or agency shifts. Your shift logs, hourly rates, and pay-stub comparisons stay on your phone in IndexedDB (or Core Data in the native SwiftUI build). Nothing leaves the device: no accounts, no cloud sync, and no analytics.

<details>
<summary>Preview additional themes (Lavender Lotus and Jade Pond)</summary>

<div align="center">
  <img src="assets/screen-lavender.png" alt="LotusPay in Lavender Lotus theme" width="220" />
  <img src="assets/screen-jade.png" alt="LotusPay in Jade Pond theme" width="220" />
</div>

</details>

## Quick links

| What you want to do | Where to go |
| :--- | :--- |
| Open the live app or save it to an iPhone Home Screen | [Live Web App](https://ledbetter117.github.io/lotuspay-native/?install=1) · [iPhone install & backup guide](docs/IPHONE-INSTALL-GUIDE.md) |
| Build the standalone native SwiftUI `.ipa` for a registered iPhone | [iOS native packaging](docs/IOS-NATIVE-PACKAGING.md) · [Windows-to-iPhone guide](docs/WINDOWS-IPHONE.md) |
| Run the pay-math, browser, and accessibility test suites | [Package scripts](package.json) |
| Review privacy boundaries, security reporting, and release history | [Privacy policy](PRIVACY.md) · [Security policy](SECURITY.md) · [Changelog](CHANGELOG.md) |

## What LotusPay handles

- **Separate pay profiles per job:** Keep staff hospital, PRN, and travel or local agency rate histories (including mid-period raises), pay periods, paydays, and shared-employer overtime pools independent.
- **Real hospital differentials:** Configure time-of-day windows, continuous weekend spans (`Fri 19:00` to `Mon 07:00`), charge and flip premiums, holiday calendars, unpaid meal breaks, and spring-forward / fall-back daylight-saving shifts.
- **Exact `BigInt` integer-cent overtime math (`ROUND_HALF_UP`):** Supports FLSA weighted regular-rate overtime (`29 CFR § 778.207`), FLSA Hospital 8-and-80 (`FLSA § 7(j)`), and California daily and 7th-day overtime (`CA Labor Code § 510`, `§ 556`, and *Alvarado* flat-sum bonus regular-rate rules).
- **Earned vs. Paid cash-flow views & Check My Pay:** Separate shifts worked in a month (`Earned / Mo`) from checks actually hitting your bank (`Paid / Mo`). Enter your real pay-stub gross in **Check My Pay** to spot likely missing differentials or meal deductions without touching your saved shifts.
- **Offline durability & breakroom sharing:** Uses IndexedDB with a `localStorage` mirror, cross-tab revision barriers, JSON backup/restore, non-destructive read-only recovery on corrupt storage, zero-pay-data support diagnostics, offline in-app QR sharing, and four WCAG 2.2 AA themes (`Lotus Dawn`, `Lavender Lotus`, `Jade Pond`, and `Moonlit Lotus` dark mode for 3 a.m. charting).

## Automated verification gates

| Gate | Where it runs / tool | What it checks |
| :--- | :--- | :--- |
| Secret, notices & invariant hygiene | GitHub Actions CI (`pr-guard.yml`: Gitleaks + commit-email / `Info.plist` / CSP / `BigInt` / `ios/` checks) | Blocks leaked tokens, `@gmail.com`/non-noreply owner commit metadata, missing `ITSAppUsesNonExemptEncryption=false`, `notices:check` license drift, external network calls, floating-point currency math, and forbidden `ios/` networking or commercial SDK tokens |
| Static type safety | Local & CI (`tsc --noEmit`) | Full TypeScript strict-mode compilation across pay engine, QR generator, storage, and UI |
| Pay-math, QR, conformance & stress suite | `102` Vitest tests across `9` files (including `conformance/vectors.json` and ISO/IEC 18004 QR decoder checks) | FLSA weighted OT, 8-and-80, CA daily/7th-day/§ 556/*Alvarado*, AK/CO/NV statutory daily-OT notices, DST shifts, mid-period raises, TypeScript↔Swift parity vectors, and Reed-Solomon QR matrix/PNG decoding |
| Browser end-to-end | `3` Playwright E2E specs (`25` Chromium phone + desktop runs; `12` WebKit `390×844` runs) | Offline reload (`20` precached URLs incl. `OFL-1.1.txt`, `THIRD-PARTY-NOTICES.txt`, `PRIVACY.txt`), `?install=1` Safari guide, offline `Share App` QR modal, shift logging, break/tag/rate boundaries, employer pooling, multi-tab conflict barriers, read-only recovery, and paycheck variance |
| Accessibility | Local & CI (`@axe-core/playwright`) | Automated WCAG 2.2 AA contrast, focus-trap, and landmark scans across all four themes and modals |
| Native Swift, iOS Simulator & Python verifiers | `73` Swift package tests + `10` iOS Simulator XCUITests (`ios-simulator.yml`) + `34` Python verifier tests | Swift `PayCore`/`LotusData`/`LotusReports`, `Release generic/platform=iOS` unsigned device archive, booted iPhone 16 Simulator XCUITests, `Info.plist` export flag, notices allowlist, deterministic `SOURCE_DATE_EPOCH` release ZIPs, and clean-export sentinels |

## Verification record & remaining hardware checks

- **Verified locally on Windows & in GitHub Actions CI (`2026-12-22`):** `npm run notices:check`, strict TypeScript compilation (`tsc --noEmit`), `102` Vitest tests across `9` files, `25` Chromium Playwright E2E + WCAG 2.2 AA runs across phone (`390×844`) and desktop (`1280×800`), `66` portable Swift tests + `swiftc -frontend -parse` on Windows, `34` Python verifier tests, and byte-reproducible `SOURCE_DATE_EPOCH` `lotuspay-v1.1.0-iphone-pwa.zip` checksum packaging.
- **Verified on GitHub Actions `macos-15` & live GitHub Pages (`Ledbetter117/lotuspay-native`):** Hosted `macos-15` `ios-simulator.yml` and `Guard 3b` runs verify `73/73` Swift package tests (`PayCoreTests`, `LotusDataTests` including Core Data `LotusPay1 → LotusPay2` migration, and `LotusReportsTests`), `Release generic/platform=iOS` unsigned archive inspection, and `10/10` booted iPhone 16 Simulator XCUITests (`OfflineEntryTests`) with video and launch capture. `deploy-pages.yml` publishes the static HTTPS PWA to [https://ledbetter117.github.io/lotuspay-native/](https://ledbetter117.github.io/lotuspay-native/).
- **What failed first (caught during pre-release and CI audits):** Early draft documentation mis-cited California daily overtime under `§ 556` instead of `CA Labor Code § 510` (corrected to cite `§ 510` alongside `§ 556` and *Alvarado*). Pre-release and initial CI runs also replaced real-hospital test strings with synthetic names, moved the iOS bundle ID off `.local` to `io.github.ledbetter117.lotuspay`, added `THIRD-PARTY-NOTICES.txt` and `PRIVACY.txt` to the offline precache manifest (`18 → 20` URLs), guarded Simulator APFS `FileProtectionType.complete` attribute checks, and adapted XCUITests for iOS 18+ `Files` Move/Save buttons.
- **Hardware-only checks outside hosted CI:** Signed `.ipa` installation/upgrade on a physical registered iPhone and hardware-enforced `FileProtectionType.complete` lock-state checks (`ios/DEVICE-CHECK.md`) require physical Apple hardware and a user signing certificate, so they are not executed by hosted GitHub runners.

## Run and verify locally

Requires Node.js `22` (`.nvmrc`):

```bash
npm ci
npm run dev
```

Open [http://127.0.0.1:5179](http://127.0.0.1:5179) in your browser. Run the full verification suite with:

```bash
npm run verify
```

To package a deterministic standalone PWA release archive (`release/lotuspay-v1.1.0-iphone-pwa.zip` and `release/SHA256SUMS.txt`):

```bash
npm run build
npm run package:release
```

## Scope, licenses, and trademarks

LotusPay is a personal shift-pay estimator, not employer payroll software, legal advice, or tax advice, and is provided `"AS IS"` without warranty. Always check final wages and withholdings against your official pay stub. I defined the nursing pay rules, multi-employer shift workflows, and test cases from bedside nursing experience on personal time, using AI-assisted coding and automated test suites. Zero patient data and zero employer system integrations are included.

- **Licenses:** Application source code is licensed under the [MIT License](LICENSE). Bundled Inter and Plus Jakarta Sans font files in the Web PWA are licensed separately under the [SIL Open Font License 1.1](public/OFL-1.1.txt) (see [Third-Party Notices](public/THIRD-PARTY-NOTICES.txt) and [Privacy Policy](PRIVACY.md)).
- **Trademarks:** Apple, iPhone, iOS, Safari, SwiftUI, and Xcode are trademarks of Apple Inc., registered in the U.S. and other countries. LotusPay is an independent open-source project for iPhone and web browsers and is not affiliated with, endorsed by, or sponsored by Apple Inc. or any healthcare employer or financial-services company.
