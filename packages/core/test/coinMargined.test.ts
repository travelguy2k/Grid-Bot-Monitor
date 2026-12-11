import { describe, expect, it } from 'vitest';
import { gridCoordinate, levelAt } from '../src/grid/levels';
import { mapFuturesGrid, marketSymbol } from '../src/pionex/mappers';

// Shape of a real coin-margined futures grid reply (ids removed, amounts rounded).
const raw = {
  base: 'USDT.PERP',
  quote: 'XRP',
  status: 'running',
  createTime: 1,
  buOrderData: {
    status: 'running',
    cateType: 'FUTURE_GRID_COIN_MARGINED',
    investCoin: 'XRP',
    uiExtraData: '{"mode":"coin_margin","custom_type":"normal"}',
    top: '1.7',
    bottom: '0.55',
    row: 300,
    gridType: 'arithmetic',
    trend: 'short',
    leverage: '2',
    quoteInvestment: '15000',
    position: '-11900',
    positionOpenPrice: '1.2457',
    liquidationPrice: '0',
    estimateLiquidationPriceUp: '2.37',
    estimateLiquidationPriceDown: '0',
    gridProfit: '637.9',
    exchangeOrderPairedCount: 1118,
    totalFundingFee: '-45',
    marginBalance: '21737',
  },
};

describe('coin-margined futures grid', () => {
  it('is shown the way Pionex shows it: XRP in USDT, long, amounts in XRP', () => {
    // Mark from the XRP_USDT_PERP market: 0.8128 USDT per XRP (= 1 / 1.2303).
    const d = mapFuturesGrid(raw, 'id', 1 / 1.2303, true);
    expect(d.coinMargined).toBe(true);
    expect(d.marginCoin).toBe('XRP');
    expect(d.symbol).toBe('XRP_USDT_PERP');
    expect(d.base).toBe('XRP');
    expect(d.trend).toBe('long');
    expect(d.investment).toBe(15000);
    expect(d.grid.lower).toBeCloseTo(1 / 1.7, 6);
    expect(d.grid.upper).toBeCloseTo(1 / 0.55, 6);
    expect(d.grid.mode).toBe('inverse');
    expect(d.entryPrice).toBeCloseTo(1 / 1.2457, 6);
    // Short 11,900 USDT on USDT/XRP from 1.2457 to 1.2303: +183 XRP.
    expect(d.unrealizedPnl).toBeCloseTo(183.3, 0);
    // "0" means none: the estimate (2.37 XRP per USDT) shown as USDT per XRP.
    expect(d.liquidationPrice).toBeCloseTo(1 / 2.37, 6);
    expect(d.controllable).toBe(true); // pause/resume supported; triggers are inverted by the controller
  });

  it('places inverse grid lines evenly in the contract price', () => {
    const g = { lower: 1 / 1.7, upper: 1 / 0.5, rows: 4, mode: 'inverse' as const };
    // Contract lines 1.7, 1.4, 1.1, 0.8, 0.5 → USDT 0.588, 0.714, 0.909, 1.25, 2.
    expect(levelAt(g, 1)).toBeCloseTo(1 / 1.4, 9);
    expect(levelAt(g, 3)).toBeCloseTo(1 / 0.8, 9);
    expect(gridCoordinate(g, 1 / 1.1)).toBeCloseTo(2, 9);
  });

  it('leaves USDT-margined grids alone', () => {
    const d = mapFuturesGrid(
      {
        ...raw,
        base: 'XRP.PERP',
        quote: 'USDT',
        buOrderData: { ...raw.buOrderData, cateType: '', investCoin: 'USDT', uiExtraData: '' },
      },
      'id',
      2.4,
      false,
    );
    expect(d.coinMargined).toBe(false);
    expect(d.marginCoin).toBe('USDT');
    expect(marketSymbol('futures_grid', 'XRP.PERP', 'USDT')).toBe('XRP_USDT_PERP');
    expect(marketSymbol('futures_grid', 'USDT.PERP', 'XRP')).toBe('XRP_USDT_PERP');
  });
});
