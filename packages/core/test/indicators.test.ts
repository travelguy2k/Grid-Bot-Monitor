import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CandleBuilder,
  alignment,
  readStochRsi,
  recentCross,
  rma,
  rsi,
  sma,
  stoch,
  stochRsiSeries,
  warmupCandles,
  type Candle,
} from '../src/index.js';

function candles(closes: number[], interval = 300_000): Candle[] {
  return closes.map((c, i) => ({
    openTime: i * interval,
    open: c,
    high: c,
    low: c,
    close: c,
    volume: 1,
    closed: true,
  }));
}

describe('moving averages', () => {
  it('sma', () => {
    expect(sma([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5]);
  });
  it('rma seeds with sma then applies 1/n smoothing (TradingView ta.rma)', () => {
    const r = rma([1, 2, 3, 4, 5], 3);
    expect(r[2]).toBeCloseTo(2);
    expect(r[3]).toBeCloseTo((1 / 3) * 4 + (2 / 3) * 2);
    expect(r[4]).toBeCloseTo((1 / 3) * 5 + (2 / 3) * r[3]!);
  });
});

describe('rsi (Wilder)', () => {
  it('only gains → 100, only losses → 0', () => {
    expect(rsi([1, 2, 3, 4, 5, 6], 3).at(-1)).toBe(100);
    expect(rsi([6, 5, 4, 3, 2, 1], 3).at(-1)).toBe(0);
  });
  it('first value = simple averages of the first 14 gains/losses (Wilder seed)', () => {
    const closes = [
      44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28,
    ];
    let g = 0;
    let l = 0;
    for (let i = 1; i < closes.length; i++) {
      const ch = closes[i]! - closes[i - 1]!;
      if (ch > 0) g += ch;
      else l -= ch;
    }
    const expected = 100 - 100 / (1 + g / 14 / (l / 14));
    const r = rsi(closes, 14);
    expect(r[13]).toBeNull();
    expect(r[14]).toBeCloseTo(expected, 10);
  });

  it('then applies Wilder smoothing', () => {
    const closes = [1, 2, 1.5, 2.5, 2, 3];
    const r = rsi(closes, 3);
    // seed: gains 1,0,1 → 2/3 ; losses 0,0.5,0 → 1/6
    let up = 2 / 3;
    let dn = 1 / 6;
    expect(r[3]).toBeCloseTo(100 - 100 / (1 + up / dn), 10);
    up = (up * 2 + 0) / 3;
    dn = (dn * 2 + 0.5) / 3;
    expect(r[4]).toBeCloseTo(100 - 100 / (1 + up / dn), 10);
  });
});

describe('stoch', () => {
  it('position of the value within its range; zero range → null (TradingView na)', () => {
    expect(stoch([1, 2, 3, 2.5], 3)).toEqual([null, null, 100, 50]);
    expect(stoch([5, 5, 5], 3)).toEqual([null, null, null]);
  });
});

describe('Stoch RSI', () => {
  const wave = Array.from({ length: 300 }, (_, i) => 100 + 10 * Math.sin(i / 7) + 3 * Math.sin(i / 2.3));

  it('needs warm-up, then stays within 0..100', () => {
    const s = stochRsiSeries(candles(wave));
    const firstD = s.findIndex((p) => p.d !== null);
    expect(firstD + 1).toBe(
      warmupCandles({
        rsiLength: 14,
        stochLength: 14,
        kSmoothing: 3,
        dSmoothing: 3,
        overbought: 80,
        oversold: 20,
      }),
    );
    for (const p of s.slice(firstD)) {
      expect(p.k!).toBeGreaterThanOrEqual(0);
      expect(p.k!).toBeLessThanOrEqual(100);
    }
  });

  it('%D is the SMA of %K', () => {
    const s = stochRsiSeries(candles(wave));
    const i = 200;
    expect(s[i]!.d).toBeCloseTo((s[i]!.k! + s[i - 1]!.k! + s[i - 2]!.k!) / 3, 10);
  });

  it('live vs closed: the forming candle only counts in live mode', () => {
    const c = candles(wave);
    c.push({ openTime: 300 * 300_000, open: 120, high: 130, low: 120, close: 130, volume: 1, closed: false });
    const live = readStochRsi(c, 'live')!;
    const closed = readStochRsi(c, 'closed')!;
    expect(live.live).toBe(true);
    expect(closed.live).toBe(false);
    expect(closed.openTime).toBe(299 * 300_000);
    expect(live.k).not.toBeCloseTo(closed.k, 3);
  });

  it('cross detection within the last 3 candles', () => {
    expect(
      recentCross(
        [
          { openTime: 0, k: 10, d: 20 },
          { openTime: 1, k: 25, d: 20 },
          { openTime: 2, k: 30, d: 22 },
        ],
        3,
      ),
    ).toBe('bullish');
    expect(
      recentCross(
        [
          { openTime: 0, k: 90, d: 80 },
          { openTime: 1, k: 75, d: 80 },
        ],
        3,
      ),
    ).toBe('bearish');
    expect(
      recentCross(
        [
          { openTime: 0, k: 10, d: 20 },
          { openTime: 1, k: 25, d: 20 },
          { openTime: 2, k: 30, d: 22 },
          { openTime: 3, k: 35, d: 25 },
          { openTime: 4, k: 40, d: 30 },
        ],
        3,
      ),
    ).toBeNull();
  });

  it('alignment badge', () => {
    const r = (zone: 'overbought' | 'oversold' | 'neutral') => ({
      k: 0,
      d: 0,
      zone,
      kDirection: 'flat' as const,
      freshCross: null,
      live: false,
      openTime: 0,
    });
    expect(alignment([r('overbought'), r('overbought'), r('overbought')])).toBe('all_ob');
    expect(alignment([r('oversold'), r('oversold'), r('neutral')])).toBeNull();
  });

  // TradingView reference values: export a chart's closes and the built-in "Stoch RSI" %K/%D
  // into test/fixtures/tradingview-stochrsi.json ({ closes: number[], k: (number|null)[], d: (number|null)[] }).
  const fixture = join(__dirname, 'fixtures/tradingview-stochrsi.json');
  it.skipIf(!existsSync(fixture))('matches TradingView within 0.1', () => {
    const f = JSON.parse(readFileSync(fixture, 'utf8')) as {
      closes: number[];
      k: (number | null)[];
      d: (number | null)[];
    };
    const s = stochRsiSeries(candles(f.closes));
    // Skip the first 200 values: RMA seeding differs until history is long enough.
    for (let i = 200; i < f.closes.length; i++) {
      if (f.k[i] != null) expect(Math.abs(s[i]!.k! - f.k[i]!)).toBeLessThan(0.1);
      if (f.d[i] != null) expect(Math.abs(s[i]!.d! - f.d[i]!)).toBeLessThan(0.1);
    }
  });
});

describe('candle builder', () => {
  it('updates the forming candle, closes it on the next interval, fills gaps', () => {
    const b = new CandleBuilder(
      [{ openTime: 0, open: 1, high: 1, low: 1, close: 1, volume: 0, closed: true }],
      60_000,
    );
    expect(b.pushTrade(1.1, 1, 60_000)).toBeNull();
    b.pushTrade(1.3, 1, 90_000);
    b.pushTrade(1.0, 1, 100_000);
    expect(b.forming).toMatchObject({ open: 1.1, high: 1.3, low: 1.0, close: 1.0 });
    const closed = b.pushTrade(1.2, 1, 250_000);
    expect(closed).toMatchObject({ openTime: 60_000, closed: true });
    expect(b.series.map((c) => c.openTime)).toEqual([0, 60_000, 120_000, 180_000, 240_000]);
    expect(b.msUntilClose(250_000)).toBe(50_000);
  });
});
