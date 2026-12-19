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
  > - **Smart Pause & Auto-Resume Triggers:** Pause instantly or at a chosen number of grid lines, and configure flexible auto-resume rules by Price, Grids (up, down, or either direction), Percent move, Stoch RSI (including two-sided extremes and early %K/%D turns), or Timer.
  > - **Saved Trigger Profiles:** Keep 4 per-symbol profiles (Price, Grids, %, Stoch RSI) with multi-trigger combinations and one-touch long-press execution.
  > - **Home-Screen Widgets & Alerts:** View-only home-screen widgets (never place or modify orders) and background alerts for sudden moves, liquidation proximity, and Stoch RSI zones.
  > - **Private by Design:** No developer accounts, no telemetry, no analytics, and no backend servers. Your API key is stored locally in Android Keystore and requests are signed directly on your device to Pionex.
  > - **Full Demo Mode:** Tap **Try demo** on launch to explore every screen and trigger workflow with simulated data—no API key required.
  >
  > **Important Disclosures**
  > - GridPilot is an **unofficial, independent third-party companion tool** and is not affiliated with, endorsed by, or sponsored by Pionex.
  > - GridPilot is **non-custodial**: it never holds user funds, cannot deposit or withdraw assets, and only communicates with Pionex using permissions you explicitly grant to your own API key (read-only mode is fully supported).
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
- Explanation: GridPilot has no developer-operated servers, no analytics, no ads, and no crash telemetry. All settings and encrypted API keys remain strictly on the user's device (Android Keystore + local storage). Network requests go directly from the user's device to `api.pionex.com` and `ws.pionex.com`.

### Financial Features
- Declare that the app is a **non-custodial third-party API monitoring and bot-control companion** (not an exchange, broker, wallet, or custodian; does not process payments, deposits, or withdrawals).

### Content Rating & Target Audience
- Target audience: **18+** (Finance / Crypto trading tool).
- IARC questionnaire: No violence, no gambling, no user-generated social content, no ads.
