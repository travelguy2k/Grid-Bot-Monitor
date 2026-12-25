# GridPilot

Monitor your Pionex grid bots and pause/resume Futures Grid bots fast during price spikes and dips.
Phone-first, widget-first. **Your API key never leaves your device**, and whoever hosts the app
can't see your bots, balances or actions.

## Download

Get the Android app (`.apk`) and the Mac app (`.dmg`) from the [Releases page](https://github.com/travelguy2k/Grid-Bot-Monitor/releases). Install steps, key advice and privacy notes are in each release's notes.

**Mac:** open the `.dmg` and drag GridPilot to Applications. The app isn't registered with Apple, so the
first time macOS says it can't check it: open **System Settings → Privacy & Security**, scroll down and
click **Open Anyway** next to GridPilot, then confirm. After that it opens normally. Closing the window
keeps GridPilot watching in the Dock; quit with ⌘Q. The key is kept encrypted with your Mac's Keychain,
and Touch ID is asked before pause or resume.

- Start with a **read-only** Pionex API key (`Enable reading` + `Bot reading`) for monitoring, or enable **Bot trading** to pause and resume Futures Grid bots. Never enable **Withdraw**.
- Your key stays encrypted on your phone or Mac and goes only to Pionex. No accounts, no analytics.
- Not affiliated with Pionex. Not financial advice; use at your own risk.

> Status: **v0.1.18** — shared `core` package, phone-first web app, Android app (Capacitor +
> foreground resume watcher for device-side plans, 15-minute read-only background refresh,
> home-screen widgets, and phone/watch alerts), and macOS app
> (Electron + Keychain + Touch ID + WidgetKit desktop widget). (Previously named GridWatch.)

## Trust model in one paragraph

Requests are signed on your device and sent from your device straight to Pionex. There are no
accounts, no user database and no analytics. The hosting server only serves static files and an
optional anonymous price-alert service that uses public market data. The app can send exactly
four kinds of write request (futures grid pause/resume and their dry-run checks), enforced in
`packages/core/src/pionex/allowlist.ts` before any request is built. On Android, the background
resume-watcher foreground service is narrower still: it reads the key kept in the Android Keystore,
contacts only Pionex, and can send only `futuresGrid/resumeCheck` and an immediate
`futuresGrid/resume` (no pause, create, cancel, or adjust). The 15-minute background refresh job
and the home-screen widgets themselves never pause or resume. See `PRIVACY.md` and `SECURITY.md`.

## Important Pionex facts (Phase 0, Dec 2026)

- **Browsers can't call Pionex.** No CORS headers, and the price WebSocket rejects browser origins.
  The Android and macOS apps are the full clients. The browser version runs in mock mode, or
  against your real key through the optional localhost-only [personal relay](tools/personal-relay/README.md).
- Pause/resume needs the **Bot trading** key permission. There's nothing narrower, and it also
  allows creating/cancelling bots, which is why the app-side allowlist matters.
- Pionex can **resume a paused futures grid at a price on its own servers**. GridPilot uses that for
  plain price triggers and Quick Pause, so they work while your phone sleeps.
- **Device-side resume plans on Android** (Stoch RSI, timer, anti-wick, ask-first, or combined
  conditions) are watched by a native foreground service while a bot is paused, showing an ongoing
  notification. It uses the key kept in the Android Keystore, contacts only Pionex, and can send
  only `resumeCheck` and an immediate `resume` (never pause, create, cancel, or adjust). If
  watching is interrupted for more than 90 seconds, it asks instead of resuming late. Set
  GridPilot's battery setting to **Unrestricted** (on Samsung devices, also remove it from
  Sleeping apps). Background watching is best-effort and cannot be guaranteed: Android, battery
  limits, no network, or a reboot before first unlock can stop it. The 15-minute background
  refresh job and the home-screen widgets themselves still never pause or resume.
- There's **no bot fill history** endpoint. Daily grid counts come from snapshots, so history starts
  when the app first sees a bot.

Full report: [`phase0/PHASE0-REPORT.md`](phase0/PHASE0-REPORT.md).

## Layout

```
packages/core     platform-neutral TypeScript: Pionex client, signing, allowlist, grid maths,
                  gauge model, spike detector, Stoch RSI, triggers, stats, events, mock Pionex
tools/personal-relay   optional localhost-only relay for the browser version (Node 22, no deps)
apps/web          phone-first PWA: React 19, Vite, Tailwind v4
apps/android      Capacitor Android shell, Keystore vault, resume-watcher foreground service,
                  15-minute read-only refresh worker, widgets & watch alerts
apps/desktop      Electron macOS app (Keychain, Touch ID, direct Pionex transport) + SwiftUI widget
deploy/           local, Hostinger VPS and self-host bundles (planned)
phase0/           Pionex API findings and the CORS test page
```

## Develop

Needs Node 22+ and pnpm 10.

```sh
pnpm install
pnpm test        # Vitest in packages/core
pnpm typecheck
pnpm lint
pnpm relay       # optional personal relay on 127.0.0.1:8788
pnpm dev         # web app on http://localhost:5173 (open the demo, or connect a key via the relay)
pnpm build       # production build with the strict CSP, in apps/web/dist
pnpm e2e         # Playwright: screenshots at 360/390/430 px, flows, privacy checks
```

Screenshots from the last test run are in `apps/web/e2e/screenshots/`.

## Web app (Phase 2)

- **Overview**: total equity and today's change, APR / grids / funding / running stats (tap any
  for its definition), a swipeable row of 270° grid gauges with Stoch RSI rings, a card per bot,
  recent activity, and demo controls to simulate spikes and dips.
- **Pause** (hold 1 s; tap for options): keep TP/SL, and optionally auto-resume on price, Stoch RSI,
  a timer, or a mix. Plain price levels are sent to Pionex so they work with the app closed.
- **Quick Pause** (hold 1 s): pause now, resume at ± an offset from the confirmed pause price.
  Defaults are percent (XRP ±1.6%, BTC −1.2%, others ±1.5%); a fixed price offset is still available, up / down / either.
- **Resume** (hold 1 s), trigger editor, drag the flags on a paused bot's gauge, pause-all.
- **Bots, History** (control log with CSV export, daily rows, equity and drawdown), **Alerts**,
  **Settings** (theme, gauges, Stoch RSI mode, anti-wick, ask-first, day boundary, auto-lock,
  encrypted settings backup, widget previews, erase all).
- **Real key**: the secret is encrypted on the device with Argon2id + AES-GCM from your
  passphrase; the app locks after inactivity and asks for the passphrase again before controls
  (step-up). The browser version reaches Pionex only through your own localhost relay.

## Mock mode

`@gridwatch/core/mock` is a fake Pionex speaking the same JSON: two futures grids (XRP long 5x,
BTC neutral 3x geometric) and one spot grid (ETH), live prices with injectable spikes and dips
(`injectMove`), grid fills, funding every 8h, and pause/resume with realistic delay, Pionex-side
resume triggers and optional failures (`failureRate`), plus a read-only-key mode. The real client
runs against it unchanged, so the whole product can be demoed without a key.

## Shared test vectors

- `packages/core/test/vectors/signing-vectors.json` holds the signing vectors from Pionex's docs.
- `packages/core/test/vectors/resume-vectors.json` holds the shared resume-plan, price-watcher,
  Stoch RSI tracker, and gap-check vectors that both TypeScript (`packages/core`) and Android Java
  (`apps/android`) must pass.

## Licence

MIT. See `LICENSE`.
