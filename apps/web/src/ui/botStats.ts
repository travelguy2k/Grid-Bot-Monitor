import {
  macd,
  fundingToday,
  gridsToday,
  profitToday,
  startOfDay,
  todayApr,
  combinedApr,
} from '@gridwatch/core';
import type { BotView } from '../engine/engine';
import { engine, TIMEZONE } from '../engine/engine';
import type { Settings } from '../engine/settings';

export interface BotToday {
  grids: number | null;
  profit: number | null;
  funding: number | null;
  apr: number | null;
  aprEarly: boolean;
  investment: number;
  /** Today's grid profit expressed in the base token (XRP, BTC…), at today's average price. */
  tokens: number | null;
}

export function botToday(v: BotView, settings: Settings, now = Date.now()): BotToday {
  const d = v.detail;
  const investment = 'investment' in d ? d.investment : 0;
  const row = v.today;
  if (!row)
    return { grids: null, profit: null, funding: null, apr: null, aprEarly: true, investment, tokens: null };
  const profit = profitToday(row);
  const apr = todayApr(profit, investment, now - startOfDay(now, settings.dayBoundary, TIMEZONE));
  const px = row.avgPrice ?? v.price;
  return {
    tokens: px ? profit / px : null,
    grids: gridsToday(row),
    profit,
    funding: fundingToday(row),
    apr: apr.value,
    aprEarly: apr.earlyEstimate,
    investment,
  };
}

export function portfolioToday(views: BotView[], settings: Settings) {
  const items = views.map((v) => botToday(v, settings));
  const sum = (f: (b: BotToday) => number | null) => {
    const vals = items.map(f).filter((x): x is number => x !== null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };
  return {
    grids: sum((b) => b.grids),
    profit: sum((b) => b.profit),
    funding: sum((b) => b.funding),
    apr: combinedApr(items.map((b) => ({ apr: b.apr, investment: b.investment }))),
    aprEarly: items.some((b) => b.aprEarly),
  };
}

export function liqDistancePct(v: BotView): number | null {
  const d = v.detail;
  if (d.kind !== 'futures_grid' || !d.liquidationPrice) return null;
  const p = v.mark ?? v.price;
  if (!p) return null;
  return (Math.abs(p - d.liquidationPrice) / p) * 100;
}

export function kindLabel(v: BotView): string {
  const d = v.detail;
  if (d.kind === 'futures_grid')
    return `Futures grid · ${d.trend === 'long' ? 'Long' : d.trend === 'short' ? 'Short' : 'Neutral'} ${d.leverage}×`;
  if (d.kind === 'spot_grid') return 'Spot grid';
  if (d.kind === 'future_hedge_grid') return 'Cross-margin grid · view only';
  return 'Copy bot · view only';
}

/** Short kind label for the one-line card header, e.g. "Long 5×", "Spot". */
export function kindShort(v: BotView): string {
  const d = v.detail;
  if (d.kind === 'futures_grid')
    return `${d.trend === 'long' ? 'Long' : d.trend === 'short' ? 'Short' : 'Neutral'} ${d.leverage}×`;
  if (d.kind === 'spot_grid') return 'Spot';
  return 'View only';
}

export function statusTone(v: BotView): {
  tone: 'up' | 'warn' | 'down' | 'muted' | 'accent';
  text: string;
  pulse: boolean;
} {
  if (v.pending === 'pausing') return { tone: 'warn', text: 'Pausing…', pulse: true };
  if (v.pending === 'resuming') return { tone: 'accent', text: 'Resuming…', pulse: true };
  const s = v.detail.status;
  if (s === 'running') return { tone: 'up', text: 'Running', pulse: true };
  if (s === 'paused') return { tone: 'warn', text: 'Paused', pulse: false };
  if (s === 'canceled') return { tone: 'muted', text: 'Closed', pulse: false };
  if (s === 'unknown') return { tone: 'muted', text: v.detail.rawStatus || 'Unknown', pulse: false };
  return { tone: 'accent', text: s[0]!.toUpperCase() + s.slice(1) + '…', pulse: true };
}

/**
 * MACD histogram (MACD minus signal) for the gauge's inner arc, scaled to −1…1 by the largest
 * histogram bar of the last 100 candles. Null until there is enough history.
 */
export function macdGaugeValue(symbol: string, tf: '5m' | '15m' | '1h'): number | null {
  const candles = engine.candleSeries(symbol, tf);
  if (candles.length < 40) return null;
  const hist = macd(candles.map((c) => c.close)).histogram.slice(-100);
  const last = hist[hist.length - 1];
  if (last == null || !Number.isFinite(last)) return null;
  const ext = Math.max(...hist.map((h) => (h == null || !Number.isFinite(h) ? 0 : Math.abs(h))));
  return ext > 0 ? Math.max(-1, Math.min(1, last / ext)) : 0;
}
