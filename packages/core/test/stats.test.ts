import { describe, expect, it } from 'vitest';
import {
  applySnapshot,
  averages,
  avgDailyEarningInBase,
  combinedApr,
  computeDayRange,
  dayKey,
  dayLengthMs,
  daysRunning,
  drawdown,
  estimateNextFunding,
  finalDayApr,
  fundingAttribution,
  fundingShareOfGridProfit,
  fundingTotals,
  gridsToday,
  historyGaps,
  netProfit,
  profitToday,
  reconcile,
  startOfDay,
  todayApr,
  todayProfitInclUnrealized,
  type BotSnapshot,
  type DailyStatsRow,
} from '../src/index.js';

const NY = 'America/New_York';

describe('day boundaries', () => {
  it('local midnight vs UTC midnight', () => {
    const ts = Date.UTC(2026, 11, 8, 3, 0); // 22:00 on 7 Dec in New York
    expect(dayKey(ts, 'local', NY)).toBe('2026-12-07');
    expect(dayKey(ts, 'utc', NY)).toBe('2026-12-08');
    expect(startOfDay(ts, 'local', NY)).toBe(Date.UTC(2026, 11, 7, 5, 0));
    expect(startOfDay(ts, 'utc', NY)).toBe(Date.UTC(2026, 11, 8));
  });

  it('DST: 23-hour and 25-hour days', () => {
    expect(dayLengthMs(Date.UTC(2026, 2, 8, 12), 'local', NY)).toBe(23 * 3_600_000);
    expect(dayLengthMs(Date.UTC(2026, 10, 1, 12), 'local', NY)).toBe(25 * 3_600_000);
    expect(startOfDay(Date.UTC(2026, 2, 8, 12), 'local', NY)).toBe(Date.UTC(2026, 2, 8, 5));
    expect(startOfDay(Date.UTC(2026, 2, 9, 12), 'local', NY)).toBe(Date.UTC(2026, 2, 9, 4));
  });
});

describe("today's APR", () => {
  it('projects from elapsed seconds', () => {
    // 2 USDT on 1000 over 12 hours → 0.2% × 2 × 365 = 146%
    const r = todayApr(2, 1000, 12 * 3_600_000);
    expect(r.value).toBeCloseTo(146);
    expect(r.earlyEstimate).toBe(false);
  });

  it('first hour is an early estimate', () => {
    expect(todayApr(0.1, 1000, 30 * 60_000).earlyEstimate).toBe(true);
    expect(todayApr(1, 0, 1000).value).toBeNull();
  });

  it("yesterday's final APR uses the real day length (DST)", () => {
    expect(finalDayApr(2, 1000, 24 * 3_600_000)).toBeCloseTo(73);
    expect(finalDayApr(2, 1000, 25 * 3_600_000)).toBeCloseTo(73 * (24 / 25));
  });

  it('incl. unrealized, and combined weighted APR', () => {
    expect(todayProfitInclUnrealized(2, -5, -3)).toBe(4);
    expect(todayProfitInclUnrealized(2, null, -3)).toBeNull();
    expect(
      combinedApr([
        { apr: 100, investment: 1000 },
        { apr: 50, investment: 3000 },
        { apr: null, investment: 10 },
      ]),
    ).toBeCloseTo(62.5);
  });
});

describe('daily rows from snapshots', () => {
  const snap = (ts: number, grids: number, profit: number, funding = 0): BotSnapshot => ({
    botId: 'b',
    ts,
    completedGrids: grids,
    gridProfit: profit,
    totalFundingFee: funding,
    investment: 1000,
    unrealizedPnl: 0,
    price: 2.4,
    status: 'running',
  });

  it("today's grid count = now − day-start snapshot, rolls over at local midnight", () => {
    const day1 = Date.UTC(2026, 11, 8, 5, 0); // NY midnight
    let { row } = applySnapshot(null, snap(day1 + 60_000, 100, 50), 'local', NY, day1);
    expect(row.partial).toBe(false);
    ({ row } = applySnapshot(row, snap(day1 + 3_600_000, 117, 53.8), 'local', NY, day1));
    expect(gridsToday(row)).toBe(17);
    expect(profitToday(row)).toBeCloseTo(3.8);
    const next = applySnapshot(
      row,
      snap(day1 + 24 * 3_600_000 + 60_000, 121, 54.5),
      'local',
      NY,
      day1 + 24 * 3_600_000,
    );
    expect(next.closed!.day).toBe('2026-12-08');
    expect(next.row.day).toBe('2026-12-09');
    expect(next.row.gridsStart).toBe(117);
    expect(gridsToday(next.row)).toBe(4);
  });

  it('first sight late in the day is marked partial', () => {
    const day1 = Date.UTC(2026, 11, 8, 5, 0);
    expect(applySnapshot(null, snap(day1 + 5 * 3_600_000, 100, 50), 'local', NY, day1).row.partial).toBe(
      true,
    );
  });

  it('reconciles with Pionex lifetime count', () => {
    expect(reconcile(120, 121).matches).toBe(false);
    expect(reconcile(121, 121).matches).toBe(true);
  });
});

