# Browser edition packaging history

For the current native SwiftUI app, see [local iPhone installation](../ios/README.md). The material below describes the earlier web package.

LotusPay is an isolated, zero-backend Progressive Web App (PWA). Every calculation, theme, and shift record lives inside the nurse's iPhone with zero server dependencies.

Because Apple restricts iOS devices from running local `.html` files directly out of the Apple **Files** app with full IndexedDB + Service Worker storage (Files uses sandboxed QuickLook), there are **two official Apple-supported ways** to install LotusPay onto an iPhone for local offline use:

---

## Option A (Recommended): Isolated HTTPS iPhone PWA — Zero Mac, Zero $99 Apple Fee

When served once over HTTPS, iPhone Safari caches all 14 LotusPay assets permanently via `sw.js` and installs a standalone Home Screen app (`apple-touch-icon.png` 180×180 + `manifest.webmanifest`) with its own isolated on-device IndexedDB storage. After that one-time install, the iPhone needs **zero internet connection** to run LotusPay.

### Fast Path 1 — Automatic GitHub Pages (Included in This Repo!)
1. Push the clean repository to GitHub (`main` branch).
2. In GitHub: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. The included `.github/workflows/deploy-pages.yml` automatically builds and publishes LotusPay to:
   `https://Ledbetter117.github.io/lotuspay/`
4. Send that URL + `docs/IPHONE-INSTALL-GUIDE.md` to the nurse. They open it once in Safari → **Share → Add to Home Screen** — done!
   - Even if you later take the site down, the cached app continues working offline on their iPhone.

### Fast Path 2 — Standalone Release Zip (Zero Toolchain Required)
Build a completely independent release archive:

```bash
npm run build
npm run package:release
```

This creates:
- `release/lotuspay-v1.0.0-iphone-pwa.zip` (complete static `app/` folder + `IPHONE-INSTALL-GUIDE.md` + `LICENSE`)
- `release/SHA256SUMS.txt` (SHA-256 verification checksums)

Drop the unzipped `app/` folder onto **any** free static HTTPS host (Cloudflare Pages, Netlify Drop, Vercel Static, or a private HTTPS LAN host) — no Node.js, database, or backend server needed.

---

## Option B (Optional Future Path): Native iOS `.ipa` via Capacitor + TestFlight

If you later want to distribute LotusPay through Apple **TestFlight** or the **iOS App Store** as a native `.ipa` binary:

**Apple platform requirements (enforced by Apple):**
- A **macOS** machine with **Xcode** installed
- An **Apple Developer Program** membership ($99/year) for TestFlight/App Store distribution
  *(Note: free personal Apple ID sideloading via Xcode expires every 7 days and requires re-plugging the iPhone into a Mac weekly — which is why Option A PWA is far superior for everyday independent nurse use unless you specifically want TestFlight/App Store.)*

**Exact Capacitor wrap steps (on macOS with Xcode):**
```bash
npm run build
npm install @capacitor/core @capacitor/cli @capacitor/ios
npx cap init "LotusPay" "app.lotuspay.rn" --web-dir dist
npx cap add ios
npx cap sync ios
npx cap open ios
```

LotusPay's `src/main.tsx` already detects Capacitor (`'Capacitor' in window`) and automatically skips browser Service Worker registration inside a native iOS shell so local bundled assets load natively with zero conflicts.
