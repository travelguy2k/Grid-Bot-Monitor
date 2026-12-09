export interface EquityPoint {
  ts: number;
  equity: number;
}

/** Current drawdown from the equity peak, in % (≤ 0), and the max drawdown over the series. */
export function drawdown(points: EquityPoint[]): { current: number; max: number; peak: number | null } {
  let peak = -Infinity;
  let max = 0;
  let current = 0;
  for (const p of points) {
    peak = Math.max(peak, p.equity);
    current = peak > 0 ? ((p.equity - peak) / peak) * 100 : 0;
    max = Math.min(max, current);
  }
  return { current, max, peak: Number.isFinite(peak) ? peak : null };
}

/** Gaps longer than `gapMs` in the local equity history, for the honest "gaps" note. */
export function historyGaps(points: EquityPoint[], gapMs: number): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (b.ts - a.ts > gapMs) out.push({ from: a.ts, to: b.ts });
  }
  return out;
}
