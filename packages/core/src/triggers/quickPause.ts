import type { Direction, GridParams, QuickPauseOffset } from '../types/index.js';
import { roundToPrecision } from '../grid/levels.js';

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
}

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
