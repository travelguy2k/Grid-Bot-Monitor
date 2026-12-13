import {
  toContractTriggers,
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
import { fmtNum, fmtSigned, fmtUsd } from './format';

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

/** Coin-margined futures grid: amounts are in the coin (XRP); prices are shown in USDT per coin. */
export function isCoinMargined(v: BotView): boolean {
  return v.detail.kind === 'futures_grid' && v.detail.coinMargined;
}

/** A bot amount in USDT (coin-margined amounts are in the coin: times the USDT-per-coin price). */
export function toUsd(v: BotView, amount: number | null): number | null {
  if (amount === null) return null;
  if (!isCoinMargined(v)) return amount;
  const px = v.mark ?? v.price;
  return px ? amount * px : null;
}

/**
 * A bot amount (investment, profit, PnL, funding) in its own currency. Coin-margined bots show
 * "637.95 XRP" or, with Settings → Coin-margined bots → USDT, "$518.52". signed adds +/−.
 */
export function fmtBotAmount(
  v: BotView,
  amount: number | null,
  opts: { digits?: number; signed?: boolean } = {},
): string {
  const digits = opts.digits ?? 2;
  if (amount === null || !Number.isFinite(amount)) return '—';
  const coinM = isCoinMargined(v);
  const inCoin = coinM && engine.store.get().settings.coinMarginUnits === 'coin';
  const n = coinM && !inCoin ? toUsd(v, amount) : amount;
  if (n === null) return '—';
  if (inCoin) {
    const coin = (v.detail as { marginCoin: string }).marginCoin;
    return `${opts.signed ? fmtSigned(n, digits) : fmtNum(n, digits)} ${coin}`;
  }
  return opts.signed ? fmtSigned(n, digits) : fmtUsd(n, digits);
}

export function botToday(v: BotView, settings: Settings, now = Date.now()): BotToday {
  const d = v.detail;
  const investment = toUsd(v, 'investment' in d ? d.investment : 0) ?? 0;
  const row = v.today;
  if (!row)
    return { grids: null, profit: null, funding: null, apr: null, aprEarly: true, investment, tokens: null };
  const coinProfit = profitToday(row);
  const profit = toUsd(v, coinProfit) ?? 0;
  const apr = todayApr(profit, investment, now - startOfDay(now, settings.dayBoundary, TIMEZONE));
  const px = row.avgPrice ?? v.price;
  return {
    // Coin-margined grids earn the coin itself.
    tokens: isCoinMargined(v) ? coinProfit : px ? profit / px : null,
    grids: gridsToday(row),
    profit,
    funding: toUsd(v, fundingToday(row)),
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
    return `${d.coinMargined ? `Coin-margined futures grid (${d.marginCoin}) · ` : 'Futures grid · '}${d.trend === 'long' ? 'Long' : d.trend === 'short' ? 'Short' : 'Neutral'} ${d.leverage}×`;
  if (d.kind === 'spot_grid') return 'Spot grid';
  if (d.kind === 'future_hedge_grid') return 'Cross-margin grid · view only';
  return 'Copy bot · view only';
}

/** Short kind label for the one-line card header, e.g. "Long 5×", "Spot". */
export function kindShort(v: BotView): string {
  const d = v.detail;
  if (d.kind === 'futures_grid')
    return `${d.trend === 'long' ? 'Long' : d.trend === 'short' ? 'Short' : 'Neutral'} ${d.leverage}×${d.coinMargined ? ' · Coin-M' : ''}`;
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

/**
 * Coin-margined bots: Pionex trades the contract the other way up (coin per USDT), so a resume
 * trigger is turned over and its sides swap before it is sent. This spells out exactly what Pionex
 * receives, so it can be checked against the Pionex app. Null for other bots or with no price level.
 */
export function pionexTriggerText(v: BotView, up: number | null, down: number | null): string | null {
  const d = v.detail;
  if (d.kind !== 'futures_grid' || !d.coinMargined) return null;
  const t = toContractTriggers(d, { triggerUp: up, triggerDown: down });
  const f = (x: number) => String(Number(x.toPrecision(6)));
  const parts = [
    t.triggerUp ? `rises to ${f(t.triggerUp)}` : null,
    t.triggerDown ? `falls to ${f(t.triggerDown)}` : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return `Pionex receives this in contract units (${d.marginCoin} per USDT): resume when its price ${parts.join(' or ')}.`;
}
