import type { BotSnapshot, DailyStatsRow, DayBoundary } from '../types/index.js';
import { dayKey } from './time.js';

/**
 * Builds the per-bot daily row from snapshots. Pionex has no bot fill history, so "today" is the
 * difference between the first snapshot of the day (ideally at midnight) and now.
 * When the first snapshot of a day comes late, the row is marked partial.
 */
export function applySnapshot(
  row: DailyStatsRow | null,
  s: BotSnapshot,
  boundary: DayBoundary,
  timeZone: string,
  dayStartTs: number,
  partialToleranceMs = 15 * 60_000,
): { row: DailyStatsRow; closed: DailyStatsRow | null } {
  const day = dayKey(s.ts, boundary, timeZone);
  if (row && row.day === day && row.boundary === boundary) {
    return {
      row: {
        ...row,
        gridsNow: s.completedGrids ?? row.gridsNow,
        gridProfitNow: s.gridProfit ?? row.gridProfitNow,
        fundingNow: s.totalFundingFee ?? row.fundingNow,
        investment: s.investment,
        avgPrice:
          s.price === null ? row.avgPrice : row.avgPrice === null ? s.price : (row.avgPrice + s.price) / 2,
      },
      closed: null,
    };
  }
  // New day: carry yesterday's closing values in as today's start so nothing is lost between snapshots.
  const start = {
    grids: row ? row.gridsNow : (s.completedGrids ?? 0),
    profit: row ? row.gridProfitNow : (s.gridProfit ?? 0),
    funding: row ? row.fundingNow : (s.totalFundingFee ?? 0),
  };
  const partial = !row && s.ts - dayStartTs > partialToleranceMs;
  return {
    row: {
      botId: s.botId,
      day,
      boundary,
      gridsStart: start.grids,
      gridsNow: s.completedGrids ?? start.grids,
      gridProfitStart: start.profit,
      gridProfitNow: s.gridProfit ?? start.profit,
      fundingStart: start.funding,
      fundingNow: s.totalFundingFee ?? start.funding,
      investment: s.investment,
      pausedMinutes: 0,
      avgPrice: s.price,
      partial,
    },
    closed: row,
  };
}

export const gridsToday = (r: DailyStatsRow) => r.gridsNow - r.gridsStart;
export const profitToday = (r: DailyStatsRow) => r.gridProfitNow - r.gridProfitStart;
export const fundingToday = (r: DailyStatsRow) => r.fundingNow - r.fundingStart;

export type AvgRange = 'since_start' | '7d' | '30d';

export interface AvgInputs {
  now: number;
  botStart: number;
  /** Lifetime totals from Pionex (used for since_start). */
  lifetimeGrids: number | null;
  lifetimeProfit: number | null;
  rows: DailyStatsRow[];
  /** Paused time in ms within the range, when "count only active time" is on. */
  pausedMs: number;
  excludePaused: boolean;
}

/** Days as a decimal so the current partial day is weighted fairly. */
export function daysRunning(now: number, start: number, pausedMs = 0): number {
  return Math.max(0, now - start - pausedMs) / 86_400_000;
}

export interface Averages {
  avgDailyGrids: number | null;
  avgDailyProfit: number | null;
  days: number;
  mode: 'all_time' | 'active_time';
  /** True when local history doesn't cover the range. */
  partialHistory: boolean;
}

export function averages(range: AvgRange, i: AvgInputs): Averages {
  const mode = i.excludePaused ? 'active_time' : 'all_time';
  const paused = i.excludePaused ? i.pausedMs : 0;
  if (range === 'since_start') {
    const days = daysRunning(i.now, i.botStart, paused);
    return {
      avgDailyGrids: i.lifetimeGrids === null || days <= 0 ? null : i.lifetimeGrids / days,
      avgDailyProfit: i.lifetimeProfit === null || days <= 0 ? null : i.lifetimeProfit / days,
      days,
      mode,
      partialHistory: false,
    };
  }
  const span = range === '7d' ? 7 : 30;
  const from = Math.max(i.botStart, i.now - span * 86_400_000);
  const rows = i.rows.slice(-span);
  const days = daysRunning(i.now, from, paused);
  const grids = rows.reduce((a, r) => a + gridsToday(r), 0);
  const profit = rows.reduce((a, r) => a + profitToday(r), 0);
  const covered = rows.length >= Math.min(span, Math.ceil(daysRunning(i.now, i.botStart)));
  return {
    avgDailyGrids: days > 0 ? grids / days : null,
    avgDailyProfit: days > 0 ? profit / days : null,
    days,
    mode,
    partialHistory: !covered || rows.some((r) => r.partial),
  };
}

/** Average daily earning in base-token units, converting each day at that day's average price. */
export function avgDailyEarningInBase(rows: DailyStatsRow[], days: number): number | null {
  if (days <= 0) return null;
  let total = 0;
  for (const r of rows) {
    if (r.avgPrice === null || r.avgPrice <= 0) return null;
    total += profitToday(r) / r.avgPrice;
  }
  return total / days;
}

export interface Reconciliation {
  appValue: number;
  pionexValue: number;
  diff: number;
  matches: boolean;
}

/** Diagnostics: snapshot-derived count vs Pionex's lifetime count. */
export function reconcile(appValue: number, pionexValue: number, tolerance = 0): Reconciliation {
  const diff = appValue - pionexValue;
  return { appValue, pionexValue, diff, matches: Math.abs(diff) <= tolerance };
}
