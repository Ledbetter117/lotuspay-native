# Privacy Policy — LotusPay

Effective Date: 2026-12-16 | Applies to: LotusPay Web PWA & Native iOS Edition (`v1.1.0`)

LotusPay is an offline-first, personal nursing shift-pay estimator with **zero backend servers, zero user accounts, zero analytics, and zero ad or tracking SDKs**. Because four distinct environments touch LotusPay during normal use, hosting, optional cloud building, and voluntary bug reporting, each flow is documented separately below.

## 1. App Runtime (Browser PWA & Native iOS)
- **100% Local On-Device Storage:** All jobs, base-rate histories, shift logs, paychecks, and take-home assumptions stay solely on your device (IndexedDB + `localStorage` mirror in the Browser PWA; Core Data with `FileProtectionType.complete` and `isExcludedFromBackup` on native iOS).
- **Zero Outbound Network Calls or Telemetry:** LotusPay never transmits pay rates, shift notes, employer names, or usage telemetry to any developer or third-party server. The native iOS app contains zero outbound networking or WebView APIs and declares `NSPrivacyTracking = false` in `PrivacyInfo.xcprivacy`.
- **No Patient Data (Zero PHI):** LotusPay is a personal shift-pay notebook only. Do not enter patient names or Protected Health Information (PHI).
- **Safari 7-Day Storage Notice (Browser Tab Only):** In iPhone Safari, browser tabs not added to the Home Screen may have local storage cleared by Safari Intelligent Tracking Prevention (ITP) after 7 days of inactivity. Add LotusPay to your Home Screen and export periodic JSON backups under **Profile**.

## 2. Static Web Hosting (GitHub Pages)
- When you load the Browser PWA from GitHub Pages over HTTPS, GitHub's static web servers receive standard HTTP request metadata (such as IP address and browser user-agent) governed by the GitHub Privacy Statement.
- Once installed and cached by the Service Worker, LotusPay runs offline without contacting GitHub Pages. No shift or paycheck data is ever sent to GitHub.

## 3. Optional Cloud Build Tooling (Windows-to-iPhone Expo EAS)
- Optional Windows-to-iPhone builds ([docs/WINDOWS-IPHONE.md](docs/WINDOWS-IPHONE.md)) run on your own private Expo account and use hosted Apple build infrastructure.
- Those builds process repository source files, your Apple signing credentials/team identifiers, and (for ad hoc builds) registered test device UDIDs strictly within your own Expo/Apple accounts — never your personal shift or paycheck ledger. Turn **Unauthenticated access to internal builds** OFF in your Expo project settings and never publish personal-signed ad hoc `.ipa` binaries publicly.

## 4. Voluntary Support Diagnostics & Crash Reports (`.ips`)
- **Support Summaries:** Copy/Share support diagnostics are user-initiated and designed to exclude employer names, pay rates, shift notes, and dollar amounts (emitting closed-enum error codes and basic app/storage metadata only). Review all text before sharing.
- **Apple `.ips` Crash Logs & Bug Reports:** If you voluntarily share an iOS `.ips` crash report or open a private advisory at [https://github.com/Ledbetter117/lotuspay-native/security/advisories/new](https://github.com/Ledbetter117/lotuspay-native/security/advisories/new), crash logs contain system/process metadata only. Never attach full LotusPay JSON backups to public issues, because full JSON backups contain your shift and pay ledger.
