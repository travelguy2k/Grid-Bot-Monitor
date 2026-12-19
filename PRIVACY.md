# Privacy Policy — GridPilot

**Effective date:** December 18, 2026

GridPilot is a local-first, non-custodial companion app for monitoring and controlling Pionex grid bots. The developer operates **no backend servers**, **no user accounts**, **no analytics**, and **no crash-reporting or advertising SDKs**. We cannot see your Pionex API key, balances, bots, positions, fills, or actions.

## Data collected by the developer

**None.** GridPilot does not collect, transmit, store, sell, or share any personal or financial data with the developer or any third party.

## What leaves your device

| Destination | What is sent | When |
| --- | --- | --- |
| Pionex (`api.pionex.com`, `ws.pionex.com`) | Public market-data requests and HMAC-signed API requests carrying your Pionex API key and request signature (never your API secret) | Whenever you connect an API key and the app or its Android background widget/alert worker runs |
| Local personal relay (`127.0.0.1`, optional, browser version only) | The same signed requests above, forwarded locally to Pionex to bypass browser CORS | Only if you manually start the local relay on your own computer |

Nothing else leaves your device. No third-party scripts, trackers, telemetry, or external font CDNs are loaded.

## What stays on your device

* Your encrypted Pionex API key and secret (Android Keystore AES-256-GCM on Android; macOS Keychain via `safeStorage` on macOS; Argon2id + AES-256-GCM envelope on web).
* App settings, daily snapshots, audit log, alert history, and local resume plans.
* Android cloud backups and device transfers are explicitly disabled (`allowBackup="false"`, `dataExtractionRules` excludes all app data) so credentials never leave the device.
* Encrypted settings/plan backups are files you export and move yourself; they are never uploaded to any server.

## Deleting your data

Open **Settings → Delete all data** inside GridPilot at any time to wipe your stored API credentials, settings, logs, widget snapshots, and resume plans from the device, or uninstall the app.

## Security & transparency

GridPilot is open source under the MIT licence, enforces a strict endpoint and field allowlist (read-only `GET`s plus Futures Grid `pauseCheck`, `pause`, `resumeCheck`, and `resume`), and never requests or supports withdrawal permissions. GridPilot is an independent project and is not affiliated with or endorsed by Pionex.

## Contact

Questions or privacy inquiries: open an issue or private security advisory at [github.com/travelguy2k/Grid-Bot-Monitor](https://github.com/travelguy2k/Grid-Bot-Monitor).
