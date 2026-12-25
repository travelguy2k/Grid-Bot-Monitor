# GridPilot — Google Play Store Listing & Review Guide

Ready-to-paste copy and Play Console form answers for **GridPilot** (`app.gridpilot.android`).

---

## Store Listing

- **App name:** `GridPilot`
- **Package ID (`applicationId`):** `app.gridpilot.android`
- **Category:** Finance
- **Short description (78 / 80 chars):**
  > Monitor & pause/resume Pionex futures grid bots with smart triggers & widgets.

- **Full description:**
  > GridPilot is an independent, open-source companion app for monitoring and managing your Pionex futures grid bots directly from your phone.
  >
  > **Key Features**
  > - **Live Overview & Gauges:** Track equity, daily grid profit, funding fees, APR, liquidation distance, and real-time Stoch RSI / MACD / Bollinger indicators on an OLED-friendly dashboard.
  > - **Smart Pause & Auto-Resume Triggers:** Pause instantly or at a chosen number of grid lines, and configure flexible auto-resume rules by Price, Grids (up, down, or either direction), Percent move, Stoch RSI (including two-sided extremes and early %K/%D turns), or Timer. Plain price resumes run on Pionex's servers; device-side resume plans (Stoch RSI, timer, anti-wick, ask-first, or combined rules) are watched on Android by a foreground service with an ongoing notification while the bot is paused, and ask instead of resuming late after an unwatched gap (> 90 s).
  > - **Saved Trigger Profiles:** Keep 4 per-symbol profiles (Price, Grids, %, Stoch RSI) with multi-trigger combinations and one-touch long-press execution.
  > - **Home-Screen Widgets & Alerts:** Strictly read-only home-screen widgets and 15-minute background refresh job (never pause, resume, place, or modify orders) plus alerts for sudden moves, liquidation proximity, and Stoch RSI zones.
  > - **Private by Design:** No developer accounts, no telemetry, no analytics, and no backend servers. Your API key is stored locally in Android Keystore, requests are signed on your device and contact only Pionex, and the background resume watcher can send only resumeCheck and an immediate resume (never pause, create, cancel, or adjust).
  > - **Full Demo Mode:** Tap **Try demo** on launch to explore every screen and trigger workflow with simulated data—no API key required.
  >
  > **Important Disclosures**
  > - GridPilot is an **unofficial, independent third-party companion tool** and is not affiliated with, endorsed by, or sponsored by Pionex.
  > - GridPilot is **non-custodial**: it never holds user funds, cannot deposit or withdraw assets, and only communicates with Pionex using permissions you explicitly grant to your own API key (read-only mode is fully supported).
  > - **Background resume watching is best-effort:** Watching device-side resume plans while your phone sleeps requires setting battery usage to **Unrestricted** (and removing GridPilot from Sleeping apps on devices such as Samsung). Even then, Android OS restrictions, battery limits, loss of network, or a reboot before first unlock can stop the watcher; if watching is interrupted for more than 90 seconds, GridPilot asks instead of resuming late.
  > - Cryptocurrency trading involves substantial risk of loss. Nothing in this app is financial or investment advice.

---

## Store Assets

- **App Icon (512×512 PNG):** `docs/store/gridpilot-icon-512.png`
- **Feature Graphic (1024×500 PNG):** `docs/store/gridpilot-feature-1024x500.png`
- **Privacy Policy URL:** `https://travelguy2k.github.io/Grid-Bot-Monitor/privacy.html`

---

## Play Console Declarations

### App Access (for Google Play Reviewers)
- Select **"All or some functionality is restricted"** (or **"All functionality is available without special access"** with note):
  > GridPilot includes a full interactive demo mode that requires no account or API key. On the welcome screen, tap **"Try demo"** to test all dashboards, charts, indicators, pause/resume trigger sheets, Stoch RSI rules, history, alerts, and widget previews using simulated bot data.

### Data Safety
- **Does your app collect or share any of the required user data types?** → **No**
- Explanation: GridPilot has no developer-operated servers, no analytics, no ads, and no crash telemetry. All settings and encrypted API keys remain strictly on the user's device (Android Keystore + local storage). Network requests from the app, the 15-minute read-only refresh job, and the resume-watcher foreground service go directly from the user's device to `api.pionex.com` and `ws.pionex.com`.

### Foreground Service Permissions (`specialUse`)
- **Required Play Console declaration:** Declare **`FOREGROUND_SERVICE_SPECIAL_USE`** (manifest uses `android:foregroundServiceType="specialUse"` with `PROPERTY_SPECIAL_USE_FGS_SUBTYPE`). Standard `dataSync` is not suitable because Android enforces a 6-hour/day limit on `dataSync` and blocks starting it at boot, whereas a user-armed pause/resume condition on a paused bot may wait longer.
- **Note on battery settings:** GridPilot opens standard App Info settings (`ACTION_APPLICATION_DETAILS_SETTINGS`) to guide users to set battery to **Unrestricted** and does **not** request `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`.
- **Suggested Play Console declaration wording:**
  > GridPilot runs a user-initiated `specialUse` foreground service only while one or more paused Pionex Futures Grid bots have an active device-side resume plan configured by the user (such as Stoch RSI, timer, anti-wick, ask-first, or combined conditions). While active, the service shows a persistent ongoing notification naming the watched bot(s) and what condition it is waiting for, and stops automatically as soon as no watched plans remain. It reads the user's locally stored API key from the Android Keystore, communicates exclusively with Pionex (`api.pionex.com`), and is hard-restricted to read-only market/status checks plus `futuresGrid/resumeCheck` and an immediate `futuresGrid/resume` (it cannot pause, create, cancel, or adjust bots). If monitoring is interrupted for more than 90 seconds (for example due to network loss, battery limits, Android OS restrictions, or a reboot before first unlock), the service never resumes late — it notifies the user and asks for confirmation instead. Background watching is best-effort and cannot be guaranteed under OS or battery limits. The app's 15-minute periodic refresh job and home-screen widgets are strictly read-only and never pause or resume bots.
- **Suggested demo video for Play Console review (if prompted):** Pause a bot with a device-side resume plan (e.g., timer or Stoch RSI), show the ongoing notification appearing with the watched bot and condition, tap the notification to return to the app, and show the notification and foreground service stopping when the plan is cleared or completes.

### Financial Features
- Declare that the app is a **non-custodial third-party API monitoring and bot-control companion** (not an exchange, broker, wallet, or custodian; does not process payments, deposits, or withdrawals).

### Content Rating & Target Audience
- Target audience: **18+** (Finance / Crypto trading tool).
- IARC questionnaire: No violence, no gambling, no user-generated social content, no ads.
