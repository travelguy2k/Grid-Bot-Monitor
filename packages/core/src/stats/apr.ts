import { DEFAULTS } from '../config.js';

export interface AprResult {
  /** Annualised %, or null when there's nothing to project from. */
  value: number | null;
  /** First 60 minutes of the day: projection swings wildly, show dimmed. */
  earlyEstimate: boolean;
}

/**
 * Today's APR % = todayGridProfit / investment × (86,400 / secondsElapsedToday) × 365 × 100.
 */
export function todayApr(todayProfit: number, investment: number, msElapsedToday: number): AprResult {
  const earlyEstimate = msElapsedToday < DEFAULTS.aprEarlyEstimateMinutes * 60_000;
  if (!(investment > 0) || !(msElapsedToday > 0)) return { value: null, earlyEstimate };
  const seconds = msElapsedToday / 1000;
  return { value: (todayProfit / investment) * (86_400 / seconds) * 365 * 100, earlyEstimate };
}

/** Yesterday's final APR uses the full day length (handles 23/25h DST days). */
export function finalDayApr(dayProfit: number, investment: number, dayLengthMs: number): number | null {
  if (!(investment > 0) || !(dayLengthMs > 0)) return null;
  return (dayProfit / investment) * (86_400_000 / dayLengthMs) * 365 * 100;
}

/** "incl. unrealized": today's grid profit plus the change in unrealized PnL since day start. */
export function todayProfitInclUnrealized(
  todayGridProfit: number,
  unrealizedStart: number | null,
  unrealizedNow: number | null,
): number | null {
  if (unrealizedStart === null || unrealizedNow === null) return null;
  return todayGridProfit + (unrealizedNow - unrealizedStart);
}

/** Combined APR across bots, weighted by investment. */
export function combinedApr(items: { apr: number | null; investment: number }[]): number | null {
  let w = 0;
  let sum = 0;
  for (const i of items) {
    if (i.apr === null || !(i.investment > 0)) continue;
    w += i.investment;
    sum += i.apr * i.investment;
  }
  return w > 0 ? sum / w : null;
}
