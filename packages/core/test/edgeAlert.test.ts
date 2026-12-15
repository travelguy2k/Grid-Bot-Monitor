import { describe, expect, it } from 'vitest';
import { describeEdge, edgeAlertDue, edgeZone, type GridParams } from '../src/index.js';

const g: GridParams = { lower: 2, upper: 3, rows: 10, mode: 'arithmetic' };
const inv: GridParams = { lower: 2, upper: 3, rows: 10, mode: 'inverse' };

describe('grid edge alerts', () => {
  it('finds the zone by grid lines from each end', () => {
    expect(edgeZone(g, 2.5, 2)).toBe('in');
    expect(edgeZone(g, 2.15, 2)).toBe('near_low');
    expect(edgeZone(g, 2.85, 2)).toBe('near_high');
    expect(edgeZone(g, 1.99, 2)).toBe('out_low');
    expect(edgeZone(g, 3.01, 2)).toBe('out_high');
    expect(edgeZone(g, 2.15, 0)).toBe('in');
  });

  it('works for coin-margined (inverse) grids', () => {
    expect(edgeZone(inv, 2.05, 2)).toBe('near_low');
    expect(edgeZone(inv, 2.95, 2)).toBe('near_high');
    expect(edgeZone(inv, 2.5, 2)).toBe('in');
  });

  it('alerts on entering near or out, not on the first reading or on recovering', () => {
    expect(edgeAlertDue(null, 'near_low')).toBe(false);
    expect(edgeAlertDue('in', 'near_low')).toBe(true);
    expect(edgeAlertDue('near_low', 'near_low')).toBe(false);
    expect(edgeAlertDue('near_low', 'out_low')).toBe(true);
    expect(edgeAlertDue('out_low', 'near_low')).toBe(false);
    expect(edgeAlertDue('near_low', 'in')).toBe(false);
    expect(edgeAlertDue('out_high', 'near_low')).toBe(true);
  });

  it('keeps the wording short', () => {
    const m = describeEdge('XRP', 'near_low', g, 2.15, (n) => n.toFixed(2));
    expect(m.title).toBe('XRP near bottom of grid');
    expect(m.body).toBe('Price 2.15, 1.5 lines above the lowest line 2.00.');
  });
});
