import type { Candle } from '../types/index.js';

/**
 * Keeps a candle series current from trade ticks. Pionex's public WebSocket has no kline
 * stream, so the forming candle is built from TRADE messages on top of REST klines.
 */
export class CandleBuilder {
  private candles: Candle[];

  constructor(
    seed: Candle[],
    private readonly intervalMs: number,
    private readonly maxLength = 500,
  ) {
    this.candles = [...seed].sort((a, b) => a.openTime - b.openTime);
  }

  get series(): Candle[] {
    return this.candles;
  }

  get forming(): Candle | null {
    const last = this.candles[this.candles.length - 1];
    return last && !last.closed ? last : null;
  }

  /** Returns the candle that just closed, if this tick closed one. */
  pushTrade(price: number, size: number, ts: number): Candle | null {
    const openTime = Math.floor(ts / this.intervalMs) * this.intervalMs;
    const last = this.candles[this.candles.length - 1];
    if (last && openTime < last.openTime) return null; // late tick, ignore
    if (last && openTime === last.openTime) {
      last.high = Math.max(last.high, price);
      last.low = Math.min(last.low, price);
      last.close = price;
      last.volume += size;
      return null;
    }
    let closed: Candle | null = null;
    if (last && !last.closed) {
      last.closed = true;
      closed = last;
    }
    // Fill gaps with flat candles so indicator windows stay aligned.
    if (last) {
      for (let t = last.openTime + this.intervalMs; t < openTime; t += this.intervalMs) {
        this.candles.push({
          openTime: t,
          open: last.close,
          high: last.close,
          low: last.close,
          close: last.close,
          volume: 0,
          closed: true,
        });
      }
    }
    this.candles.push({
      openTime,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: size,
      closed: false,
    });
    if (this.candles.length > this.maxLength) this.candles.splice(0, this.candles.length - this.maxLength);
    return closed;
  }

  /** Mark the forming candle closed when its time is up even without a new trade. */
  tick(now: number): Candle | null {
    const last = this.candles[this.candles.length - 1];
    if (last && !last.closed && now >= last.openTime + this.intervalMs) {
      last.closed = true;
      return last;
    }
    return null;
  }

  msUntilClose(now: number): number {
    const openTime = Math.floor(now / this.intervalMs) * this.intervalMs;
    return openTime + this.intervalMs - now;
  }
}
