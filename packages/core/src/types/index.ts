/**
 * Domain types shared by every platform. Everything here is plain, serialisable data
 * (no class instances, no functions) so it can go to IndexedDB, SQLite, widgets and,
 * later, AI summaries without conversion.
 */

// ---------------------------------------------------------------- platform injection

export interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  body: string;
}

/** `fetch` in the browser, CapacitorHttp on Android, a Swift bridge on macOS, the mock in tests. */
export interface Transport {
  request(req: HttpRequest): Promise<HttpResponse>;
}

export interface HmacSigner {
  hmacSha256Hex(secret: string, message: string): Promise<string>;
}

export interface Clock {
  now(): number;
}

// ---------------------------------------------------------------- bots

export type BotKind = 'futures_grid' | 'spot_grid' | 'future_hedge_grid' | 'smart_copy';

export type BotStatus =
  | 'running'
  | 'paused'
  | 'pausing'
  | 'resuming'
  | 'starting'
  | 'adjusting'
  | 'closing'
  | 'canceled'
  | 'unknown';

/**
 * 'inverse': a coin-margined grid shown in USDT per coin. Pionex spaces its lines evenly in
 * coin-per-USDT (the contract's own price), so in USDT they are evenly spaced in 1/price.
 */
export type GridMode = 'arithmetic' | 'geometric' | 'inverse';
export type Trend = 'long' | 'short' | 'no_trend';

export interface GridParams {
  upper: number;
  lower: number;
  /** Number of grid intervals as Pionex reports it (`row`). Levels = rows + 1. */
  rows: number;
  mode: GridMode;
}

export interface BotSummary {
  id: string;
  kind: BotKind;
  /** Market symbol used for prices, e.g. XRP_USDT_PERP or XRP_USDT. */
  symbol: string;
  base: string;
  quote: string;
  status: BotStatus;
  rawStatus: string;
  createdAt: number;
}

export interface FuturesGridDetail extends BotSummary {
  kind: 'futures_grid';
  grid: GridParams;
  trend: Trend;
  leverage: number;
  /**
   * Coin-margined grids (Pionex's USDT_XRP_PERP contract, margin in XRP). The mapper turns them the
   * right way up so they read like Pionex's app: symbol XRP_USDT_PERP, prices in USDT per XRP, a long
   * shown as long. Investment, profit, funding, margin and uPnL stay in marginCoin (XRP).
   */
  coinMargined: boolean;
  /** Currency of investment / profit / PnL amounts: USDT, or the coin for coin-margined grids. */
  marginCoin: string;
  investment: number;
  position: number;
  entryPrice: number | null;
  liquidationPrice: number | null;
  /**
   * The next four fields are not in Pionex's published schema for isolated futures grids
   * (they are documented for cross-margin grids, and Pionex's guide refers to gridProfit on
   * isolated grids). They are read defensively and are null when Pionex does not send them.
   */
  gridProfit: number | null;
  completedGrids: number | null;
  totalFee: number | null;
  /** Signed: positive = received, negative = paid. */
  totalFundingFee: number | null;
  /** Estimated locally from position, entry price and mark price. */
  unrealizedPnl: number | null;
  marginBalance: number | null;
  pausePrice: number | null;
  resumeTriggers: { up: number | null; down: number | null };
  /** Pionex-side conditional pause levels (shown the right way up); null when none is set. */
  pauseTriggers?: { up: number | null; down: number | null };
  tpSlActiveWhilePaused: { tp: boolean; sl: boolean };
  controllable: boolean;
}

export interface SpotGridDetail extends BotSummary {
  kind: 'spot_grid';
  grid: GridParams;
  investment: number;
  gridProfit: number;
  completedGrids: number | null;
  baseAmount: number;
  quoteAmount: number;
  controllable: false;
}

export interface ViewOnlyBot extends BotSummary {
  kind: 'future_hedge_grid' | 'smart_copy';
  controllable: false;
}

export type BotDetail = FuturesGridDetail | SpotGridDetail | ViewOnlyBot;

// ---------------------------------------------------------------- market

export type Timeframe = '1m' | '5m' | '15m' | '1h';

export interface Candle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closed: boolean;
}

export interface PriceTick {
  symbol: string;
  price: number;
  ts: number;
  source: 'last' | 'mark';
}

export interface SymbolInfo {
  symbol: string;
  pricePrecision: number;
  basePrecision: number;
}

// ---------------------------------------------------------------- capabilities

export type Tri = 'yes' | 'no' | 'unknown';

