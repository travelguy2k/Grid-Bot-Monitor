import { describe, expect, it } from 'vitest';
import { PauseController, toContractTriggers } from '../src/control/controller.js';
import { PionexClient } from '../src/pionex/client.js';
import type { FuturesGridDetail } from '../src/types/index.js';
import { MockClock } from '../src/mock/index.js';
import { instantSleep, nodeSigner } from './helpers.js';

describe('coin-margined resume triggers', () => {
  it('inverts and swaps shown prices into contract prices with 8-decimal precision', () => {
    const r = toContractTriggers({ coinMargined: true }, { triggerUp: 2.5, triggerDown: 2, pricePrecision: 2 });
    expect(r.triggerUp).toBeCloseTo(0.5); // shown "below 2" = contract above 0.5
    expect(r.triggerDown).toBeCloseTo(0.4); // shown "above 2.5" = contract below 0.4
    expect(r.pricePrecision).toBe(8);
  });
  it('keeps a single side on the right side', () => {
    const r = toContractTriggers({ coinMargined: true }, { triggerUp: 2.5, triggerDown: null });
    expect(r.triggerUp).toBeNull();
    expect(r.triggerDown).toBeCloseTo(0.4);
    expect(r.pricePrecision).toBe(8);
  });
  it('leaves USDT-margined grids alone', () => {
    const o = { triggerUp: 2.5, triggerDown: 2, pricePrecision: 2 };
    expect(toContractTriggers({ coinMargined: false }, o)).toBe(o);
  });
  it('sends 8-decimal inverted prices on high-priced coin-margined resume triggers (e.g. BTC)', async () => {
    const sent: { url: string; body?: string }[] = [];
    const clock = new MockClock(1_700_000_000_000);
    const client = new PionexClient({
      transport: {
        async request(req) {
          sent.push({ url: req.url, body: req.body });
          if (req.url.includes('/resumeCheck')) {
            return { status: 200, body: JSON.stringify({ result: true, data: { checkResult: true } }) };
          }
          return { status: 200, body: JSON.stringify({ result: true, data: {} }) };
        },
      },
      signer: nodeSigner,
      clock,
      credentials: { key: 'k', secret: 's' },
    });
    const controller = new PauseController({
      client,
      clock,
      sleep: instantSleep,
      price: () => 90_000,
      audit: () => undefined,
      newId: () => 'id-1',
    });
    const btcBot: FuturesGridDetail = {
      id: 'btc-cm-1',
      kind: 'futures_grid',
      symbol: 'BTC_USDT_PERP',
      base: 'BTC',
      quote: 'USDT',
      status: 'paused',
      rawStatus: 'paused',
      createdAt: 0,
      grid: { lower: 80_000, upper: 100_000, rows: 100, mode: 'inverse' },
      trend: 'long',
      leverage: 3,
      coinMargined: true,
      marginCoin: 'BTC',
      investment: 0.1,
      position: 0,
      entryPrice: null,
      liquidationPrice: null,
      gridProfit: 0,
      completedGrids: 0,
      totalFee: 0,
      totalFundingFee: 0,
      unrealizedPnl: 0,
      marginBalance: 0.1,
      pausePrice: 90_000,
      resumeTriggers: { up: null, down: null },
      pauseTriggers: { up: null, down: null },
      tpSlActiveWhilePaused: { tp: true, sl: true },
      controllable: true,
    };

    const res = await controller.resume(btcBot, {
      triggerUp: 92_000,
      triggerDown: 88_000,
      pricePrecision: 2, // USDT display precision must not truncate inverted contract prices to "0.00"
    });
    expect(res.ok).toBe(true);
    const resumeCall = sent.find((r) => r.url.includes('/futuresGrid/resume?'));
    expect(resumeCall?.body).toBeDefined();
    const payload = JSON.parse(resumeCall!.body!) as Record<string, unknown>;
    expect(payload.triggerResumePriceUp).toBe((1 / 88_000).toFixed(8));
    expect(payload.triggerResumePriceDown).toBe((1 / 92_000).toFixed(8));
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
