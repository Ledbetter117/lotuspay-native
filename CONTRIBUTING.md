# Contributing to LotusPay

Thank you for helping build an accurate, calm, privacy-first pay notebook for nurses!

## Core Engineering Rules (Enforced by PR Guard Overwatch)

Every pull request into `main` runs through `.github/workflows/pr-guard.yml`:
1. **Exact Integer-Cent Math:** All monetary calculations in `src/engine/` MUST use `BigInt` integer cents and `ROUND_HALF_UP` rational division — never floating-point `Number` currency arithmetic.
2. **100% Local-First Privacy:** Never add external network calls, analytics, telemetry, fonts hosted on third-party CDNs, or PII in tests/diagnostics.
3. **Botanical Lotus Design & WCAG 2.2 AA:** All 4 themes (`Lotus Dawn`, `Lavender Lotus`, `Jade Pond`, `Moonlit Lotus`) must remain synchronized between `tokens/lotus.tokens.json` and `src/styles/lotus.css`, meeting WCAG 2.2 AA (`>= 4.5:1` text, `>= 3.0:1` control borders, `>= 7.0:1` hero CTA).
4. **iPhone PWA Portability:** Keep all manifest, icon, and Service Worker URLs relative (`./`) so LotusPay runs cleanly at `/` and on GitHub Pages sub-paths.
5. **Repo Hygiene:** Never commit `.env` files, keys, personal machine paths, or synthetic datasets derived from real PII.

## Inbound Contribution Licensing & Clean-Room Policy

By submitting a pull request, patch, or other contribution to LotusPay, you agree that your contribution is licensed under the repository's MIT License (`LICENSE`), that you have the legal right to submit it, and that it does not incorporate third-party copyleft-licensed (`GPL`, `AGPL`, `LGPL`, `MPL`) or proprietary code without explicit maintainer approval.

## Local Development Setup

Requires Node.js `22` (see `.nvmrc`):

```bash
npm ci
npm run dev
```

## Full Verification Before Opening a PR

```bash
npm run verify
```

This runs TypeScript strict checking (`tsc --noEmit`), all Vitest unit/mutant/property/token/stress suites, production build (`vite build`), and Playwright E2E + `@axe-core/playwright` WCAG 2.2 AA audits across phone (`390×844`) and desktop (`1280×800`).