export interface Capabilities {
  read: Tri;
  botRead: Tri;
  botControl: Tri;
  /** The API cannot report it; the user is asked to confirm. */
  withdraw: 'cannot_detect';
  checkedAt: number;
  notes: string[];
}

// ---------------------------------------------------------------- triggers

/** `grids`: resume once price has passed this many grid lines (1 = the next line), just past the line. */
export type QuickPauseOffset =
  { kind: 'abs'; value: number } | { kind: 'pct'; value: number } | { kind: 'grids'; value: number };
export type Direction = 'up' | 'down' | 'either';

export type AntiWick = { mode: 'none' } | { mode: 'hold'; ms: number } | { mode: 'candle_close_1m' };

export interface PriceTrigger {
  up: number | null;
  down: number | null;
  /** `pionex` = sent to Pionex as a native conditional resume; `device` = watched on this device. */
  executor: 'pionex' | 'device';
  antiWick: AntiWick;
}

/** `level` (or `low`/`high`) on OB/OS kinds overrides the default overbought (80) / oversold (20) line. */
export type StochCondition =
  | { kind: 'k_cross_up_out_of_os'; level?: number }
  | { kind: 'k_cross_down_out_of_ob'; level?: number }
  | { kind: 'k_cross_out_of_extreme'; low?: number; high?: number }
  | { kind: 'kd_bull_cross_in_os'; level?: number }
  | { kind: 'kd_bear_cross_in_ob'; level?: number }
  | { kind: 'kd_cross_in_extreme'; low?: number; high?: number }
  | { kind: 'k_level'; op: '>=' | '<='; level: number }
  | { kind: 'k_extreme'; low: number | null; high: number | null };

export interface StochTriggerConfig {
  timeframes: Exclude<Timeframe, '1m'>[];
  required: 1 | 2 | 3;
  condition: StochCondition;
  evaluate: 'candle_close' | 'live';
}

export type CombineMode = 'price_only' | 'stoch_only' | 'stoch_or_price' | 'stoch_and_price';

export interface ResumePlan {
  id: string;
  botId: string;
  symbol: string;
  createdAt: number;
  reference: { price: number; confirmedAt: number } | null;
  price?: PriceTrigger;
  stoch?: StochTriggerConfig;
  combine: CombineMode;
  timer?: { at: number; mode: 'whichever_first' | 'only_after' };
  minPauseMs: number;
  maxWait?: { ms: number; outcome: 'notify' | 'resume' | 'stay_paused' };
  askFirst: boolean;
  source: 'pause' | 'quick_pause' | 'edited';
}

// ---------------------------------------------------------------- stats

export type DayBoundary = 'local' | 'utc';
export type DayRangeMode = 'midnight' | '24h';

export interface BotSnapshot {
  botId: string;
  ts: number;
  completedGrids: number | null;
  gridProfit: number | null;
  totalFundingFee: number | null;
  investment: number;
  unrealizedPnl: number | null;
  price: number | null;
  status: BotStatus;
}

export interface DailyStatsRow {
  botId: string;
  /** YYYY-MM-DD in the chosen boundary. */
  day: string;
  boundary: DayBoundary;
  gridsStart: number;
  gridsNow: number;
  gridProfitStart: number;
  gridProfitNow: number;
  fundingStart: number;
  fundingNow: number;
  investment: number;
  pausedMinutes: number;
  avgPrice: number | null;
  /** True when the app did not see the whole day. */
  partial: boolean;
}

// ---------------------------------------------------------------- audit & alerts

export type AuditAction =
  | 'pause'
  | 'resume'
  | 'quick_pause'
  | 'set_trigger'
  | 'cancel_trigger'
  | 'trigger_fired'
  | 'pause_all'
  | 'set_pause_trigger';

export interface AuditEntry {
  id: string;
  ts: number;
  botId: string;
  symbol: string;
  action: AuditAction;
  priceAtAction: number | null;
  detail: Record<string, string | number | boolean | null>;
  result: 'ok' | 'error' | 'pending';
  pionexResponse?: string;
}

export type AlertType =
  | 'sudden_move'
  | 'fill'
  | 'daily_pnl'
  | 'drawdown'
  | 'liquidation_distance'
  | 'out_of_range'
  | 'state_changed'
  | 'auto_resume_reminder'
  | 'control_failed'
  | 'connection_lost'
  | 'stoch_rsi'
  | 'day_range'
  | 'funding'
  | 'event';

export interface AlertRecord {
  id: string;
  ts: number;
  type: AlertType;
  symbol: string | null;
  title: string;
  body: string;
}
