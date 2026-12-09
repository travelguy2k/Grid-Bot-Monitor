import { DEFAULTS } from '../config.js';
import type { AlertType } from '../types/index.js';

/** Cooldowns per alert type + symbol (default 15 min sudden-move, 30 min others). */
export class AlertDeduper {
  private last = new Map<string, number>();

  constructor(private readonly cooldownMs: (t: AlertType) => number = defaultCooldown) {}

  /** True if the alert should be delivered now; records it when so. */
  shouldSend(type: AlertType, symbol: string | null, now: number, extraKey = ''): boolean {
    const key = `${type}|${symbol ?? '*'}|${extraKey}`;
    const prev = this.last.get(key);
    if (prev !== undefined && now - prev < this.cooldownMs(type)) return false;
    this.last.set(key, now);
    return true;
  }

  /** Stoch RSI alerts: at most once per candle. */
  shouldSendPerCandle(type: AlertType, symbol: string, candleOpenTime: number, rule: string): boolean {
    const key = `${type}|${symbol}|${rule}|candle`;
    if (this.last.get(key) === candleOpenTime) return false;
    this.last.set(key, candleOpenTime);
    return true;
  }

  export(): Record<string, number> {
    return Object.fromEntries(this.last);
  }

  import(state: Record<string, number>): void {
    this.last = new Map(Object.entries(state));
  }
}

export function defaultCooldown(t: AlertType): number {
  return (
    (t === 'sudden_move' ? DEFAULTS.cooldownMinutes.suddenMove : DEFAULTS.cooldownMinutes.other) * 60_000
  );
}
