import { gridCoordinate } from '../grid/levels.js';
import type { GridParams } from '../types/index.js';

/**
 * Where the price sits against a grid's ends, for the "near the edge" and "out of range" alerts.
 * Mirrored in the Android app (BotAlertWatcher.java) so alerts look the same with the app closed.
 */
export type EdgeZone = 'in' | 'near_low' | 'near_high' | 'out_low' | 'out_high';

/** nearLines: how many grid lines from an end counts as "near" (0 = never near). */
export function edgeZone(g: GridParams, price: number, nearLines: number): EdgeZone {
  if (!(g.upper > g.lower) || g.rows < 1 || !(price > 0)) return 'in';
  if (price < g.lower) return 'out_low';
  if (price > g.upper) return 'out_high';
  if (nearLines <= 0) return 'in';
  const c = gridCoordinate(g, price);
  if (c <= nearLines) return 'near_low';
  if (g.rows - c <= nearLines) return 'near_high';
  return 'in';
}

/** True when moving from `prev` to `next` deserves an alert (entering near or out; never on the first reading). */
export function edgeAlertDue(prev: EdgeZone | null, next: EdgeZone): boolean {
  if (prev === null || prev === next) return false;
  if (next === 'in') return false;
  // Going from out back to near is good news, not an alert.
  if (prev === 'out_low' && next === 'near_low') return false;
  if (prev === 'out_high' && next === 'near_high') return false;
  return true;
}

/** Short wording that fits a watch face: title + one line. */
export function describeEdge(
  name: string,
  zone: EdgeZone,
  g: GridParams,
  price: number,
  fmt: (n: number) => string,
): {
  title: string;
  body: string;
} {
  const lines = Math.max(0, gridCoordinate(g, price));
  switch (zone) {
    case 'near_low':
      return {
        title: `${name} near bottom of grid`,
        body: `Price ${fmt(price)}, ${lines.toFixed(1)} lines above the lowest line ${fmt(g.lower)}.`,
      };
    case 'near_high':
      return {
        title: `${name} near top of grid`,
        body: `Price ${fmt(price)}, ${(g.rows - lines).toFixed(1)} lines below the highest line ${fmt(g.upper)}.`,
      };
    case 'out_low':
      return {
        title: `${name} below grid range`,
        body: `Price ${fmt(price)} is under ${fmt(g.lower)}. The bot has stopped trading.`,
      };
    case 'out_high':
      return {
        title: `${name} above grid range`,
        body: `Price ${fmt(price)} is over ${fmt(g.upper)}. The bot has stopped trading.`,
      };
    default:
      return { title: `${name} back inside grid`, body: `Price ${fmt(price)}.` };
  }
}
