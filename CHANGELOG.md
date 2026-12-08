# Changelog

All notable changes to LotusPay follow [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

## [1.0.0] - 2026-12-04

### Added
- **Exact `BigInt` Multi-Employer Nursing Pay Engine:** Independent jobs/rates, mid-period raises, overnight/weekend/continuous weekly-span (`Fri 19:00 → Mon 07:00`) differentials, Charge/Flip (`+$X/hr`, `1.5×`, flat), holiday dates, break-window policies, non-stacking exclusion groups, FLSA 29 CFR § 778.207 weighted OT, FLSA § 7(j) 8-and-80, CA daily/7th-day/§ 556/*Alvarado* OT, and explicit DST handling.
- **Earned vs. Paid Monthly Separation & Check My Pay:** Exact 0¢ cross-month OT conservation, separate worked vs. scheduled forecast, and side-by-side Expected vs. Actual paycheck reconciliation with ranked likely causes (including `1.5×` OT 30-min meal deductions).
- **4 Botanical Lotus WCAG 2.2 AA Themes:** `Lotus Dawn`, `Lavender Lotus` (light purple), `Jade Pond`, and `Moonlit Lotus` (night-shift dark mode with 1-tap header toggle and zero-flash pre-render boot).
- **Isolated iPhone Offline PWA Packaging:** Raster PNG iOS icons (`apple-touch-icon.png` 180×180, `icon-192.png`, `icon-512.png`), base-path-portable Service Worker (`14`-file lean precache manifest, `0` offline 503s), `npm run package:release` zip + `SHA256SUMS.txt`, privacy-safe zero-PII Support Diagnostics helper, and plain-English `docs/IPHONE-INSTALL-GUIDE.md`.
- **GitHub Repository & PR Guard Overwatch:** Automated 5-gate CI overwatch (Repo Sentinel, Local-First Privacy/CSP & BigInt invariants, Pay Math/Token/Stress suite, Phone/Desktop Playwright E2E + WCAG 2.2 AA, and automated PR Risk-Zone Reviewer Guidance), plus GitHub Pages deploy & tagged release workflows.
