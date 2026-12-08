## Summary

<!-- What changed and why? Link any issue number if applicable. -->

## Risk Zone Checklist (Reviewed by PR Guard Overwatch)

- [ ] **Local-first & Privacy:** Zero outbound network calls, analytics, tracking, or PII in code/tests/logs
- [ ] **Exact Pay Math (if `src/engine/` changed):** All currency math uses `BigInt` integer cents (`ROUND_HALF_UP`), with unit/property tests proving `0¢` drift
- [ ] **iPhone PWA & Offline (if `public/`, `index.html`, or `vite.config.ts` changed):** Base-path (`./`) portable, PNG `apple-touch-icon` intact, offline reload passes with `0` console/503 errors
- [ ] **Design & Accessibility (if UI/CSS/tokens changed):** Verified on `390×844` phone & `1280×800` desktop across all 4 Lotus themes (`Lotus Dawn`, `Lavender Lotus`, `Jade Pond`, `Moonlit Lotus`) with WCAG 2.2 AA (`0` axe violations)
- [ ] **Repo Hygiene:** No `.env`, credentials, local machine paths, or files > 500 KB

## Local Verification Run

```bash
npm run verify
```

- [ ] `npm run typecheck` passed
- [ ] `npm test` passed
- [ ] `npm run build` passed
- [ ] `npm run e2e` passed
