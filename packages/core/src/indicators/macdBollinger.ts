import { sma, type Series } from './rsi.js';

/**
 * TradingView ta.ema: alpha = 2 / (length + 1). The first value is the SMA of the first `length`
 * non-null inputs (that's how Pine seeds it), then the usual recursion. Leading nulls are skipped.
 */
export function ema(src: Series, length: number): Series {
  const out: Series = [];
  const alpha = 2 / (length + 1);
  let prev: number | null = null;
  const seed: number[] = [];
  for (const v of src) {
    if (v === null || v === undefined) {
      out.push(prev === null ? null : prev);
      continue;
    }
    if (prev === null) {
      seed.push(v);
      if (seed.length < length) {
        out.push(null);
        continue;
      }
      prev = seed.reduce((a, b) => a + b, 0) / length;
      out.push(prev);
      continue;
    }
    prev = alpha * v + (1 - alpha) * prev;
    out.push(prev);
  }
  return out;
}

export interface MacdSettings {
  fast: number;
  slow: number;
  signal: number;
}

export const DEFAULT_MACD: MacdSettings = { fast: 12, slow: 26, signal: 9 };

export interface MacdSeries {
  macd: Series;
  signal: Series;
  histogram: Series;
}

/** MACD = EMA(fast) − EMA(slow); signal = EMA(MACD, signal); histogram = MACD − signal. */
export function macd(closes: number[], s: MacdSettings = DEFAULT_MACD): MacdSeries {
  const f = ema(closes, s.fast);
  const sl = ema(closes, s.slow);
  const line: Series = closes.map((_, i) => (f[i] == null || sl[i] == null ? null : f[i]! - sl[i]!));
  const signal = ema(line, s.signal);
  const histogram: Series = line.map((m, i) => (m === null || signal[i] == null ? null : m - signal[i]!));
  return { macd: line, signal, histogram };
}

export interface BollingerSettings {
  length: number;
  mult: number;
}

export const DEFAULT_BOLLINGER: BollingerSettings = { length: 20, mult: 2 };

export interface BollingerSeries {
  basis: Series;
  upper: Series;
  lower: Series;
}

/** Bollinger Bands: SMA(length) ± mult × population standard deviation (TradingView ta.stdev). */
export function bollinger(closes: number[], s: BollingerSettings = DEFAULT_BOLLINGER): BollingerSeries {
  const basis = sma(closes, s.length);
  const upper: Series = [];
  const lower: Series = [];
  for (let i = 0; i < closes.length; i++) {
    const m = basis[i];
    if (m === null || m === undefined) {
      upper.push(null);
      lower.push(null);
      continue;
    }
    let sq = 0;
    for (let j = i - s.length + 1; j <= i; j++) sq += (closes[j]! - m) ** 2;
    const sd = Math.sqrt(sq / s.length);
    upper.push(m + s.mult * sd);
    lower.push(m - s.mult * sd);
  }
  return { basis, upper, lower };
}
