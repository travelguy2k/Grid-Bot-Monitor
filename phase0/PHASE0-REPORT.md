# GridWatch · Phase 0 report

Date: 8 Dec 2026. Sources checked: the official Pionex docs at https://www.pionex.com/docs/api-docs (Bot API, API key permissions, Trade WebSocket, change log dated up to 2026-12-07), the older docs at https://pionex-doc.gitbook.io/apidocs, and the Pionex help articles "Pionex API: Complete Guide" and "Bot Pause Feature (Spot & Futures)".

Where the docs and the spec disagree, the docs win, as the spec asks. The items marked **Spec change** need your OK.

---

## 1. Headline: browsers can't call Pionex (CORS is blocked)

Tested from a real browser (Chromium, origin `https://example.com`, with a CORS-enabled control host that worked):

| Test | Result |
|---|---|
| Public GET `/api/v1/market/tickers` | **Blocked.** No `Access-Control-Allow-Origin` header on any response. |
| Signed GET `/api/v1/bot/orders` (custom `PIONEX-*` headers) | **Blocked.** Needs a preflight; `OPTIONS` returns `404 Route Not Found`. |
| Same requests from Pionex's own origin | Worked (public data; signed call answered `INVALID_APIKEY` for a dummy key), so the endpoints are up. |
| Public WebSocket `wss://ws.pionex.com/wsPub` | **Blocked from browser pages.** It failed in my test browser and in Chrome on your Mac (8 Dec). Native apps and servers can still connect, because browser origin checks don't apply to them. |

Pionex's own guide also says browsers "can't keep secrets" and recommends signing in a backend you control.

