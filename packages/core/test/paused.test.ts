import { describe, expect, it } from 'vitest';
import {
  levelAt,
  lotsAfterResume,
  lotsWhileRunning,
  nearestLine,
  pauseView,
  type GridParams,
} from '../src/index.js';

const g: GridParams = { upper: 300, lower: 100, rows: 200, mode: 'arithmetic' }; // 1.00 per grid
const L = (i: number) => levelAt(g, i);

describe('paused counter', () => {
  it('paused and price rises 10 grids: resuming sells 10 at once for 55 grids', () => {
    const v = pauseView(g, 100, L(110), []);
    expect(v.crossed).toBe(10);
    expect(v.sellsWaiting).toBe(10);
    expect(v.gridsIfRunning).toBe(10);
    expect(v.gridsIfResumed).toBeCloseTo(55, 6);
    expect(v.perCoin[0]).toBeCloseTo(10, 6);
    expect(v.perCoin[9]).toBeCloseTo(1, 6);
  });

  it('moving inside the first grid counts nothing', () => {
    const v = pauseView(g, 100, L(100) + 0.9, []);
    expect(v.crossed).toBe(0);
    expect(v.gridsIfResumed).toBe(0);
  });

  it('paused through a drop: buys wait, no sells', () => {
    const v = pauseView(g, 150, L(50), []);
    expect(v.crossed).toBe(-100);
    expect(v.buysWaiting).toBe(100);
    expect(v.sellsWaiting).toBe(0);
  });

  it('drop 100, resume at the bottom, pause, rise 10: the 10 sells earn 10 each = 100 grids', () => {
    const lots = lotsAfterResume(g, 150, L(50), []);
    expect(lots).toHaveLength(100);
    expect(lots.every((l) => l.cost === L(50))).toBe(true);
    // Paused again right there, then +10 lines.
    const v = pauseView(g, nearestLine(g, L(50)), L(60), lots);
    expect(v.sellsWaiting).toBe(10);
    expect(v.fromLots).toBe(true);
    expect(v.gridsIfResumed).toBeCloseTo(100, 6);
    // Resuming sells those ten: their lots are gone, the other 90 stay.
    expect(lotsAfterResume(g, 50, L(60), lots)).toHaveLength(90);
  });

  it('lots sell normally once a running bot reaches their line', () => {
    const lots = lotsAfterResume(g, 150, L(50), []);
    expect(lotsWhileRunning(g, L(55), lots)).toHaveLength(95);
  });
});
