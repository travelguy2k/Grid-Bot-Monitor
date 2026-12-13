import type {
  BotDetail,
  BotKind,
  BotStatus,
  BotSummary,
  Candle,
  FuturesGridDetail,
  GridMode,
  SpotGridDetail,
  SymbolInfo,
  Trend,
} from '../types/index.js';

type Raw = Record<string, unknown>;

export function num(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function num0(v: unknown): number {
  return num(v) ?? 0;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v);
}

function obj(v: unknown): Raw {
  return v && typeof v === 'object' ? (v as Raw) : {};
}

const STATUS: Record<string, BotStatus> = {
  running: 'running',
  paused: 'paused',
  pre_pause: 'pausing',
  pausing: 'pausing',
  pre_resume: 'resuming',
  resuming: 'resuming',
  prepare: 'starting',
  lock_currency: 'starting',
  condition_lock: 'starting',
  open_position: 'starting',
  init_grid: 'starting',
  adjust_params: 'adjusting',
  adjust_params_open_position: 'adjusting',
  adjust_params_init_grid: 'adjusting',
  destroy_grid: 'closing',
  close_position: 'closing',
  unlock_currency: 'closing',
  canceled: 'canceled',
  cancelled: 'canceled',
};

export function mapStatus(raw: string): BotStatus {
  return STATUS[raw.toLowerCase()] ?? 'unknown';
}

const KINDS: readonly BotKind[] = ['futures_grid', 'spot_grid', 'future_hedge_grid', 'smart_copy'];

export function mapKind(raw: string): BotKind | null {
  return (KINDS as readonly string[]).includes(raw) ? (raw as BotKind) : null;
}

/** Coin-margined futures grids come as base `USDT.PERP`, quote `XRP`. */
export function isCoinMarginedPair(base: string): boolean {
  return /^USDT?(\.PERP)?$/i.test(base);
}

/**
 * Pionex writes futures bases as `XRP.PERP`; market data uses `XRP_USDT_PERP`. Coin-margined grids
 * (base `USDT.PERP`, quote `XRP`) use the same XRP_USDT_PERP market, the way Pionex's app shows them.
 */
export function marketSymbol(kind: BotKind, base: string, quote: string): string {
  if (kind !== 'spot_grid' && isCoinMarginedPair(base)) return `${quote}_USDT_PERP`;
  const coin = base.replace(/\.PERP$/i, '');
  const futures = kind !== 'spot_grid' || /\.PERP$/i.test(base);
  return futures ? `${coin}_${quote}_PERP` : `${coin}_${quote}`;
}

export function mapBotSummary(r: Raw): BotSummary | null {
  const kind = mapKind(str(r.buOrderType));
  if (!kind) return null;
  const base = str(r.base);
  const quote = str(r.quote);
  const data = obj(r.buOrderData);
  const rawStatus = str(data.status) || str(r.status);
  return {
    id: str(r.buOrderId),
    kind,
    symbol: marketSymbol(kind, base, quote),
    base: base.replace(/\.PERP$/i, ''),
    quote,
    status: mapStatus(rawStatus),
    rawStatus,
    createdAt: num0(r.createTime),
  };
}

function gridMode(v: unknown): GridMode {
  return str(v) === 'geometric' ? 'geometric' : 'arithmetic';
}

function trend(v: unknown): Trend {
  const t = str(v);
  return t === 'short' || t === 'no_trend' ? t : 'long';
}

/**
 * `futuresGrid/order` → domain detail. Fields outside the published schema (gridProfit,
 * exchangeOrderPairedCount, totalFee, totalFundingFee) are read when present.
 */
