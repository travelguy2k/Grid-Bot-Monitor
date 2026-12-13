import type { GridParams } from '../types/index.js';
import { gridCoordinate, levelAt } from './levels.js';

/** Where the bot was paused: the price and the grid line nearest it. */
export interface PauseRef {
  price: number;
  line: number;
  ts: number;
  /** True when GridWatch first saw the bot already paused, so the real pause price is unknown. */
  approx: boolean;
}

/**
 * Coins the bot holds that did not cost "one grid below their sell line".
 * Recorded when a resume bought a run of missed buy lines at once: they all cost the resume price.
 */
export interface CostLot {
  sellLine: number;
  cost: number;
}

export interface PauseView {
  /** Grid lines crossed since the pause: + up, − down. */
  crossed: number;
  /** Sell lines passed while paused: resuming sells them all at once at about the current price. */
  sellsWaiting: number;
  /** Buy lines passed while paused: resuming buys them all at once at about the current price. */
  buysWaiting: number;
  /** Profit of the waiting sells, in grids (one grid = one normal grid's profit). */
  gridsIfResumed: number;
  /** What a running bot would have earned over the same move, in grids. */
  gridsIfRunning: number;
  /** Grids earned by each waiting sell, first line passed first. */
  perCoin: number[];
  /** True when some waiting sells come from a same-price lot (bought all at once). */
  fromLots: boolean;
}

/** Round to the nearest grid line, kept inside the grid. */
export function nearestLine(g: GridParams, price: number): number {
  return Math.min(Math.max(Math.round(gridCoordinate(g, price)), 0), g.rows);
}

const EPS = 1e-9;

/**
 * What resuming now would do, given the pause line and any same-price lots.
 *
 * Price rises N lines while paused: each held coin was bought one grid below its sell line, so
 * selling them all at the current price earns N, N−1, … 1 grids: N × (N + 1) / 2 in total.
 * If the coins came from a lot bought all at once at the bottom, each earns the full move: N × N.
 * General rule: sum over waiting sells of (price now − coin cost) ÷ that line's grid size.
 */
export function pauseView(g: GridParams, refLine: number, price: number, lots: CostLot[]): PauseView {
  const c = gridCoordinate(g, price);
  const up = Math.max(0, Math.floor(c - refLine + EPS));
  const down = Math.max(0, Math.floor(refLine - c + EPS));
  const sellsWaiting = Math.max(0, Math.min(up, g.rows - refLine));
  const buysWaiting = Math.max(0, Math.min(down, refLine));
  const perCoin: number[] = [];
  let fromLots = false;
  for (let k = 1; k <= sellsWaiting; k++) {
    const sellLine = refLine + k;
    const gap = levelAt(g, sellLine) - levelAt(g, sellLine - 1);
    const lot = lots.find((l) => l.sellLine === sellLine);
    if (lot) fromLots = true;
    const cost = lot ? lot.cost : levelAt(g, sellLine - 1);
    perCoin.push(gap > 0 ? (price - cost) / gap : 0);
  }
  return {
    crossed: up > 0 ? up : down > 0 ? -down : 0,
    sellsWaiting,
    buysWaiting,
    gridsIfResumed: perCoin.reduce((a, b) => a + b, 0),
    gridsIfRunning: sellsWaiting,
    perCoin,
    fromLots,
  };
}

/**
 * Lot bookkeeping on resume. Resuming below the pause line buys every missed line at once at the
 * resume price: those coins' sell lines run from just above the resume point up to the pause line.
 * Resuming above it sells the passed lines, so their lots are gone.
 */
export function lotsAfterResume(g: GridParams, refLine: number, price: number, lots: CostLot[]): CostLot[] {
  const c = gridCoordinate(g, price);
  const v = pauseView(g, refLine, price, lots);
  if (v.buysWaiting > 0) {
    const bottom = refLine - v.buysWaiting;
    const fresh: CostLot[] = [];
    for (let s = bottom + 1; s <= refLine; s++) fresh.push({ sellLine: s, cost: price });
    return [...lots.filter((l) => l.sellLine <= bottom || l.sellLine > refLine), ...fresh];
  }
  return lots.filter((l) => c < l.sellLine - EPS);
}

/** While running, a lot coin sells normally once price reaches its sell line. */
export function lotsWhileRunning(g: GridParams, price: number, lots: CostLot[]): CostLot[] {
  const c = gridCoordinate(g, price);
  return lots.filter((l) => c < l.sellLine - EPS);
}

/** How one pause worked out, in grids (one grid = one normal grid's profit). */
export interface PausePayoff {
  /** Grids a running bot would have completed during the pause (upward line crossings seen). */
  missed: number;
  /** Extra from resuming above the pause line: held coins sold at the higher price at once. */
  gainedSells: number;
  /** Extra from resuming below it: missed buy lines all bought at the lower price. */
  gainedBuys: number;
  /** gainedSells + gainedBuys − missed. Above 0: the pause paid off. */
  net: number;
  /** Lines between the pause line and the resume price: + up, − down. */
  moved: number;
}

/**
 * Pause payoff. A running bot earns one grid per upward line crossing. The paused bot earns
 * nothing while paused, but on resume:
 * - above the pause line it sells the waiting coins at the current price (`gridsIfResumed`);
 * - below it, it buys every missed line at once at the resume price. A running bot would have
 *   bought them a line apart, so each later sell earns 0, 1, … N−1 grids more: N × (N − 1) / 2.
 * `upCrossings` counts the upward crossings seen while paused (the app sees only while it is open).
 */
export function pausePayoff(
  g: GridParams,
  refLine: number,
  resumePrice: number,
  lots: CostLot[],
  upCrossings: number,
): PausePayoff {
  const v = pauseView(g, refLine, resumePrice, lots);
  let gainedBuys = 0;
  for (let k = 1; k <= v.buysWaiting; k++) {
    const line = refLine - k;
    const lineBelow = line - 1;
    const gap = lineBelow >= 0 ? levelAt(g, line) - levelAt(g, lineBelow) : levelAt(g, line + 1) - levelAt(g, line);
    if (gap > 0) gainedBuys += Math.max(0, (levelAt(g, line) - resumePrice) / gap);
  }
  const missed = Math.max(upCrossings, v.sellsWaiting);
  const gainedSells = v.gridsIfResumed;
  return { missed, gainedSells, gainedBuys, net: gainedSells + gainedBuys - missed, moved: v.crossed };
}
