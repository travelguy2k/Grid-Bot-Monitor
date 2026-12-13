import { pausePayoff, type CostLot, type GridParams, type PausePayoff } from '@gridwatch/core';

/**
 * One pause from start to resume, kept on this device (localStorage) to answer "did pausing pay off?".
 * Grid crossings are only seen while the app is open, so `watchedMs` says how much of the pause it saw.
 */
export interface PauseEpisode {
  id: string;
  botId: string;
  symbol: string;
  pausedAt: number;
  pausePrice: number;
  pauseLine: number;
  /** The pause price is a guess: the app first saw the bot already paused. */
  approx: boolean;
  /** Upward grid line crossings seen while paused (a running bot completes a grid on each). */
  upCrossings: number;
  watchedMs: number;
  /** One grid's profit in USDT at the time, for showing grids as dollars. */
  perGridUsd: number | null;
  resumedAt: number | null;
  resumePrice: number | null;
  payoff: PausePayoff | null;
}

const KEY = 'gw.pauseHistory.v1';
const MAX = 300;

function load(): PauseEpisode[] {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as PauseEpisode[]) : [];
  } catch {
    return [];
  }
}

export class PauseHistory {
  list: PauseEpisode[] = load();
  private lastSeen = new Map<string, number>();

  private save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.list.slice(0, MAX)));
    } catch {
      // Storage full: history just stops growing.
    }
  }

  open(botId: string): PauseEpisode | undefined {
    return this.list.find((e) => e.botId === botId && e.resumedAt === null);
  }

  start(e: Omit<PauseEpisode, 'id' | 'upCrossings' | 'watchedMs' | 'resumedAt' | 'resumePrice' | 'payoff'>): void {
    if (this.open(e.botId)) return;
    this.list.unshift({
      ...e,
      id: `${e.botId}-${e.pausedAt}`,
      upCrossings: 0,
      watchedMs: 0,
      resumedAt: null,
      resumePrice: null,
      payoff: null,
    });
    this.save();
  }

  /** Called on every live price while the bot is paused. */
  watch(botId: string, ts: number, upLines: number): void {
    const e = this.open(botId);
    if (!e) return;
    const prev = this.lastSeen.get(botId);
    this.lastSeen.set(botId, ts);
    // Gaps over a minute mean the app was closed or asleep: that time wasn't watched.
    if (prev !== undefined && ts - prev > 0 && ts - prev < 60_000) e.watchedMs += ts - prev;
    if (upLines > 0) {
      e.upCrossings += upLines;
      this.save();
    }
  }

  finish(botId: string, g: GridParams, price: number, lots: CostLot[], ts: number): PauseEpisode | null {
    const e = this.open(botId);
    if (!e) return null;
    e.resumedAt = ts;
    e.resumePrice = price;
    e.payoff = pausePayoff(g, e.pauseLine, price, lots, e.upCrossings);
    this.lastSeen.delete(botId);
    this.save();
    return e;
  }

  /** The bot was cancelled or its grid changed: the pause can't be scored. */
  drop(botId: string): void {
    const n = this.list.length;
    this.list = this.list.filter((e) => !(e.botId === botId && e.resumedAt === null));
    if (this.list.length !== n) this.save();
  }
}
