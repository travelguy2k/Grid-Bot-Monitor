import { describe, expect, it } from 'vitest';
import { bollinger, ema, macd } from '../src/index';

describe('ema', () => {
  it('seeds with the SMA of the first `length` values, then alpha = 2/(n+1)', () => {
    const e = ema([1, 2, 3, 4, 5], 3);
    expect(e.slice(0, 2)).toEqual([null, null]);
    expect(e[2]).toBeCloseTo(2, 10); // (1+2+3)/3
    expect(e[3]).toBeCloseTo(0.5 * 4 + 0.5 * 2, 10);
    expect(e[4]).toBeCloseTo(0.5 * 5 + 0.5 * 3, 10);
  });
});

describe('macd', () => {
  it('is zero for a flat series and positive in a steady rise', () => {
    const flat = macd(Array(60).fill(10));
    expect(flat.macd.at(-1)).toBeCloseTo(0, 10);
    expect(flat.histogram.at(-1)).toBeCloseTo(0, 10);
    const rise = macd(Array.from({ length: 80 }, (_, i) => 100 + i));
    expect(rise.macd.at(-1)!).toBeGreaterThan(0);
    // First MACD value appears once the slow EMA exists; first signal 8 bars later.
    expect(rise.macd.findIndex((x) => x !== null)).toBe(25);
    expect(rise.signal.findIndex((x) => x !== null)).toBe(33);
  });
});

describe('bollinger', () => {
  it('basis is the SMA and bands use the population standard deviation', () => {
    const closes = [2, 4, 4, 4, 5, 5, 7, 9]; // mean 5, population sd 2
    const b = bollinger(closes, { length: 8, mult: 2 });
    expect(b.basis.at(-1)).toBeCloseTo(5, 10);
    expect(b.upper.at(-1)).toBeCloseTo(9, 10);
    expect(b.lower.at(-1)).toBeCloseTo(1, 10);
    expect(b.upper[6]).toBeNull();
  });
});
