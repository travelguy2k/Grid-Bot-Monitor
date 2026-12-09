import { describe, expect, it } from 'vitest';
import {
  CrossingTracker,
  SpikeDetector,
  dialWindow,
  gaugeModel,
  levelAt,
  gridLevels,
  levelsForMove,
  locate,
  type GridParams,
} from '../src/index.js';

const arith: GridParams = { upper: 2.6, lower: 2.2, rows: 20, mode: 'arithmetic' };
const geo: GridParams = { upper: 200, lower: 100, rows: 10, mode: 'geometric' };

describe('grid levels', () => {
  it('arithmetic: equal steps', () => {
    const l = gridLevels(arith);
    expect(l.length).toBe(21);
    expect(l[0]).toBeCloseTo(2.2);
    expect(l[1]).toBeCloseTo(2.22);
    expect(l[20]).toBeCloseTo(2.6);
  });

  it('geometric: equal ratios', () => {
    const l = gridLevels(geo);
    expect(l[10]).toBeCloseTo(200);
    const r = l[1]! / l[0]!;
    for (let i = 1; i < l.length; i++) expect(l[i]! / l[i - 1]!).toBeCloseTo(r, 10);
  });

  it('locates price in a block', () => {
    const p = locate(arith, 2.415);
    expect(p.block).toBe(10);
    expect(p.label).toBe('Grid 11 / 20');
    expect(p.fraction).toBeCloseTo(0.75);
    expect(locate(arith, 2.7).outOfRange).toBe('above');
  });

  it('levels spanned by a move', () => {
    expect(levelsForMove(arith, 2.4, 1.8)).toBeCloseTo((2.4 * 0.018) / 0.02, 5);
  });
});

describe('crossing tracker', () => {
  it('counts a real crossing once', () => {
    const t = new CrossingTracker(arith);
    t.update(2.405, 0); // block 10
    expect(t.update(2.4205, 1)).toBeNull(); // just past 2.42 but within hysteresis
    const e = t.update(2.4235, 2);
    expect(e).toMatchObject({ direction: 'up', fromBlock: 10, toBlock: 11 });
    expect(e!.level).toBeCloseTo(2.42);
  });

  it('a bounce back to the same block does not count', () => {
    const t = new CrossingTracker(arith);
    t.update(2.415, 0);
    expect(t.update(2.4201, 1)).toBeNull();
    expect(t.update(2.418, 2)).toBeNull();
    expect(t.currentBlock).toBe(10);
  });

  it('down crossing and multi-level jumps', () => {
    const t = new CrossingTracker(arith);
    t.update(2.415, 0);
    const e = t.update(2.35, 1);
    expect(e).toMatchObject({ direction: 'down', fromBlock: 10, toBlock: 7 });
  });
});

describe('gauge model', () => {
  it('shows three grid lines: buy at the left end, current at the top, sell at the right end', () => {
    const L = (i: number) => levelAt(arith, i);
    const block = L(11) - L(10);
    const m = gaugeModel(arith, L(11) + block * 0.2, L(11), L(11), 1.5, 2);
    expect(m.windowStart).toBe(10);
    expect(m.windowEnd).toBe(12);
    expect(m.majorTicks.map((t) => t.index)).toEqual([10, 11, 12]);
    expect(m.majorTicks.map((t) => t.side)).toEqual(['below', 'below', 'above']);
    expect(m.needleRatio).toBeCloseTo(0.6, 6);
    expect(m.velocity.level).toBe('amber');
    expect(gaugeModel(arith, 2.415, null, null, 2.1, 2).velocity.level).toBe('red');
    expect(gaugeModel(arith, 2.7, null, null, 0, 2).pinned).toBe('high');
  });

  it('pointer leans −1 at the buy line (left), 0 at the current line (top), +1 at the sell line (right)', () => {
    const L = (i: number) => levelAt(arith, i);
    expect(gaugeModel(arith, L(10), null, null, 0, 2, 10).lean).toBeCloseTo(-1, 6);
    expect(gaugeModel(arith, L(11), null, null, 0, 2, 10).lean).toBeCloseTo(0, 6);
    expect(gaugeModel(arith, L(12), null, null, 0, 2, 10).lean).toBeCloseTo(1, 6);
  });

  it('centres on the nearest grid line and shows three lines', () => {
    const L = (i: number) => levelAt(arith, i);
    const block = L(11) - L(10);
    const start = dialWindow(arith, L(11) + block * 0.3, null);
    expect(start).toBe(10);
    const m = gaugeModel(arith, L(11) + block * 0.3, null, null, 0, 2, start);
    expect(m.majorTicks.map((t) => t.index)).toEqual([10, 11, 12]);
    expect(m.needleRatio).toBeCloseTo(0.65, 6);
  });

  it('odometer: moving inside the two gaps changes nothing; reaching a line steps the centre', () => {
    const L = (i: number) => levelAt(arith, i);
    const block = L(11) - L(10);
    let start = dialWindow(arith, L(11), null); // centre 11
    expect(start).toBe(10);
    // Wandering up to just short of the sell line (12) keeps the dial still.
    start = dialWindow(arith, L(11) + block * 0.95, start);
    expect(start).toBe(10);
    start = dialWindow(arith, L(11) - block * 0.95, start);
    expect(start).toBe(10);
    // Touching the sell line fills it: 12 becomes the centre, the pointer sits at the top.
    start = dialWindow(arith, L(12), start);
    expect(start).toBe(11);
    expect(gaugeModel(arith, L(12), null, null, 0, 2, start).needleRatio).toBeCloseTo(0.5, 6);
    // Falling back to 11 is a buy fill there: the centre steps back down.
    start = dialWindow(arith, L(11), start);
    expect(start).toBe(10);
    // Going nowhere near 10 or 12 again: still centred on 11.
    start = dialWindow(arith, L(11) - block * 0.4, start);
    expect(start).toBe(10);
  });

  it('stays inside the grid at its edges', () => {
    const low = gaugeModel(arith, levelAt(arith, 0), null, null, 0, 2);
    expect(low.windowStart).toBe(0);
    expect(low.majorTicks.map((t) => t.index)).toEqual([0, 1, 2]);
    expect(low.pinned).toBeNull();
    expect(dialWindow(arith, levelAt(arith, arith.rows), null)).toBe(arith.rows - 2);
  });
});

describe('spike detector', () => {
  it('fires on ≥2% in 5 minutes and measures from the window start', () => {
    const d = new SpikeDetector('XRP_USDT_PERP', { pct5m: 2, pct15m: 4 });
    for (let s = 0; s <= 300; s += 10) d.push(2.4, s * 1000);
    const ev = d.push(2.45, 301_000);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ window: '5m', direction: 'up' });
    expect(ev[0]!.pct).toBeCloseTo(2.083, 2);
  });

  it('reports up and down moves', () => {
    const d = new SpikeDetector('X', { pct5m: 2, pct15m: 4 });
    for (let s = 0; s <= 600; s += 10) d.push(100, s * 1000);
    const ev = d.push(97.5, 610_000);
    expect(ev[0]).toMatchObject({ window: '5m', direction: 'down' });
    expect(ev[0]!.pct).toBeCloseTo(-2.5);
    expect(d.movePct(5 * 60_000, 610_000)).toBeCloseTo(-2.5);
  });

  it('no alert before the window is covered', () => {
    const d = new SpikeDetector('X', { pct5m: 2, pct15m: 4 });
    d.push(100, 0);
    expect(d.push(110, 60_000)).toHaveLength(0);
  });
});
