import type { Candle } from '../types/index.js';

export interface DayRange {
  low: number;
  high: number;
  /** 0..100 position of current price within [low, high], or 50 when flat. */
  pct: number;
  /** Window start timestamp (ms) used to compute this range. */
  since: number;
}

/**
 * Compute the high/low price range over candles starting at or after `windowStartMs`, merged with
 * the current live price. Returns null when no valid price data exists.
 */
export function computeDayRange(
  candles: readonly Candle[],
  livePrice: number | null,
  windowStartMs: number,
): DayRange | null {
  let low = Infinity;
  let high = -Infinity;
  for (const c of candles) {
    if (c.openTime < windowStartMs) continue;
    if (c.low > 0 && c.low < low) low = c.low;
    if (c.high > 0 && c.high > high) high = c.high;
  }
  if (livePrice !== null && livePrice > 0) {
    if (livePrice < low) low = livePrice;
    if (livePrice > high) high = livePrice;
  }
  if (!Number.isFinite(low) || !Number.isFinite(high)) return null;
  const span = high - low;
  const cur = livePrice !== null && livePrice > 0 ? livePrice : (low + high) / 2;
  const pct = span > 0 ? Math.max(0, Math.min(100, ((cur - low) / span) * 100)) : 50;
  return { low, high, pct, since: windowStartMs };
}
