import { describe, expect, it } from 'vitest';
import { levelAt } from '../src/grid/levels.js';
import { mapFuturesGrid } from '../src/pionex/mappers.js';

describe('coin-margined grid levels match Pionex order prices', () => {
  it('top 1.7147, bottom 0.5481, row 300 gives the levels Pionex shows', () => {
    const d = mapFuturesGrid(
      {
        base: 'USDT.PERP',
        quote: 'XRP',
        buOrderData: {
          top: '1.7147',
          bottom: '0.5481',
          row: 300,
          gridType: 'arithmetic',
          trend: 'short',
          status: 'running',
        },
      },
      'test',
      null,
      false,
    );
    expect(d.grid.rows).toBe(299);
    // Prices copied from the bot's open orders in Pionex's app (USDT per XRP, 4 decimals).
    const shown: [number, number][] = [
      [28, 0.6228],
      [44, 0.648],
      [52, 0.6614],
      [89, 0.7313],
      [127, 0.8202],
    ];
    for (const [i, p] of shown) expect(Math.abs(levelAt(d.grid, i) - p)).toBeLessThan(0.00015);
  });
});