describe('averages', () => {
  const now = Date.UTC(2026, 11, 8, 12);
  const start = now - 9.5 * 86_400_000;

  it('fractional days since start', () => {
    expect(daysRunning(now, start)).toBeCloseTo(9.5);
    const a = averages('since_start', {
      now,
      botStart: start,
      lifetimeGrids: 190,
      lifetimeProfit: 38,
      rows: [],
      pausedMs: 0,
      excludePaused: false,
    });
    expect(a.avgDailyGrids).toBeCloseTo(20);
    expect(a.avgDailyProfit).toBeCloseTo(4);
  });

  it('excluding paused time', () => {
    const a = averages('since_start', {
      now,
      botStart: start,
      lifetimeGrids: 190,
      lifetimeProfit: 38,
      rows: [],
      pausedMs: 0.5 * 86_400_000,
      excludePaused: true,
    });
    expect(a.avgDailyGrids).toBeCloseTo(190 / 9);
    expect(a.mode).toBe('active_time');
  });

  it('7-day range from local rows, partial history flagged', () => {
    const row = (day: string, g: number, p: number, price: number, partial = false): DailyStatsRow => ({
      botId: 'b',
      day,
      boundary: 'local',
      gridsStart: 0,
      gridsNow: g,
      gridProfitStart: 0,
      gridProfitNow: p,
      fundingStart: 0,
      fundingNow: 0,
      investment: 1000,
      pausedMinutes: 0,
      avgPrice: price,
      partial,
    });
    const rows = [row('d1', 20, 4, 2), row('d2', 10, 2, 2.5, true)];
    const a = averages('7d', {
      now,
      botStart: start,
      lifetimeGrids: null,
      lifetimeProfit: null,
      rows,
      pausedMs: 0,
      excludePaused: false,
    });
    expect(a.avgDailyGrids).toBeCloseTo(30 / 7);
    expect(a.partialHistory).toBe(true);
    expect(avgDailyEarningInBase(rows, 2)).toBeCloseTo((4 / 2 + 2 / 2.5) / 2);
  });
});

describe('funding', () => {
  const entries = [
    { ts: 1, amount: -1.5 },
    { ts: 2, amount: 0.5 },
    { ts: 3, amount: -3.17 },
  ];
  it('net, paid and received totals, ranged', () => {
    expect(fundingTotals(entries)).toEqual({ net: 0.5 - 4.67, paid: 4.67, received: 0.5 });
    expect(fundingTotals(entries, 2, 3)).toEqual({ net: 0.5, paid: 0, received: 0.5 });
  });
  it('share of grid profit, next payment estimate, attribution, net line', () => {
    expect(fundingShareOfGridProfit(-4.17, 34.75)).toBeCloseTo(12);
    expect(estimateNextFunding(100, 2.45, 0.0001)).toBeCloseTo(-0.0245);
    expect(estimateNextFunding(-100, 2.45, 0.0001)).toBeCloseTo(0.0245);
    expect(fundingAttribution(null, 2)).toBe('per_symbol');
    expect(fundingAttribution(-4, 2)).toBe('per_bot');
    expect(netProfit(34.75, -3, 1.2, -4.17)).toBeCloseTo(26.38);
  });
});

describe('drawdown', () => {
  it('from equity peak, with gaps reported', () => {
    const pts = [
      { ts: 0, equity: 1000 },
      { ts: 60_000, equity: 1100 },
      { ts: 120_000, equity: 990 },
      { ts: 7_200_000, equity: 1045 },
    ];
    const d = drawdown(pts);
    expect(d.peak).toBe(1100);
    expect(d.max).toBeCloseTo(-10);
    expect(d.current).toBeCloseTo(-5);
    expect(historyGaps(pts, 3_600_000)).toEqual([{ from: 120_000, to: 7_200_000 }]);
  });
});

describe('computeDayRange', () => {
  const c = (openTime: number, low: number, high: number) => ({
    openTime,
    open: (low + high) / 2,
    high,
    low,
    close: (low + high) / 2,
    volume: 10,
    closed: true,
  });

  it('ignores candles before windowStartMs and merges livePrice', () => {
    const start = 1_000_000;
    const candles = [c(start - 3_600_000, 1.0, 5.0), c(start, 2.0, 2.5), c(start + 900_000, 2.1, 2.8)];
    const r = computeDayRange(candles, 2.6, start)!;
    expect(r.low).toBe(2.0);
    expect(r.high).toBe(2.8);
    expect(r.pct).toBeCloseTo(75, 5);
    // Live price breaking new high expands range and pins pct to 100
    const rHigh = computeDayRange(candles, 3.0, start)!;
    expect(rHigh.high).toBe(3.0);
    expect(rHigh.pct).toBe(100);
    // Live price breaking new low expands range and pins pct to 0
    const rLow = computeDayRange(candles, 1.8, start)!;
    expect(rLow.low).toBe(1.8);
    expect(rLow.pct).toBe(0);
  });
});
