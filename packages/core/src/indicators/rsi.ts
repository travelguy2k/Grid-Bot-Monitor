/**
 * Indicator maths matching TradingView's built-ins:
 *   ta.rma  : Wilder's smoothing, seeded with an SMA of the first `length` values
 *   ta.rsi  : RMA of gains / losses
 *   ta.stoch: 100 * (x − lowest(x, n)) / (highest(x, n) − lowest(x, n))
 *   ta.sma
 * Series are arrays aligned with the input; `null` means "not enough data yet" (TradingView's na).
 */
export type Series = (number | null)[];

export function sma(src: Series, length: number): Series {
  const out: Series = [];
  for (let i = 0; i < src.length; i++) {
    if (i + 1 < length) {
      out.push(null);
      continue;
    }
    let sum = 0;
    let ok = true;
    for (let j = i - length + 1; j <= i; j++) {
      const v = src[j];
      if (v === null || v === undefined) {
        ok = false;
        break;
      }
      sum += v;
    }
    out.push(ok ? sum / length : null);
  }
  return out;
}

export function rma(src: Series, length: number): Series {
  const out: Series = [];
  const alpha = 1 / length;
  let prev: number | null = null;
  let seed: number[] = [];
  for (const v of src) {
    if (v === null || v === undefined) {
      out.push(prev === null ? null : prev);
      continue;
    }
    if (prev === null) {
      seed.push(v);
      if (seed.length === length) {
        prev = seed.reduce((a, b) => a + b, 0) / length;
        seed = [];
        out.push(prev);
      } else {
        out.push(null);
      }
      continue;
    }
    prev = alpha * v + (1 - alpha) * prev;
    out.push(prev);
  }
  return out;
}

export function rsi(closes: number[], length: number): Series {
  const gains: Series = [null];
  const losses: Series = [null];
  for (let i = 1; i < closes.length; i++) {
    const ch = closes[i]! - closes[i - 1]!;
    gains.push(Math.max(ch, 0));
    losses.push(Math.max(-ch, 0));
  }
  const up = rma(gains, length);
  const down = rma(losses, length);
  return up.map((u, i) => {
    const d = down[i];
    if (u === null || d === null || d === undefined) return null;
    if (d === 0) return 100;
    if (u === 0) return 0;
    return 100 - 100 / (1 + u / d);
  });
}

export function stoch(src: Series, length: number): Series {
  const out: Series = [];
  for (let i = 0; i < src.length; i++) {
    if (i + 1 < length) {
      out.push(null);
      continue;
    }
    let hi = -Infinity;
    let lo = Infinity;
    let ok = true;
    for (let j = i - length + 1; j <= i; j++) {
      const v = src[j];
      if (v === null || v === undefined) {
        ok = false;
        break;
      }
      hi = Math.max(hi, v);
      lo = Math.min(lo, v);
    }
    const v = src[i];
    // TradingView yields na on a zero range; we do the same.
    out.push(!ok || v === null || v === undefined || hi === lo ? null : (100 * (v - lo)) / (hi - lo));
  }
  return out;
}