export function mapFuturesGrid(
  r: Raw,
  botId: string,
  markPrice: number | null,
  canControl: boolean,
): FuturesGridDetail {
  const d = obj(r.buOrderData);
  const base = str(r.base);
  const quote = str(r.quote);
  const rawStatus = str(d.status) || str(r.status);
  const funding = num(d.totalFundingFee) ?? num(d.fundingFeePayment);
  const status = mapStatus(rawStatus);
  const rawTrend = trend(d.trend);
  // Coin-margined: base "USDT.PERP", quote "XRP", cateType FUTURE_GRID_COIN_MARGINED, investCoin XRP.
  const coinMargined =
    str(d.cateType) === 'FUTURE_GRID_COIN_MARGINED' ||
    /coin_margin/.test(str(d.uiExtraData)) ||
    isCoinMarginedPair(base);
  const marginCoin = coinMargined ? str(d.investCoin) || quote : quote;
  // Pionex sends liquidationPrice "0" when it has none: use its estimate on the losing side.
  const liqEst =
    rawTrend === 'short' ? num(d.estimateLiquidationPriceUp) : num(d.estimateLiquidationPriceDown);
  const liqC = num(d.liquidationPrice) || (liqEst && liqEst > 0 ? liqEst : null);

  // The contract's own numbers (coin per USDT for coin-margined grids).
  const position = num0(d.position);
  const entryC = num(d.positionOpenPrice);
  const signedPos = rawTrend === 'short' && position > 0 ? -position : position;
  // markPrice is always USDT per coin (from the XRP_USDT_PERP market); the contract price is its inverse.
  const markC = markPrice === null ? null : coinMargined ? (markPrice > 0 ? 1 / markPrice : null) : markPrice;
  const unrealized = markC !== null && entryC !== null ? signedPos * (markC - entryC) : null;

  // Shown the way Pionex's app shows it: USDT per coin, and a short on USDT/XRP is a long on XRP.
  const inv = (x: number | null): number | null => (x === null || x === 0 ? null : coinMargined ? 1 / x : x);
  const top = num0(d.top);
  const bottom = num0(d.bottom);
  const mode = gridMode(d.gridType);
  const grid = coinMargined
    ? {
        upper: bottom > 0 ? 1 / bottom : 0,
        lower: top > 0 ? 1 / top : 0,
        // Pionex's "row" counts grid lines here, so there is one fewer gap between them. Checked against a
        // real coin-margined bot's order prices (top 1.7147, bottom 0.5481, row 300: step = range / 299).
        rows: Math.max(1, num0(d.row) - 1),
        mode: mode === 'geometric' ? mode : ('inverse' as const),
      }
    : { upper: top, lower: bottom, rows: num0(d.row), mode };
  const shownTrend: Trend = coinMargined
    ? rawTrend === 'short'
      ? 'long'
      : rawTrend === 'long'
        ? 'short'
        : rawTrend
    : rawTrend;
  const up = inv(num(d.triggerResumePriceUp) || null);
  const down = inv(num(d.triggerResumePriceDown) || null);
  const pUp = inv(num(d.triggerPausePriceUp) || null);
  const pDown = inv(num(d.triggerPausePriceDown) || null);
  return {
    id: botId,
    kind: 'futures_grid',
    symbol: marketSymbol('futures_grid', base, quote),
    base: coinMargined ? quote : base.replace(/\.PERP$/i, ''),
    quote: coinMargined ? 'USDT' : quote,
    status,
    rawStatus,
    createdAt: num0(r.createTime),
    grid,
    trend: shownTrend,
    leverage: num0(d.leverage),
    coinMargined,
    marginCoin,
    investment: num0(d.quoteInvestment),
    // Contract size (USDT for coin-margined), signed so that + is long in the shown direction.
    position: coinMargined ? -signedPos : signedPos,
    entryPrice: inv(entryC),
    liquidationPrice: inv(liqC),
    gridProfit: num(d.gridProfit),
    completedGrids: num(d.exchangeOrderPairedCount),
    totalFee: num(d.totalFee),
    totalFundingFee: funding,
    unrealizedPnl: unrealized,
    marginBalance: num(d.marginBalance),
    pausePrice: inv(num(d.pausePrice) || null),
    // Coin-margined up/down swap when turned the right way up.
    resumeTriggers: coinMargined ? { up: down, down: up } : { up, down },
    pauseTriggers: coinMargined ? { up: pDown, down: pUp } : { up: pUp, down: pDown },
    tpSlActiveWhilePaused: { tp: d.stopProfitEnabled !== false, sl: d.stopLossEnabled !== false },
    // Cross-margin variants (cateType FULLY_HEDGING) and copy sub-bots are refused by pauseCheck; the UI shows its reason.
    // Coin-margined trigger prices are turned back into contract prices by the controller.
    controllable: canControl,
  };
}

export function mapSpotGrid(r: Raw, botId: string): SpotGridDetail {
  const d = obj(r.buOrderData);
  const rawStatus = str(d.status) || str(r.status);
  return {
    id: botId,
    kind: 'spot_grid',
    symbol: marketSymbol('spot_grid', str(r.base), str(r.quote)),
    base: str(r.base),
    quote: str(r.quote),
    status: mapStatus(rawStatus),
    rawStatus,
    createdAt: num0(r.createTime),
    grid: { upper: num0(d.top), lower: num0(d.bottom), rows: num0(d.row), mode: gridMode(d.gridType) },
    investment: num0(d.quoteInvestment) || num0(d.quoteTotalInvestment),
    gridProfit: num0(d.gridProfit),
    completedGrids: num(d.exchangeOrderPairedCount),
    baseAmount: num0(d.baseAmount),
    quoteAmount: num0(d.quoteAmount),
    controllable: false,
  };
}

export function viewOnly(summary: BotSummary): BotDetail {
  return { ...summary, kind: summary.kind as 'future_hedge_grid' | 'smart_copy', controllable: false };
}

/** Pionex klines come newest first; we return oldest first. The newest candle is still forming. */
export function mapKlines(raw: unknown[], now: number, intervalMs: number): Candle[] {
  return raw
    .map((k) => {
      const o = obj(k);
      const openTime = num0(o.time);
      return {
        openTime,
        open: num0(o.open),
        high: num0(o.high),
        low: num0(o.low),
        close: num0(o.close),
        volume: num0(o.volume),
        closed: openTime + intervalMs <= now,
      };
    })
    .sort((a, b) => a.openTime - b.openTime);
}

export function mapSymbol(r: Raw): SymbolInfo {
  return {
    symbol: str(r.symbol),
    pricePrecision: num0(r.quotePrecision),
    basePrecision: num0(r.basePrecision),
  };
}
