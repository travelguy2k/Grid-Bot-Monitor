import { DEFAULTS } from '../config.js';
import type { Candle } from '../types/index.js';
import { rsi, sma, stoch } from './rsi.js';

export interface StochRsiSettings {
  rsiLength: number;
  stochLength: number;
  kSmoothing: number;
  dSmoothing: number;
  overbought: number;
  oversold: number;
}

export const DEFAULT_STOCH_RSI: StochRsiSettings = { ...DEFAULTS.stochRsi };

export interface StochRsiPoint {
  openTime: number;
  k: number | null;
  d: number | null;
}

/** Candles needed before the first valid %D (warm-up). Fetch at least 200 for stable RMA values. */
export function warmupCandles(s: StochRsiSettings): number {
  // RSI needs rsiLength+1 closes, then each later window adds (length − 1).
  return s.rsiLength + s.stochLength + s.kSmoothing + s.dSmoothing - 2;
}

export function stochRsiSeries(candles: Candle[], s: StochRsiSettings = DEFAULT_STOCH_RSI): StochRsiPoint[] {
  const closes = candles.map((c) => c.close);
  const r = rsi(closes, s.rsiLength);
  const st = stoch(r, s.stochLength);
  const k = sma(st, s.kSmoothing);
  const d = sma(k, s.dSmoothing);
  return candles.map((c, i) => ({ openTime: c.openTime, k: k[i] ?? null, d: d[i] ?? null }));
}

export type Zone = 'overbought' | 'oversold' | 'neutral';

export interface StochRsiReading {
  k: number;
  d: number;
  zone: Zone;
  kDirection: 'up' | 'down' | 'flat';
  /** A %K/%D cross within the last 3 candles. */
  freshCross: 'bullish' | 'bearish' | null;
  /** True when the reading includes the forming candle (can repaint). */
  live: boolean;
  openTime: number;
}

/**
 * Latest reading. mode `closed` ignores the forming candle; `live` includes it.
 * Returns null during warm-up.
 */
export function readStochRsi(
  candles: Candle[],
  mode: 'live' | 'closed',
  s: StochRsiSettings = DEFAULT_STOCH_RSI,
): StochRsiReading | null {
  const use = mode === 'closed' ? candles.filter((c) => c.closed) : candles;
  const series = stochRsiSeries(use, s);
  const last = series[series.length - 1];
  const prev = series[series.length - 2];
  if (!last || last.k === null || last.d === null) return null;
  return {
    k: last.k,
    d: last.d,
    zone: zoneOf(last.k, s),
    kDirection: !prev || prev.k === null || prev.k === last.k ? 'flat' : last.k > prev.k ? 'up' : 'down',
    freshCross: recentCross(series, 3),
    live: mode === 'live' && !(use[use.length - 1]?.closed ?? true),
    openTime: last.openTime,
  };
}

export function zoneOf(k: number, s: Pick<StochRsiSettings, 'overbought' | 'oversold'>): Zone {
  return k >= s.overbought ? 'overbought' : k <= s.oversold ? 'oversold' : 'neutral';
}

/** Most recent %K/%D cross within the last `lookback` candles. */
export function recentCross(series: StochRsiPoint[], lookback: number): 'bullish' | 'bearish' | null {
  for (let i = series.length - 1; i >= Math.max(1, series.length - lookback); i--) {
    const a = series[i - 1]!;
    const b = series[i]!;
    if (a.k === null || a.d === null || b.k === null || b.d === null) continue;
    if (a.k <= a.d && b.k > b.d) return 'bullish';
    if (a.k >= a.d && b.k < b.d) return 'bearish';
  }
  return null;
}

/** "All OB" / "All OS" badge when every timeframe agrees. */
export function alignment(readings: (StochRsiReading | null)[]): 'all_ob' | 'all_os' | null {
  if (readings.length === 0 || readings.some((r) => r === null)) return null;
  if (readings.every((r) => r!.zone === 'overbought')) return 'all_ob';
  if (readings.every((r) => r!.zone === 'oversold')) return 'all_os';
  return null;
}
