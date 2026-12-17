# Security & Privacy Policy

## Local-First Security Architecture

LotusPay is engineered as a local-first, zero-backend application across both its Browser Progressive Web App and native iOS SwiftUI editions:
- **Zero servers, accounts, or cloud sync:** All jobs, pay rates, shifts, and paycheck records reside locally on the user's device (IndexedDB + `localStorage` mirror in the Browser PWA; encrypted Core Data with `FileProtectionType.complete` and `isExcludedFromBackup` in the native iOS app, with zero outbound network APIs).
- **Content Security Policy (CSP — Browser PWA, `index.html`):** `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; form-action 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'` restricts scripts, connections, workers, frames, and objects to local origin (with `'unsafe-inline'` scoped to styles for runtime theme tokens).
- **Hardened Import Validation:** JSON backup imports enforce strict schema validation (Zod on Web; strict structural and domain validation in Swift `LotusData`), 5 MB file-size limits, date bounds (`1900–2200`), prototype-pollution key rejection, and referential integrity checks.
- **Read-Only Corruption Recovery:** When local storage cannot be parsed, the app enters read-only recovery mode so normal edits do not overwrite the stored data, and provides a raw rescue export path before any user-confirmed reset.
- **Diagnostics & Privacy Scope:** Support diagnostics are designed to omit personal and pay records — native iOS emits closed-enum failure codes (`SupportDiagnostic`), and Web support reports use structured/redacted metadata rather than raw ledger dumps. Always review exported text before sharing, and use synthetic data for bug reports (full JSON backups contain your shift and pay ledger and should never be posted publicly).

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.x` (latest) | Yes |
| `< 1.0` | No |

## Reporting a Vulnerability

If you discover a security or privacy vulnerability:
1. **Do not open a public issue.**
2. Use GitHub **Private Vulnerability Reporting** directly at [https://github.com/Ledbetter117/lotuspay-native/security/advisories/new](https://github.com/Ledbetter117/lotuspay-native/security/advisories/new) (Security tab → Advisories → Report a vulnerability).
3. Include a description, minimal reproduction steps, and potential impact (using synthetic data only — never real pay or personal records).
4. Maintainers aim to acknowledge reports within 48 hours and coordinate a fix before public disclosure.
