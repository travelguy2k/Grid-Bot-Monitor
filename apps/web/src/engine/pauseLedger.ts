import {
  lotsAfterResume,
  lotsWhileRunning,
  nearestLine,
  type CostLot,
  type GridParams,
  type PauseRef,
} from '@gridwatch/core';

/**
 * Per-bot memory for the paused counter, kept on this device only (localStorage):
 * where the bot was paused, and coins bought all at once by a resume after a drop.
 * Reset when the bot's grid changes.
 */
export interface PauseRecord {
  gridKey: string;
  ref: PauseRef | null;
  lots: CostLot[];
  /** Seen running at least once: a pause seen after that is a real pause, not a guess. */
  sawRunning: boolean;
}

const KEY = 'gw.pauseLedger.v1';

const gridKeyOf = (g: GridParams) => `${g.lower}|${g.upper}|${g.rows}|${g.mode}`;

function loadAll(): Record<string, PauseRecord> {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Record<string, PauseRecord>) : {};
  } catch {
    return {};
  }
}

export class PauseLedger {
  private all = loadAll();

  private save(): void {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.all));
    } catch {
      // Storage full or blocked: the counter just starts fresh next time.
    }
  }

  private rec(botId: string, g: GridParams): PauseRecord {
    const key = gridKeyOf(g);
    let r = this.all[botId];
    if (!r || r.gridKey !== key) {
      r = { gridKey: key, ref: null, lots: [], sawRunning: false };
      this.all[botId] = r;
    }
    return r;
  }

  get(botId: string): PauseRecord | null {
    return this.all[botId] ?? null;
  }

  /** The app paused the bot itself: the confirmed price is the reference. */
  paused(botId: string, g: GridParams, price: number, ts: number): PauseRecord {
    const r = this.rec(botId, g);
    r.ref = { price, line: nearestLine(g, price), ts, approx: false };
    this.save();
    return r;
  }

  /** Called on every status poll with the live price. */
  observe(botId: string, g: GridParams, status: string, price: number | null, ts: number): PauseRecord {
    const r = this.rec(botId, g);
    const before = JSON.stringify(r);
    if (price !== null && price > 0) {
      if (status === 'paused') {
        if (!r.ref) r.ref = { price, line: nearestLine(g, price), ts, approx: !r.sawRunning };
      } else if (status === 'running') {
        if (r.ref) {
          r.lots = lotsAfterResume(g, r.ref.line, price, r.lots);
          r.ref = null;
        }
        r.lots = lotsWhileRunning(g, price, r.lots);
        r.sawRunning = true;
      } else if (status === 'canceled') {
        r.ref = null;
        r.lots = [];
      }
    }
    if (JSON.stringify(r) !== before) this.save();
    return r;
  }
}
