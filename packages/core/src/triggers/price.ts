import type { AntiWick, Candle, GridParams } from '../types/index.js';

export class TriggerValidationError extends Error {}

/** Reject levels already on the wrong side of the current price (Pionex refuses them too). */
export function validatePriceTrigger(up: number | null, down: number | null, current: number): void {
  if (up === null && down === null) throw new TriggerValidationError('Set at least one level.');
  if (up !== null && !(up > current)) {
    throw new TriggerValidationError(
      `The "resume at or above" level must be above the current price (${current}).`,
    );
  }
  if (down !== null && !(down > 0 && down < current)) {
    throw new TriggerValidationError(
      `The "resume at or below" level must be below the current price (${current}) and above 0.`,
    );
  }
}

/** One-tap "back inside grid range" preset, valid only while price is outside the range. */
export function backInRangePreset(
  grid: GridParams,
  current: number,
): { up: number | null; down: number | null } {
  if (current < grid.lower) return { up: grid.lower, down: null };
  if (current > grid.upper) return { up: null, down: grid.upper };
  throw new TriggerValidationError('Price is already inside the grid range.');
}

export function levelFromPct(current: number, pct: number, precision: number): number {
  const f = Math.pow(10, precision);
  return Math.round(current * (1 + pct / 100) * f) / f;
}

/** "+1.8% away" */
export function distancePct(level: number, current: number): number {
  return ((level - current) / current) * 100;
}

type Side = 'up' | 'down';

/**
 * Device-side price trigger with anti-wick confirmation.
 * - hold: price must stay past the level for `ms`.
 * - candle_close_1m: a closed 1-minute candle must close past the level.
 * `satisfied` latches once confirmed and clears when price goes back past the level, which is what
 * an AND-combination with Stoch RSI needs.
 */
export class PriceTriggerWatcher {
  private pastSince: Record<Side, number | null> = { up: null, down: null };
  private confirmed: Record<Side, boolean> = { up: false, down: false };

  constructor(
    private readonly up: number | null,
    private readonly down: number | null,
    private readonly antiWick: AntiWick,
  ) {}

  /** Live price tick. Returns which side is confirmed after this tick, if any. */
  onPrice(price: number, ts: number): Side | null {
    for (const side of ['up', 'down'] as const) {
      const level = side === 'up' ? this.up : this.down;
      if (level === null) continue;
      const past = side === 'up' ? price >= level : price <= level;
      if (!past) {
        this.pastSince[side] = null;
        this.confirmed[side] = false;
        continue;
      }
      if (this.pastSince[side] === null) this.pastSince[side] = ts;
      if (this.antiWick.mode === 'none') this.confirmed[side] = true;
      else if (this.antiWick.mode === 'hold' && ts - this.pastSince[side]! >= this.antiWick.ms)
        this.confirmed[side] = true;
    }
    return this.satisfiedSide();
  }

  /** Closed 1-minute candle, used by candle_close_1m mode. */
  onCandleClose(c: Candle): Side | null {
    if (this.antiWick.mode !== 'candle_close_1m' || !c.closed) return this.satisfiedSide();
    if (this.up !== null) this.confirmed.up = c.close >= this.up;
    if (this.down !== null) this.confirmed.down = c.close <= this.down;
    return this.satisfiedSide();
  }

  /** Seconds left in the hold window for the countdown ring; null when not pending. */
  holdRemainingMs(now: number): number | null {
    if (this.antiWick.mode !== 'hold') return null;
    for (const side of ['up', 'down'] as const) {
      const since = this.pastSince[side];
      if (since !== null && !this.confirmed[side]) return Math.max(0, this.antiWick.ms - (now - since));
    }
    return null;
  }

  satisfiedSide(): Side | null {
    if (this.confirmed.up) return 'up';
    if (this.confirmed.down) return 'down';
    return null;
  }

  get satisfied(): boolean {
    return this.satisfiedSide() !== null;
  }
}

/**
 * Was a level crossed while nobody was watching? Uses the high/low of candles covering the gap.
 * The app must then ask instead of resuming late.
 */
export function crossedDuringGap(
  up: number | null,
  down: number | null,
  gapCandles: Candle[],
): 'up' | 'down' | null {
  for (const c of gapCandles) {
    if (up !== null && c.high >= up) return 'up';
    if (down !== null && c.low <= down) return 'down';
  }
  return null;
}
