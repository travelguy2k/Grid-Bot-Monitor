import { describe, expect, it } from 'vitest';
import { toContractTriggers } from '../src/control/controller.js';

describe('coin-margined resume triggers', () => {
  it('inverts and swaps shown prices into contract prices', () => {
    const r = toContractTriggers({ coinMargined: true }, { triggerUp: 2.5, triggerDown: 2 });
    expect(r.triggerUp).toBeCloseTo(0.5); // shown "below 2" = contract above 0.5
    expect(r.triggerDown).toBeCloseTo(0.4); // shown "above 2.5" = contract below 0.4
  });
  it('keeps a single side on the right side', () => {
    const r = toContractTriggers({ coinMargined: true }, { triggerUp: 2.5, triggerDown: null });
    expect(r.triggerUp).toBeNull();
    expect(r.triggerDown).toBeCloseTo(0.4);
  });
  it('leaves USDT-margined grids alone', () => {
    const o = { triggerUp: 2.5, triggerDown: 2 };
    expect(toContractTriggers({ coinMargined: false }, o)).toBe(o);
  });
});

import { nextLines } from '../src/grid/levels.js';

describe('nextLines', () => {
  const g = { lower: 2, upper: 3, rows: 10, mode: 'arithmetic' as const };
  it('gauge mode: one line either side of the nearest line', () => {
    const r = nextLines(g, 2.52, 'gauge');
    expect(r.downLine).toBeCloseTo(2.4);
    expect(r.upLine).toBeCloseTo(2.6);
    expect(r.down).toBeCloseTo(2.395);
    expect(r.up).toBeCloseTo(2.605);
  });
  it('adjacent mode: the lines around the price', () => {
    const r = nextLines(g, 2.52, 'adjacent');
    expect(r.downLine).toBeCloseTo(2.5);
    expect(r.upLine).toBeCloseTo(2.6);
  });
  it('no line outside the grid', () => {
    expect(nextLines(g, 2.02, 'gauge').downLine).toBeNull();
  });
});
