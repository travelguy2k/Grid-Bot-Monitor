export interface SpikeThresholds {
  /** Percent move within 5 minutes. */
  pct5m: number;
  /** Percent move within 15 minutes. */
  pct15m: number;
}

export interface SpikeEvent {
  symbol: string;
  window: '5m' | '15m';
  pct: number;
  direction: 'up' | 'down';
  price: number;
  ts: number;
}

/**
 * Rolling-window move detector. Feed it prices; it reports moves past the thresholds,
 * measured from the price at the start of each window.
 */
export class SpikeDetector {
  private ticks: { ts: number; price: number }[] = [];

  constructor(
    private readonly symbol: string,
    private readonly thresholds: SpikeThresholds,
  ) {}

  push(price: number, ts: number): SpikeEvent[] {
    this.ticks.push({ ts, price });
    const cutoff = ts - 15 * 60_000 - 60_000;
    while (this.ticks.length > 2 && this.ticks[0]!.ts < cutoff) this.ticks.shift();
    const out: SpikeEvent[] = [];
    const m5 = this.movePct(5 * 60_000, ts);
    if (m5 !== null && Math.abs(m5) >= this.thresholds.pct5m) out.push(this.event('5m', m5, price, ts));
    const m15 = this.movePct(15 * 60_000, ts);
    if (m15 !== null && Math.abs(m15) >= this.thresholds.pct15m) out.push(this.event('15m', m15, price, ts));
    return out;
  }

  /** % change from the price at (now − window) to the latest price; null until the window is covered. */
  movePct(windowMs: number, now: number): number | null {
    if (this.ticks.length < 2) return null;
    const start = now - windowMs;
    if (this.ticks[0]!.ts > start) return null;
    let ref = this.ticks[0]!;
    for (const t of this.ticks) {
      if (t.ts <= start) ref = t;
      else break;
    }
    const last = this.ticks[this.ticks.length - 1]!;
    return ((last.price - ref.price) / ref.price) * 100;
  }

  /** Price at (now − window), for the ghost needle. */
  priceAgo(windowMs: number, now: number): number | null {
    const start = now - windowMs;
    let ref: { ts: number; price: number } | null = null;
    for (const t of this.ticks) {
      if (t.ts <= start) ref = t;
      else break;
    }
    return ref?.price ?? null;
  }

  private event(window: '5m' | '15m', pct: number, price: number, ts: number): SpikeEvent {
    return { symbol: this.symbol, window, pct, direction: pct >= 0 ? 'up' : 'down', price, ts };
  }
}
