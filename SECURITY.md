# Security

## Threat model

| Threat                                                | Mitigation                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host (or a compromised host) ships malicious web code | Open source, published build hashes, Subresource Integrity, strict CSP (`connect-src` = Pionex + your push service only), signed native apps, self-host option                                                                                                                           |
| A bug or injected code sends a harmful Pionex request | Endpoint allowlist in `core` (and the native ports): read-only GETs plus exactly `futuresGrid/pauseCheck`, `pause`, `resumeCheck`, `resume`, with per-field checks. Everything else throws before a request is built. Tests pin the list and fail if a new POST path appears in the code |
| Key with "Bot trading" is broader than pause/resume   | Pionex offers nothing narrower, so the allowlist above is the guard. Onboarding says so plainly. Start with a read-only key                                                                                                                                                              |
| Stolen device or open app                             | Secret encrypted at rest (AES-256-GCM; passkey PRF or Argon2id passphrase on web, Android Keystore + biometrics, macOS Keychain + Touch ID); auto-lock after 15 min; pause/resume needs a fresh biometric/passkey/passphrase confirmation, valid for 10 min                              |
| Accidental pause from a stray tap                     | Press-and-hold 1 s or slide-to-confirm; a single tap never acts; idempotency guard against double taps; controls disabled when data is stale or offline                                                                                                                                  |
| Resuming late after the device slept                  | Never resumes late automatically; asks instead                                                                                                                                                                                                                                           |
| A relay sees responses                                | No shared relay. The optional personal relay binds to 127.0.0.1 and refuses other origins                                                                                                                                                                                                |
| Backup file leaks                                     | Backups are encrypted with a passphrase and never sent to a server                                                                                                                                                                                                                       |
| CSV formula injection in exports                      | Cells starting with `= + - @` are neutralised                                                                                                                                                                                                                                            |

## IP whitelisting

Pionex lets you restrict a key to fixed IP addresses. A phone's IP changes, so a whitelisted
control key will stop working on mobile data. A read-only key can skip the whitelist; for a
control key, choose between whitelisting (works only from your home or VPN IP) and relying on the
allowlist plus keeping the secret safe.

## Reporting a vulnerability

Please open a private security advisory on the repository rather than a public issue.
