# Security

## Threat model

| Threat | Mitigation |
| --- | --- |
| Host (or a compromised host) ships malicious web code | Open source, published build hashes, strict CSP (`connect-src` = Pionex + optional localhost relay only), signed native apps, self-host option |
| A bug or injected code sends a harmful Pionex request | Endpoint and POST-body field allowlist enforced in `core`, Electron main process, Capacitor native transport, and the optional personal relay: read-only `GET`s plus exactly `futuresGrid/pauseCheck`, `pause`, `resumeCheck`, `resume` with per-field checks. Everything else throws before a request is sent. Tests pin the list and fail if a new POST path appears in `core`. On Android, the background resume-watcher foreground service uses a separate, narrower native client allowlisted strictly to `futuresGrid/resumeCheck` (`{buOrderId}`) and immediate `futuresGrid/resume` (`{buOrderId, isResumeImmediate: true}`) — no pause, create, cancel, or adjust — while the 15-minute refresh job and widgets stay `GET`-only and never pause or resume |
| Key with "Bot trading" is broader than pause/resume | Pionex offers nothing narrower, so the allowlist above is the guard. Onboarding says so plainly; start with a read-only key for monitoring, or enable `Bot trading` for pause/resume (never Withdraw) |
| Stolen device or open app | Secret encrypted at rest: Argon2id + AES-256-GCM passphrase envelope on web (with 15-min inactivity auto-lock and passphrase step-up); Android Keystore AES-256-GCM + biometric/device-credential step-up on Android; macOS Keychain (`safeStorage`) + Touch ID step-up on macOS. Interactive pause/resume requires fresh confirmation, valid for 10 min. On Android, a user-armed device-side resume plan can be fired in the background by the foreground service using the key kept in the Android Keystore while showing an ongoing notification (unless the plan is set to ask-first or an unwatched gap occurs) |
| Accidental pause from a stray tap | Press-and-hold 1 s or slide-to-confirm; a single tap never acts; idempotency guard against double taps; controls disabled when data is stale or offline |
| Resuming late after the device slept | Both the web app and the Android foreground resume watcher check unwatched gaps (> 90 s) against missed candles and timers; they never resume late automatically — they ask instead. Atomic claim and tombstone guards prevent duplicate resumes between the app and service, and a mid-resume process death does not auto-resend without re-checking bot status |
| A relay sees responses or DNS rebinding | No shared relay. The optional personal relay binds to `127.0.0.1`, validates the `Host` and `Origin` headers, and enforces the same path + POST-field allowlist |
| Backup file leaks | Backups (settings and saved resume plans) are encrypted with Argon2id + AES-256-GCM from your passphrase and never sent to a server |
| CSV formula injection in exports | Cells starting with `= + - @` are neutralised |

## Android background resume watcher

While a bot is paused with a device-side resume plan, Android runs a non-exported `specialUse` foreground service with an ongoing notification so plans can be evaluated while the screen is off:

- Uses the API key stored in the Android Keystore, contacts only Pionex, and never logs keys or signatures.
- Its native POST client is strictly allowlisted to `futuresGrid/resumeCheck` (`{buOrderId}`) and immediate `futuresGrid/resume` (`{buOrderId, isResumeImmediate: true}`); it cannot pause, create, cancel, or adjust bots.
- Never resumes late after an unwatched gap (> 90 s) — it notifies and asks instead.
- Stops automatically when no watched plans remain, and is cleared/stopped immediately if you clear credentials or delete all data.
- The 15-minute background refresh job and home-screen widgets remain strictly read-only and never pause or resume bots.
- Best-effort reliability: set battery usage to **Unrestricted** so Android is less likely to kill the watcher, but Android OS policies, battery limits, network loss, or a reboot before first unlock can still stop it.

## IP whitelisting

Pionex lets you restrict a key to fixed IP addresses. A phone's IP changes, so a whitelisted
control key will stop working on mobile data. A read-only key can skip the whitelist; for a
control key, choose between whitelisting (works only from your home or VPN IP) and relying on the
allowlist plus keeping the secret safe.

## Reporting a vulnerability

Please open a private security advisory on the repository rather than a public issue.