**What this means (per the spec's own CORS-blocked branch):**
- The **Android app** (Capacitor native HTTP) and the **macOS app** (native networking) are the full clients.
- The plain-browser PWA shows "Use the Android/Mac app, or self-host", and mock mode still works there.
- No shared relay on your server. The self-host bundle gets an optional **personal relay** that runs only on the user's own machine, off by default.
- **Spec change:** Phase 2 says "test with my real read-only key" in the web app. In a plain browser that's only possible through the personal relay (or the Capacitor/macOS shells). I suggest building the personal relay early (a ~100-line local Node script, bound to localhost) so you can test the real key on your Mac before Phase 5.

**Please run** `phase0/cors-test.html` (open it in Chrome on the Mac and on the S23 Ultra). It makes the same three calls straight to Pionex with a strict CSP that allows only Pionex hosts. The key fields are optional.

---

## 2. Endpoints confirmed

Base `https://api.pionex.com`. Bot endpoints live under **`/api/v1/bot/orders/...`** (the spec's `…/futuresGrid/...` shorthand is correct once expanded).

| Purpose | Endpoint | Permission |
|---|---|---|
| List bots | `GET /api/v1/bot/orders` (types `spot_grid`, `futures_grid`, `future_hedge_grid`, `smart_copy`) | Bot reading |
| Futures grid detail | `GET /api/v1/bot/orders/futuresGrid/order?buOrderId=` | Bot reading |
| Spot grid detail | `GET /api/v1/bot/orders/spotGrid/order?buOrderId=` | Bot reading |
| Pause dry-run | `POST /api/v1/bot/orders/futuresGrid/pauseCheck` | **Bot trading** |
| Pause | `POST /api/v1/bot/orders/futuresGrid/pause` | Bot trading |
| Resume dry-run | `POST /api/v1/bot/orders/futuresGrid/resumeCheck` | **Bot trading** |
| Resume | `POST /api/v1/bot/orders/futuresGrid/resume` | Bot trading |
| Balances | `GET /api/v1/account/balances`, `GET /api/v1/wallet/balancesFull` | Enable reading |
| Funding fee history | `GET /uapi/v1/trade/fundingFee?symbol=X_USDT_PERP` | Enable reading |
| Symbols / precision | `GET /api/v1/common/symbols` | Public |
| Klines | `GET /api/v1/market/klines` intervals **`1M, 5M, 15M, 30M, 60M, 4H, 8H, 12H, 1D`** (uppercase; `5m` errors), max 500, newest first, `endTime` only | Public |
| Mark price, funding rate | `GET /api/v1/market/indexes?symbol=X_USDT_PERP`, `GET /api/v1/market/fundingRates` | Public |
| Mark klines | `GET /api/v1/market/markKlines` (latest bars only) | Public |

Signing matches the spec: HMAC-SHA256 hex of `METHOD + PATH + "?" + sorted query (incl. timestamp) + body`, headers `PIONEX-KEY` / `PIONEX-SIGNATURE`, ±20 s clock window. Body must be sent as the exact bytes signed. Rate limit 10 req/s per IP and per account, weight based, 429 ban for 60 s that grows if you keep hitting it. Errors usually come back as HTTP 200 with `result:false`.

### Futures grid order detail: useful fields
`status` (incl. `pre_pause`, `pausing`, `paused`, `pre_resume`, `resuming`, `running`…), `top`, `bottom`, `row`, `gridType` (`arithmetic`/`geometric`), `trend`, `leverage`, `quoteInvestment`, `position`, `positionOpenPrice`, `liquidationPrice`, `estimateLiquidationPriceUp/Down`, **`pausePrice`**, `triggerPausePriceUp/Down`, `stopLossEnabled`, `stopProfitEnabled`, `fundingFeePayment`, `marginBalance`, `createTime`.

**Correction after a closer read:** `gridProfit`, `exchangeOrderPairedCount` (completed grids), `totalFee` and `totalFundingFee` are documented only for cross-margin grids. Pionex's guide refers to `gridProfit` on isolated futures grids, so they probably arrive there too, but it's unconfirmed. `core` reads them when present and shows "not reported" otherwise. Your read-only key will confirm this in Phase 2. Unrealized PnL isn't a field; it's estimated from position, entry price and mark price.

### WebSocket
- Public `wss://ws.pionex.com/wsPub`: topics **`TRADE`** and **`DEPTH`** only. No kline or ticker stream.
- Private `wss://ws.pionex.com/ws` (signed query string): `ORDER`, `FILL`, `BALANCE` for **spot** orders. **No bot events.**

---

## 3. Things in the spec that are wrong or need changing

1. **Pionex already does price-triggered resume itself.** `resume` accepts `triggerResumePriceUp` / `triggerResumePriceDown` (either or both, whichever hits first) and keeps the bot paused until then, server-side. **Spec change (recommended):** Quick Pause and plain "resume at ≥ X / ≤ Y" triggers are sent to Pionex as a native conditional resume. That makes them work while the phone is asleep or the app is closed, with no foreground service. The on-device watcher is then needed only for what Pionex can't do: anti-wick hold, candle-close confirmation, Stoch RSI, AND-combinations, timers and "ask first". The UI shows which kind each trigger is ("Pionex-side" vs "on this device").
   - Constraint: Pionex validates up > current price and 0 < down < current price at the moment you set them.
   - Pionex also supports **conditional pause** (`mode: conditional`, `triggerPausePriceUp/Down`). Could be a v1 nice-to-have ("pause if price hits X"), not in the spec today.
2. **Pause/resume needs "Bot trading", and there is no narrower permission.** Bot trading also allows create, cancel, reduce, adjust and margin moves. So a control key is more powerful than the spec implies, and the app-side endpoint allowlist is the real safety net. The onboarding copy must say this plainly. "Trade" (spot) and Withdraw are not needed; per Pionex's guide the API has no withdrawal function for normal keys.
3. **Allowlist needs 4 POST paths, not 2:** `pause`, `resume`, plus the dry-runs `pauseCheck` and `resumeCheck`. Running the dry-run first gives a clean error ("can't pause a copy-trading sub-bot", "not running") before acting.
4. **Capability detection without touching a bot:** there's no "my key's permissions" endpoint. Safe probes: `GET /api/v1/account/balances` (Read), `GET /api/v1/bot/orders` (Bot reading), and `POST resumeCheck` on a **running** bot (a dry-run: answers `ORDER_NOT_PAUSED` if the key has Bot trading, `PERMISSION_DENIED` if not). Nothing is ever paused. Withdraw can't be detected via API; the app will say it can't rule it out and ask the user to confirm.
5. **What pause does to resting orders (accurate line for the Pause sheet):** "Pausing cancels the bot's open grid orders. Your position stays open, funding keeps accruing, and take-profit / stop-loss stay active unless you turn them off. Resuming re-places the grid around the current market price." The `pause` call also takes `stopLossEnabled` / `stopProfitEnabled`, so the sheet should show those two toggles (default on).
6. **Pause is asynchronous.** The call returns no status, so the app polls `futuresGrid/order` until `status` = `paused` (or `running` after resume) exactly as the spec says.
7. **Spot Grid pause exists in the Pionex app but not in the API.** Controls stay disabled on spot grids, as specified. Cross-margin (`future_hedge_grid`) is list-only: no detail, no pause.
8. **Klines:** interval names are uppercase (`5M`, `15M`, `60M`), no `startTime`, 500 per call. 5M keeps ~35 days of history, which is plenty for Stoch RSI warm-up. **Event-reaction stats** at +5m use 1M/5M candles, so only events from the last ~7 / 35 days can be measured at 1-minute / 5-minute precision; older events use 15M (104 days) or 60M. The "last 12 CPI releases" stat at 5-minute precision isn't possible from Pionex data alone. I'll fall back to 15M/60M candles and label the precision.
9. **No kline stream** on the public WebSocket. The forming candle for Stoch RSI is built locally from the `TRADE` stream (last price), seeded from REST klines.
10. **Price source:** futures grids trigger on Pionex's market price; the docs don't say mark vs last for resume triggers. The app will use last trade of the `_PERP` symbol from `TRADE`, show mark price from `/market/indexes` alongside, and label which is used.
11. **No bot fill history endpoint.** Daily grid count comes from snapshots of `exchangeOrderPairedCount` (count at local midnight vs now), and today's grid profit from `gridProfit` snapshots. That means **backfill of past days isn't possible** from the API; history starts when the app first sees the bot (lifetime totals still work for "since start" averages). The spec's fill-pairing path and fill log in History can only cover spot orders, not bot fills.
12. **Funding per bot:** `totalFundingFee` is on the bot detail, so per-bot funding works even when two bots share a symbol. Paid/received split and daily funding come from snapshots plus `/uapi/v1/trade/fundingFee` (per symbol).
13. **IP whitelisting is optional** (recommended by Pionex for keys that can trade). A phone's IP changes, so whitelisting a control key will break it on mobile data. Onboarding: read-only key can skip the whitelist; for a control key, explain the trade-off (whitelist = only works from home Wi-Fi/VPN IP; none = relies on the app's allowlist and keeping the secret safe).
14. **Signing sample:** Pionex's own guide URL-encodes the sorted query, while the older docs say "must not be URL-encoded". Both agree for plain values like ours. `core` will avoid parameters that need encoding and include both doc examples as test vectors.

---

15. **Your phone is a Samsung Galaxy S23 Ultra, not a Pixel.** The Glance widget and Material You colours work on One UI. The real difference is Samsung's battery management ("Sleeping apps" / "Deep sleeping apps"), which is stricter than a Pixel's and can stop background jobs and foreground services. The Android app will ask to be set to **Unrestricted** battery use, with steps for One UI. Pionex-side resume triggers (§3.1) don't depend on this, which is another reason to prefer them.

## 4. Proposed folder structure (for approval before Phase 1)

```
gridwatch/
├─ package.json · pnpm-workspace.yaml · tsconfig.base.json · .eslintrc · .prettierrc
├─ README.md · PRIVACY.md · SECURITY.md · ROADMAP.md · LICENSE (MIT)
├─ packages/
│  └─ core/                      # platform-neutral TS, no DOM/Node
│     ├─ src/
│     │  ├─ config.ts            # APP_NAME = "GridWatch", hosts, feature flags
│     │  ├─ types/               # bot, market, triggers, stats, events, audit, settings
│     │  ├─ pionex/
│     │  │  ├─ signing.ts        # canonical message + HMAC via injected Crypto
│     │  │  ├─ allowlist.ts      # GETs + 4 POSTs, everything else throws
│     │  │  ├─ client.ts         # typed client over injected Transport
│     │  │  ├─ capabilities.ts   # safe probes
│     │  │  └─ mappers.ts        # raw JSON → domain types
│     │  ├─ grid/                # levels (arith/geo), position, crossing/bounce, gauge model
│     │  ├─ indicators/          # RMA RSI, Stoch RSI, candle builder from trades
│     │  ├─ spike/               # 5m/15m move detector
│     │  ├─ triggers/            # price, timer, Stoch RSI, Quick Pause offsets, scheduler
│     │  ├─ stats/               # APR, daily grids, averages, funding, drawdown
│     │  ├─ events/              # EventSource interface, scheduling, reaction stats
│     │  ├─ alerts/              # dedupe/cooldowns
│     │  ├─ audit/               # audit log entries, CSV
│     │  ├─ storage/             # Storage interface + AES-GCM envelope helpers
│     │  └─ mock/                # fake Pionex: 2 futures + 1 spot, spikes, delays, failures
│     └─ test/                   # Vitest + shared signing vectors (JSON, reused by Swift/Kotlin)
├─ apps/
│  ├─ web/                       # React + Vite + Tailwind v4 PWA (phone-first)
│  ├─ android/                   # Capacitor + Kotlin worker + Glance widget   (Phase 5)
│  ├─ macos/                     # SwiftUI menu-bar agent + WKWebView + WidgetKit (Phase 6)
│  └─ push-service/              # Fastify + web-push + SQLite, public data only (Phase 3)
├─ tools/
│  └─ personal-relay/            # optional localhost-only relay for self-hosters (off by default)
├─ deploy/
│  ├─ local/  · hostinger/  · self-host/
└─ phase0/                       # this report + cors-test.html
```

## 5. Draft `core` types (key ones)

```ts
// ---- transport & crypto are injected so core stays platform-neutral
export interface Transport { request(req: HttpRequest): Promise<HttpResponse>; }
export interface HttpRequest { method: 'GET' | 'POST'; url: string; headers: Record<string, string>; body?: string; }
export interface HttpResponse { status: number; body: string; }
export interface HmacSigner { hmacSha256Hex(secret: string, message: string): Promise<string>; }

// ---- bots
export type BotKind = 'futures_grid' | 'spot_grid' | 'future_hedge_grid' | 'smart_copy';
export type BotStatus =
  | 'running' | 'paused' | 'pausing' | 'resuming'
  | 'starting' | 'adjusting' | 'closing' | 'canceled' | 'unknown';
export type GridMode = 'arithmetic' | 'geometric';
export type Trend = 'long' | 'short' | 'no_trend';

export interface BotSummary {
  id: string;                 // buOrderId
  kind: BotKind;
  symbol: string;             // e.g. XRP_USDT_PERP
  base: string; quote: string;
  status: BotStatus;
  rawStatus: string;          // Pionex status string, for debugging
  createdAt: number;          // ms
}

export interface GridParams { upper: number; lower: number; rows: number; mode: GridMode; }

export interface FuturesGridDetail extends BotSummary {
  kind: 'futures_grid';
  grid: GridParams;
  trend: Trend;
  leverage: number;
  investment: number;         // quoteInvestment
  position: number;
  entryPrice: number | null;
  liquidationPrice: number | null;
  gridProfit: number;
  realizedProfit: number;
  unrealizedPnl: number | null;
  completedGrids: number;     // exchangeOrderPairedCount
  totalFee: number;
  totalFundingFee: number;    // signed, + received / − paid
  pausePrice: number | null;
  resumeTriggers: { up: number | null; down: number | null }; // Pionex-side
  tpSlActiveWhilePaused: { tp: boolean; sl: boolean };
  controllable: boolean;      // isolated futures grid + key has bot trading
}

export interface SpotGridDetail extends BotSummary {
  kind: 'spot_grid';
  grid: GridParams;
  investment: number;
  gridProfit: number;
  completedGrids: number | null;
  baseAmount: number; quoteAmount: number;
  controllable: false;
}

export type BotDetail = FuturesGridDetail | SpotGridDetail | (BotSummary & { kind: 'future_hedge_grid' | 'smart_copy'; controllable: false });

// ---- market
export type Timeframe = '5m' | '15m' | '1h';           // mapped to 5M / 15M / 60M
export interface Candle { openTime: number; open: number; high: number; low: number; close: number; volume: number; closed: boolean; }
export interface PriceTick { symbol: string; price: number; ts: number; source: 'last' | 'mark'; }

// ---- capabilities
export type Tri = 'yes' | 'no' | 'unknown';
export interface Capabilities { read: Tri; botRead: Tri; botControl: Tri; withdraw: 'cannot_detect'; checkedAt: number; }

// ---- triggers
export type QuickPauseOffset = { kind: 'abs'; value: number } | { kind: 'pct'; value: number };
export type Direction = 'up' | 'down' | 'either';

export interface PriceTrigger {
  id: string; botId: string;
  up: number | null; down: number | null;
  executor: 'pionex' | 'device';           // pionex = native conditional resume
  antiWick: { mode: 'none' } | { mode: 'hold'; ms: number } | { mode: 'candle_close_1m' };
}
export type StochCondition =
  | { kind: 'k_cross_up_out_of_os' } | { kind: 'k_cross_down_out_of_ob' }
  | { kind: 'kd_bull_cross_in_os' } | { kind: 'kd_bear_cross_in_ob' }
  | { kind: 'k_level'; op: '>=' | '<='; level: number };
export interface StochTrigger {
  timeframes: Timeframe[]; required: 1 | 2 | 3;
  condition: StochCondition; evaluate: 'candle_close' | 'live';
  armedState: 'waiting_for_setup' | 'armed' | 'fired';
}
export interface ResumePlan {
  botId: string;
  reference: { price: number; confirmedAt: number } | null;
  price?: PriceTrigger;
  stoch?: StochTrigger;
  combine: 'price_only' | 'stoch_only' | 'stoch_or_price' | 'stoch_and_price';
  timer?: { at: number; mode: 'whichever_first' | 'only_after' };
  minPauseMs: number;
  maxWait?: { ms: number; outcome: 'notify' | 'resume' | 'stay_paused' };
  askFirst: boolean;
  source: 'pause' | 'quick_pause' | 'edited';
}

// ---- stats (one row per bot per day)
export interface DailyStatsRow {
  botId: string; day: string;               // YYYY-MM-DD in chosen boundary
  boundary: 'local' | 'utc';
  gridsStart: number; gridsNow: number;     // from exchangeOrderPairedCount snapshots
  gridProfitStart: number; gridProfitNow: number;
  fundingStart: number; fundingNow: number;
  investment: number; pausedMinutes: number;
  avgPrice: number | null; partial: boolean;
}

// ---- audit
export interface AuditEntry {
  id: string; ts: number; botId: string; symbol: string;
  action: 'pause' | 'resume' | 'quick_pause' | 'set_trigger' | 'cancel_trigger' | 'trigger_fired';
  priceAtAction: number | null;
  detail: Record<string, string | number | boolean | null>;
  result: 'ok' | 'error' | 'pending';
  pionexResponse?: string;
}
```

---

## 6. What I need from you

1. Go-ahead for Phase 1 with the folder structure and types above.
2. OK on the spec changes: native Pionex-side price triggers (§3.1), the 4-path allowlist (§3.3), snapshot-based daily stats with no backfill (§3.11), and building the localhost-only personal relay early so you can test your real key on the Mac (§1).
3. Run `phase0/cors-test.html` on your Mac and S23 Ultra and tell me what the WebSocket line says.
