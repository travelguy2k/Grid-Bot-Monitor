# Security

## Threat model

| Threat | Mitigation |
| --- | --- |
| Host (or a compromised host) ships malicious web code | Open source, published build hashes, strict CSP (`connect-src` = Pionex + optional localhost relay only), signed native apps, self-host option |
| A bug or injected code sends a harmful Pionex request | Endpoint and POST-body field allowlist enforced in `core`, Electron main process, Capacitor native transport, and the optional personal relay: read-only `GET`s plus exactly `futuresGrid/pauseCheck`, `pause`, `resumeCheck`, `resume` with per-field checks. Everything else throws before a request is sent. Tests pin the list and fail if a new POST path appears in `core` |
| Key with "Bot trading" is broader than pause/resume | Pionex offers nothing narrower, so the allowlist above is the guard. Onboarding says so plainly; start with a read-only key for monitoring, or enable `Bot trading` for pause/resume (never Withdraw) |
| Stolen device or open app | Secret encrypted at rest: Argon2id + AES-256-GCM passphrase envelope on web (with 15-min inactivity auto-lock and passphrase step-up); Android Keystore AES-256-GCM + biometric/device-credential step-up on Android; macOS Keychain (`safeStorage`) + Touch ID step-up on macOS. Pause/resume requires fresh confirmation, valid for 10 min |
| Accidental pause from a stray tap | Press-and-hold 1 s or slide-to-confirm; a single tap never acts; idempotency guard against double taps; controls disabled when data is stale or offline |
| Resuming late after the device slept | Gap-candle verification checks unwatched periods (> 90 s); never resumes late automatically — asks instead |
| A relay sees responses or DNS rebinding | No shared relay. The optional personal relay binds to `127.0.0.1`, validates the `Host` and `Origin` headers, and enforces the same path + POST-field allowlist |
| Backup file leaks | Backups (settings and saved resume plans) are encrypted with Argon2id + AES-256-GCM from your passphrase and never sent to a server |
| CSV formula injection in exports | Cells starting with `= + - @` are neutralised |

## IP whitelisting

Pionex lets you restrict a key to fixed IP addresses. A phone's IP changes, so a whitelisted
control key will stop working on mobile data. A read-only key can skip the whitelist; for a
control key, choose between whitelisting (works only from your home or VPN IP) and relying on the
allowlist plus keeping the secret safe.

## Reporting a vulnerability

Please open a private security advisory on the repository rather than a public issue.
