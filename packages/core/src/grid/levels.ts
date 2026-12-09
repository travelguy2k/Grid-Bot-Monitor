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
