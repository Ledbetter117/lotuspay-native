# Enforcing PR Guard Overwatch on `main` (Branch Protection / Rulesets)

After pushing LotusPay to GitHub, lock down `main` so **every change must pass PR Guard Overwatch** before merging.

## Option 1 — GitHub UI (60 Seconds)

1. Go to **Settings → Rules → Rulesets → New ruleset → New branch ruleset**.
2. Name: **`LotusPay Main PR Guard`**, Enforcement status: **Active**.
3. Target branches: **Default branch (`main`)**.
4. Enable these rules:
   - [x] **Restrict deletions**
   - [x] **Block force pushes**
   - [x] **Require a pull request before merging** (`1` approval recommended; dismiss stale approvals on new commits)
   - [x] **Require status checks to pass** (and check **Require branches to be up to date before merging**), adding all required checks from `.github/workflows/pr-guard.yml`:
     - `Guard 1 · Repo Sentinel & Hygiene`
     - `Guard 2 · Privacy, CSP & Engine Invariants`
     - `Guard 3 · Typecheck, Pay Math Suite & PWA Bundle`
     - `Guard 3b · Native Swift & Python Verifier Tests`
     - `Guard 4 · Phone/Desktop E2E, Offline PWA & WCAG 2.2 AA`
5. Click **Create**.

## Option 2 — Enable iPhone PWA Hosting on GitHub Pages

1. Go to **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. The next push to `main` (or manual run of **Actions → Deploy iPhone PWA to GitHub Pages**) publishes your isolated HTTPS iPhone app at:
   `https://Ledbetter117.github.io/lotuspay-native/`

## Option 3 — Automated CLI Setup (`gh api`)

```bash
OWNER="Ledbetter117"
REPO="lotuspay-native"

gh api --method PUT "repos/${OWNER}/${REPO}/branches/main/protection" \
  -H "Accept: application/vnd.github+json" \
  --input - <<'EOF'
{
  "required_status_checks": {
    "strict": true,
    "contexts": [
      "Guard 1 · Repo Sentinel & Hygiene",
      "Guard 2 · Privacy, CSP & Engine Invariants",
      "Guard 3 · Typecheck, Pay Math Suite & PWA Bundle",
      "Guard 3b · Native Swift & Python Verifier Tests",
      "Guard 4 · Phone/Desktop E2E, Offline PWA & WCAG 2.2 AA"
    ]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "dismiss_stale_reviews": true,
    "required_approving_review_count": 1
  },
  "restrictions": null,
  "allow_force_pushes": false,
  "allow_deletions": false
}
EOF
```
