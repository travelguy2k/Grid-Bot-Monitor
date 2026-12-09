import type { GridParams } from '../types/index.js';
import { gridCoordinate, levelAt, locate } from './levels.js';

export interface CrossingEvent {
  type: 'crossed';
  direction: 'up' | 'down';
  level: number;
  fromBlock: number;
  toBlock: number;
  ts: number;
}

/**
 * Tracks which grid block the price is in and reports real crossings only.
 * A crossing counts once price has moved past a level by `hysteresis` of a block (default 10%,
 * one minor tick). Touching a level and falling back is a bounce and does not count.
 */
export class CrossingTracker {
  private block: number | null = null;

  constructor(
    private readonly grid: GridParams,
    private readonly hysteresis = 0.1,
  ) {}

  get currentBlock(): number | null {
    return this.block;
  }

  update(price: number, ts: number): CrossingEvent | null {
    const g = this.grid;
    const c = gridCoordinate(g, price);
    if (this.block === null) {
      this.block = Math.min(g.rows - 1, Math.max(0, Math.floor(c)));
      return null;
    }
    const cur = this.block;
    let next = cur;
    // Move up while the price is clearly past the next level.
    while (next < g.rows - 1 && c >= next + 1 + this.hysteresis) next++;
    // Move down while clearly below the current block's lower level.
    while (next > 0 && c <= next - this.hysteresis) next--;
    if (next === cur) return null;
    this.block = next;
    const up = next > cur;
    return {
      type: 'crossed',
      direction: up ? 'up' : 'down',
      level: levelAt(g, up ? next : cur),
      fromBlock: cur,
      toBlock: next,
      ts,
    };
  }
}

export interface GaugeModel {
  /** Visible window: three grid levels (two blocks), in grid coordinates. */
  windowStart: number;
  windowEnd: number;
  majorTicks: { index: number; price: number; side: 'below' | 'above' | 'at' }[];
  needle: number;
  ghostNeedle: number | null;
  /** 0..1 needle position on the dial; pinned to the end stops when out of range. */
  needleRatio: number;
  /** −1 (at the buy line on the left) … 0 (current grid line, top) … +1 (at the sell line on the right). */
  lean: number;
  pinned: 'low' | 'high' | null;
  blockLabel: string;
  pctInBlock: number;
  direction: 'up' | 'down' | 'flat';
  velocity: { ratio: number; level: 'normal' | 'amber' | 'red' };
}

/**
 * The dial shows three grid lines (two gaps): the buy line at the left end, the current grid line
 * at the top centre and the sell line at the right end. The current line is the one the bot last
 * filled at; it holds no order, so moving away from it changes nothing until price reaches the
 * next line on either side, which fills a buy (left) or a sell (right).
 */
export const DIAL_SPAN = 2;

/**
 * Where the dial window starts (its left-end level index), odometer style.
 * The window is centred on the current grid line. When price reaches the buy or sell line, that
 * line fills and becomes the new centre: the dial steps one grid and the pointer sits at the top.
 * Bouncing back to the old line is a real fill too (the bot re-places that order), so there is no
 * extra margin: `hysteresis` (fraction of a gap) only absorbs float noise.
 */
export function dialWindow(g: GridParams, price: number, prevStart: number | null, hysteresis = 1e-9): number {
  const c = gridCoordinate(g, price);
  const lo = 1;
  const hi = Math.max(1, g.rows - 1);
  const clampC = (x: number) => Math.min(Math.max(x, lo), hi);
  const home = clampC(Math.round(c)) - 1;
  if (prevStart === null || !Number.isFinite(prevStart)) return home;
  let centre = clampC(prevStart + 1);
  // Far jumps (app reopened, big gap) re-centre instead of stepping many pages.
  if (c < centre - 4 || c > centre + 4) return home;
  while (c <= centre - 1 + hysteresis && centre > lo) centre--;
  while (c >= centre + 1 - hysteresis && centre < hi) centre++;
  return centre - 1;
}

/**
 * Pure model for the half-circle dial. The UI only draws it.
 * velocityPct = 5-minute move in %, thresholdPct = spike alert threshold.
 * windowStart comes from `dialWindow` (pass the previous value to keep the odometer behaviour).
 */
export function gaugeModel(
  g: GridParams,
  price: number,
  price15mAgo: number | null,
  prevPrice: number | null,
  velocityPct: number,
  thresholdPct: number,
  windowStartIn?: number,
): GaugeModel {
  const pos = locate(g, price);
  const windowStart = windowStartIn ?? dialWindow(g, price, null);
  const windowEnd = windowStart + DIAL_SPAN;
  const majorTicks = [];
  for (let i = Math.max(0, windowStart); i <= Math.min(g.rows, windowEnd); i++) {
    const p = levelAt(g, i);
    majorTicks.push({
      index: i,
      price: p,
      side: (p < price ? 'below' : p > price ? 'above' : 'at') as 'below' | 'above' | 'at',
    });
  }
  const c = gridCoordinate(g, price);
  const span = DIAL_SPAN;
  const raw = (c - windowStart) / span;
  const pinned = c < 0 ? 'low' : c > g.rows ? 'high' : null;
  const needleRatio = Math.min(1, Math.max(0, raw));
  const ghost =
    price15mAgo === null
      ? null
      : Math.min(1, Math.max(0, (gridCoordinate(g, price15mAgo) - windowStart) / span));
  const ratio = thresholdPct > 0 ? Math.abs(velocityPct) / thresholdPct : 0;
  return {
    windowStart,
    windowEnd,
    majorTicks,
    needle: price,
    ghostNeedle: ghost,
    needleRatio,
    lean: needleRatio * 2 - 1,
    pinned,
    blockLabel: pos.label,
    pctInBlock: Math.round(Math.min(1, Math.max(0, pos.fraction)) * 100),
    direction: prevPrice === null || prevPrice === price ? 'flat' : price > prevPrice ? 'up' : 'down',
    velocity: { ratio, level: ratio >= 1 ? 'red' : ratio >= 0.7 ? 'amber' : 'normal' },
  };
}
