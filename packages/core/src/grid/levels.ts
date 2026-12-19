import type { GridParams } from '../types/index.js';

/** All grid prices from lower to upper (rows + 1 levels). */
export function gridLevels(g: GridParams): number[] {
  if (!(g.upper > g.lower) || g.lower <= 0 || g.rows < 1) return [];
  const out: number[] = [];
  for (let i = 0; i <= g.rows; i++) out.push(levelAt(g, i));
  return out;
}

/** Price of level i (0 = lower, rows = upper). Allows i outside the range for extrapolation. */
export function levelAt(g: GridParams, i: number): number {
  if (g.mode === 'geometric') return g.lower * Math.pow(g.upper / g.lower, i / g.rows);
  if (g.mode === 'inverse') {
    const hi = 1 / g.lower;
    const lo = 1 / g.upper;
    return 1 / (hi - ((hi - lo) * i) / g.rows);
  }
  return g.lower + ((g.upper - g.lower) * i) / g.rows;
}

/** Continuous grid coordinate: 0 at lower, rows at upper; integer part = block, fraction = position in block. */
export function gridCoordinate(g: GridParams, price: number): number {
  if (g.mode === 'geometric') return (g.rows * Math.log(price / g.lower)) / Math.log(g.upper / g.lower);
  if (g.mode === 'inverse') {
    const hi = 1 / g.lower;
    const lo = 1 / g.upper;
    return ((hi - 1 / price) * g.rows) / (hi - lo);
  }
  return ((price - g.lower) * g.rows) / (g.upper - g.lower);
}

export interface GridPosition {
  /** 0-based block index, clamped to [0, rows-1]. */
  block: number;
  /** 0..1 position inside the block (unclamped when out of range). */
  fraction: number;
  /** "Grid 7 / 20" uses block + 1. */
  label: string;
  outOfRange: 'below' | 'above' | null;
  levelBelow: number;
  levelAbove: number;
}

export function locate(g: GridParams, price: number): GridPosition {
  const c = gridCoordinate(g, price);
  const outOfRange = price < g.lower ? 'below' : price > g.upper ? 'above' : null;
  const block = Math.min(g.rows - 1, Math.max(0, Math.floor(c)));
  const fraction = c - block;
  return {
    block,
    fraction: outOfRange ? (outOfRange === 'below' ? 0 : 1) : fraction,
    label: `Grid ${block + 1} / ${g.rows}`,
    outOfRange,
    levelBelow: levelAt(g, block),
    levelAbove: levelAt(g, block + 1),
  };
}

/** Number of grid levels a price move spans around a price (for "±1.8% ≈ 4 grid levels"). */
export function levelsForMove(g: GridParams, price: number, pctMove: number): number {
  const a = gridCoordinate(g, price);
  const b = gridCoordinate(g, price * (1 + pctMove / 100));
  return Math.abs(b - a);
}

/** Round to the symbol's tick (price precision decimals). */
export function roundToPrecision(price: number, precision: number): number {
  const f = Math.pow(10, precision);
  return Math.round(price * f) / f;
}

export interface NextLines {
  /** The grid line below / above (null outside the grid). */
  downLine: number | null;
  upLine: number | null;
  /** Trigger prices: just past each line by `margin` of that gap, so the line has really been crossed. */
  down: number | null;
  up: number | null;
}

/**
 * The next grid lines on each side of the price.
 * 'gauge' (running bot): the dial's buy and sell lines, one line either side of the line nearest
 * the price (the line it last filled at holds no order).
 * 'adjacent' (paused bot): the lines directly below and above the price.
 */
export function nextLines(
  g: GridParams,
  price: number,
  mode: 'gauge' | 'adjacent',
  margin = 0.05,
): NextLines {
  if (!(g.upper > g.lower) || g.rows < 1 || !(price > 0))
    return { downLine: null, upLine: null, down: null, up: null };
  const c = gridCoordinate(g, price);
  let lo: number;
  let hi: number;
  if (mode === 'gauge') {
    const centre = Math.round(c);
    lo = centre - 1;
    hi = centre + 1;
  } else {
    lo = Math.floor(c + 1e-9);
    hi = Math.ceil(c - 1e-9);
    if (lo === hi) {
      lo--;
      hi++;
    }
  }
  const inGrid = (i: number) => i >= 0 && i <= g.rows;
  const downLine = inGrid(lo) ? levelAt(g, lo) : null;
  const upLine = inGrid(hi) ? levelAt(g, hi) : null;
  const down = downLine === null ? null : downLine - margin * Math.abs(levelAt(g, lo + 1) - downLine);
  const up = upLine === null ? null : upLine + margin * Math.abs(upLine - levelAt(g, hi - 1));
  return { downLine, upLine, down, up };
}

export interface LinesAway {
  /** The Nth grid line below / above the price (null when it falls outside the grid). */
  downLine: number | null;
  upLine: number | null;
  /** Trigger prices: just past each line by `margin` of the gap beyond it, to allow for slippage. */
  down: number | null;
  up: number | null;
}

/**
 * The grid line `n` lines away from the current (nearest) grid line on each side (n = 1 matches
 * the gauge's buy/sell lines). Triggers sit `margin` of a grid gap past each line: above `upLine`
 * going up, and below `downLine` going down, so the line's order has really filled before firing.
 */
export function linesAway(g: GridParams, price: number, n: number, margin = 0.05): LinesAway {
  const none = { downLine: null, upLine: null, down: null, up: null };
  if (!(g.upper > g.lower) || g.rows < 1 || !(price > 0) || !(n >= 1)) return none;
  const steps = Math.round(n);
  const c = gridCoordinate(g, price);
  const centre = Math.round(c);
  const lo = centre - steps;
  const hi = centre + steps;
  const inGrid = (i: number) => i >= 0 && i <= g.rows;
  const downLine = inGrid(lo) ? levelAt(g, lo) : null;
  const upLine = inGrid(hi) ? levelAt(g, hi) : null;
  const down = downLine === null ? null : downLine - margin * Math.abs(levelAt(g, lo + 1) - downLine);
  const up = upLine === null ? null : upLine + margin * Math.abs(upLine - levelAt(g, hi - 1));
  return { downLine, upLine, down, up };
}

/**
 * Snap grid trigger prices to `precision` ticks strictly away from each rounded grid line:
 * `up` is always at least 1 tick above `round(upLine)`, and `down` is always at least 1 tick
 * below `round(downLine)` so triggers never round back onto or above a downward grid line.
 */
export function snapGridTriggers(l: LinesAway, precision: number): LinesAway {
  const f = Math.pow(10, precision);
  const tick = Math.pow(10, -precision);
  let up: number | null = null;
  if (l.up !== null && l.upLine !== null) {
    const upGrid = roundToPrecision(l.upLine, precision);
    const upCeil = Math.ceil(l.up * f - 1e-9) / f;
    up = roundToPrecision(Math.max(upCeil, upGrid + tick), precision);
  }
  let down: number | null = null;
  if (l.down !== null && l.downLine !== null) {
    const downGrid = roundToPrecision(l.downLine, precision);
    const downFloor = Math.floor(l.down * f + 1e-9) / f;
    const raw = Math.min(downFloor, downGrid - tick);
    down = raw > 0 ? roundToPrecision(raw, precision) : null;
  }
  return {
    up,
    down,
    upLine: up === null ? null : l.upLine,
    downLine: down === null ? null : l.downLine,
  };
}
