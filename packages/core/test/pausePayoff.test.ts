import { describe, expect, it } from 'vitest';
import { pausePayoff } from '../src/grid/paused.js';
import type { GridParams } from '../src/types/index.js';

const g: GridParams = { lower: 100, upper: 200, rows: 10, mode: 'arithmetic' };

describe('pausePayoff', () => {
  it('flat pause with no crossings is break-even', () => {
    const p = pausePayoff(g, 5, 150, [], 0);
    expect(p).toMatchObject({ missed: 0, gainedSells: 0, gainedBuys: 0, net: 0, moved: 0 });
  });

  it('straight rise of 3 lines: sells earn 3+2+1 instead of 3', () => {
    const p = pausePayoff(g, 5, 180, [], 3);
    expect(p.moved).toBe(3);
    expect(p.gainedSells).toBeCloseTo(6);
    expect(p.missed).toBe(3);
    expect(p.net).toBeCloseTo(3);
  });

  it('straight drop of 3 lines: buying all at the bottom saves 0+1+2', () => {
    const p = pausePayoff(g, 5, 120, [], 0);
    expect(p.moved).toBe(-3);
    expect(p.gainedBuys).toBeCloseTo(3);
    expect(p.net).toBeCloseTo(3);
  });

  it('chop while paused costs the round trips missed', () => {
    const p = pausePayoff(g, 5, 150, [], 4);
    expect(p.net).toBe(-4);
  });

  it('missed never counts fewer than the sells resumed past', () => {
    const p = pausePayoff(g, 5, 170, [], 0);
    expect(p.missed).toBe(2);
  });
});
