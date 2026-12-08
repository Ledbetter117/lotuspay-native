# Security & Privacy Policy

## Local-First Security Architecture

LotusPay is engineered as an isolated, zero-backend Progressive Web App:
- **Zero servers, accounts, or cloud sync:** All jobs, pay rates, shifts, and paycheck records reside exclusively on the user's device (IndexedDB + localStorage mirror).
- **Strict Content Security Policy (CSP):** `default-src 'self'; script-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'` blocks third-party scripts and outbound exfiltration.
- **Hardened Import Validation:** JSON backup imports enforce strict Zod schema validation, 5 MB file-size limits, date bounds (`1900–2200`), prototype-pollution key rejection, and referential integrity checks.
- **Read-Only Corruption Recovery:** Unparseable local storage records are never silently overwritten; users can export raw rescue backups cleanly.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.x` (latest) | Yes |
| `< 1.0` | No |

## Reporting a Vulnerability

If you discover a security or privacy vulnerability:
1. **Do not open a public issue.**
2. Use GitHub **Private Vulnerability Reporting** (Security tab → Advisories → Report a vulnerability) on this repository.
3. Include a description, minimal reproduction steps, and potential impact (using synthetic data only — never real pay or personal records).
4. Maintainers aim to acknowledge reports within 48 hours and coordinate a fix before public disclosure.
