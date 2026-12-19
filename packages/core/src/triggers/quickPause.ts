import type { Direction, GridParams, QuickPauseOffset } from '../types/index.js';
import { linesAway, roundToPrecision } from '../grid/levels.js';

export interface QuickPauseDefault {
  offset: QuickPauseOffset;
  direction: Direction;
}

export interface QuickPauseDefaults {
  global: QuickPauseDefault;
  perSymbol: Record<string, QuickPauseDefault>;
  presetChips: number[];
}

export const DEFAULT_QUICK_PAUSE: QuickPauseDefaults = {
  global: { offset: { kind: 'pct', value: 1.5 }, direction: 'either' },
  perSymbol: {},
  // Percent values: 1 means 1%.
  presetChips: [1, 2, 4, 6, 8, 10],
};

export function quickPauseDefaultFor(symbol: string, d: QuickPauseDefaults): QuickPauseDefault {
  return d.perSymbol[symbol] ?? d.perSymbol[symbol.replace(/_PERP$/, '')] ?? d.global;
}

export interface QuickPauseLevels {
  up: number | null;
  down: number | null;
  warnings: string[];
  /** Grid offsets only: the lines the triggers sit just past. */
  upLine?: number | null;
  downLine?: number | null;
}

/** Grid offsets: presets (1 is shown as "Instant", the next line) and the most the arrows allow. */
export const GRID_PAUSE_PRESETS = [1, 2, 5, 10];
export const MAX_GRID_PAUSE = 50;
/** How far past the line a grid trigger sits, as a share of one grid gap, to allow for slippage. */
export const GRID_PAUSE_MARGIN = 0.05;

export class QuickPauseError extends Error {}

/** Largest offset we accept, as a share of the reference price. Beyond it the trigger is unlikely to be meaningful. */
export const MAX_OFFSET_RATIO = 0.5;

/**
 * Resume levels from the price Pionex confirmed at pause.
 * Up = reference + offset, Down = reference − offset, rounded to the symbol's tick.
 */
export function quickPauseLevels(
  reference: number,
  offset: QuickPauseOffset,
  direction: Direction,
  pricePrecision: number,
  grid?: GridParams,
): QuickPauseLevels {
  if (!(reference > 0)) throw new QuickPauseError('The pause price is not known yet.');
  if (!(offset.value > 0)) throw new QuickPauseError('The offset must be more than 0.');
  if (offset.kind === 'grids') return gridLevels(reference, offset.value, direction, pricePrecision, grid);
  const abs = offset.kind === 'abs' ? offset.value : (reference * offset.value) / 100;
  if (offset.kind === 'abs' && decimals(offset.value) > pricePrecision) {
    throw new QuickPauseError(`This symbol allows ${pricePrecision} decimal places.`);
  }
  if (abs / reference > MAX_OFFSET_RATIO)
    throw new QuickPauseError('That offset is more than 50% of the price.');
  const tick = Math.pow(10, -pricePrecision);
  if (abs < tick) throw new QuickPauseError('The offset is smaller than one price tick.');

  const up = direction === 'down' ? null : roundToPrecision(reference + abs, pricePrecision);
  const downRaw = direction === 'up' ? null : roundToPrecision(reference - abs, pricePrecision);
  const down = downRaw !== null && downRaw > 0 ? downRaw : null;
  const warnings: string[] = [];
  if (direction !== 'up' && down === null)
    warnings.push('The down level would be at or below 0, so it was dropped.');
  if (grid) {
    if (up !== null && up > grid.upper) warnings.push('The up level is above the grid range.');
    if (down !== null && down < grid.lower) warnings.push('The down level is below the grid range.');
  }
  return { up, down, warnings };
}

function gridLevels(
  reference: number,
  n: number,
  direction: Direction,
  pricePrecision: number,
  grid?: GridParams,
): QuickPauseLevels {
  if (!grid || !(grid.upper > grid.lower) || grid.rows < 1)
    throw new QuickPauseError("This bot's grid isn't known yet.");
  if (!Number.isInteger(n) || n < 1) throw new QuickPauseError('Pick a whole number of grids, 1 or more.');
  if (n > MAX_GRID_PAUSE) throw new QuickPauseError(`At most ${MAX_GRID_PAUSE} grids.`);
  const l = linesAway(grid, reference, n, GRID_PAUSE_MARGIN);
  const f = Math.pow(10, pricePrecision);
  // Round away from the line, so the trigger never lands back on it.
  const upRaw = direction === 'down' || l.up === null ? null : Math.ceil(l.up * f - 1e-9) / f;
  const downRaw = direction === 'up' || l.down === null ? null : Math.floor(l.down * f + 1e-9) / f;
  const up = upRaw !== null ? roundToPrecision(upRaw, pricePrecision) : null;
  const down = downRaw !== null && downRaw > 0 ? roundToPrecision(downRaw, pricePrecision) : null;
  const warnings: string[] = [];
  if (direction !== 'down' && l.upLine === null)
    warnings.push(`There aren't ${n} grid lines above the price, so there's no up level.`);
  if (direction !== 'up' && l.downLine === null)
    warnings.push(`There aren't ${n} grid lines below the price, so there's no down level.`);
  if (up === null && down === null) throw new QuickPauseError(`The grid doesn't have ${n} lines that way.`);
  return {
    up,
    down,
    warnings,
    upLine: up === null ? null : l.upLine,
    downLine: down === null ? null : l.downLine,
  };
}

function decimals(n: number): number {
  const s = String(n);
  if (s.includes('e-')) return Number(s.split('e-')[1]);
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

export function describeLevels(reference: number, l: QuickPauseLevels, precision: number): string {
  const parts: string[] = [];
  if (l.up !== null) parts.push(`≥ ${l.up.toFixed(precision)}`);
  if (l.down !== null) parts.push(`≤ ${l.down.toFixed(precision)}`);
  return `Paused at ${reference.toFixed(precision)} → resumes at ${parts.join(' or ')}`;
}
