import type { StochCondition, StochTriggerConfig, Timeframe } from '../types/index.js';

type Tf = Exclude<Timeframe, '1m'>;

export interface StochObservation {
  timeframe: Tf;
  k: number;
  d: number;
  /** Candle open time the reading belongs to. */
  openTime: number;
  /** True when this reading is from a closed candle. */
  closed: boolean;
}

export interface Levels {
  overbought: number;
  oversold: number;
}

/** Pre-select the natural condition from the 5-minute move at pause. */
export function smartDefaultCondition(move5mPct: number): StochCondition {
  return move5mPct >= 0 ? { kind: 'k_cross_down_out_of_ob' } : { kind: 'k_cross_up_out_of_os' };
}

export function describeCondition(c: StochCondition): string {
  switch (c.kind) {
    case 'k_cross_up_out_of_os':
      return `Stoch RSI ▲ out of OS${c.level !== undefined ? ` (${c.level})` : ''}`;
    case 'k_cross_down_out_of_ob':
      return `Stoch RSI ▼ out of OB${c.level !== undefined ? ` (${c.level})` : ''}`;
    case 'kd_bull_cross_in_os':
      return `Stoch RSI bullish cross in OS${c.level !== undefined ? ` (${c.level})` : ''}`;
    case 'kd_bear_cross_in_ob':
      return `Stoch RSI bearish cross in OB${c.level !== undefined ? ` (${c.level})` : ''}`;
    case 'k_level':
      return `Stoch RSI %K ${c.op} ${c.level}`;
  }
}

/** Is a level-type condition true for one reading? (Transition conditions need two readings.) */
function levelTrue(c: StochCondition, k: number): boolean {
  if (c.kind !== 'k_level') return false;
  return c.op === '>=' ? k >= c.level : k <= c.level;
}

function transition(c: StochCondition, prev: StochObservation, cur: StochObservation, lv: Levels): boolean {
  switch (c.kind) {
    case 'k_cross_up_out_of_os': {
      const os = c.level ?? lv.oversold;
      return prev.k <= os && cur.k > os;
    }
    case 'k_cross_down_out_of_ob': {
      const ob = c.level ?? lv.overbought;
      return prev.k >= ob && cur.k < ob;
    }
    case 'kd_bull_cross_in_os':
      return prev.k <= prev.d && cur.k > cur.d && Math.min(prev.k, cur.k) <= (c.level ?? lv.oversold);
    case 'kd_bear_cross_in_ob':
      return prev.k >= prev.d && cur.k < cur.d && Math.max(prev.k, cur.k) >= (c.level ?? lv.overbought);
    case 'k_level':
      return false;
  }
}

export type ArmState = 'waiting_for_setup' | 'armed' | 'fired';

/**
 * Evaluates a Stoch RSI resume condition across 1–3 timeframes.
 *
 * Arming rule: a condition fires only on a transition observed after arming. A level condition
 * that is already true at arming waits until it becomes false, then true again.
 * Multi-timeframe: a timeframe counts as "met" from the evaluation where its condition fired until
 * that timeframe's next evaluation, so N of M must be met at the same moment.
 */
export class StochConditionTracker {
  private prev = new Map<Tf, StochObservation>();
  private met = new Map<Tf, boolean>();
  private levelBlocked = new Map<Tf, boolean>();
  private state: ArmState = 'armed';
  private lastFire: { timeframes: Tf[]; values: Record<string, { k: number; d: number }> } | null = null;

  constructor(
    private readonly cfg: StochTriggerConfig,
    private readonly levels: Levels,
  ) {}

  get armState(): ArmState {
    return this.state;
  }

  get firedWith() {
    return this.lastFire;
  }

  /** Feed a reading. With evaluate=candle_close, readings from forming candles are ignored. */
  observe(o: StochObservation): boolean {
    if (!this.cfg.timeframes.includes(o.timeframe)) return false;
    if (this.cfg.evaluate === 'candle_close' && !o.closed) return false;
    if (this.state === 'fired') return true;

    const prev = this.prev.get(o.timeframe);
    // In live mode many readings share one candle; compare with the reading from the previous candle.
    const comparable =
      prev && (this.cfg.evaluate === 'live' ? prev.openTime < o.openTime || prev.closed : true);
    let fired = false;

    if (this.cfg.condition.kind === 'k_level') {
      const now = levelTrue(this.cfg.condition, o.k);
      if (!prev) {
        // First reading after arming: if already true, wait for a reset.
        this.levelBlocked.set(o.timeframe, now);
      } else if (this.levelBlocked.get(o.timeframe)) {
        if (!now) this.levelBlocked.set(o.timeframe, false);
      } else {
        fired = now;
      }
    } else if (prev && comparable) {
      fired = transition(this.cfg.condition, prev, o, this.levels);
    }

    if (!prev || comparable || this.cfg.condition.kind === 'k_level') this.prev.set(o.timeframe, o);
    this.met.set(o.timeframe, fired);

    const anyBlocked = [...this.levelBlocked.values()].some(Boolean);
    this.state = anyBlocked && this.cfg.condition.kind === 'k_level' ? 'waiting_for_setup' : 'armed';

    const metTfs = this.cfg.timeframes.filter((tf) => this.met.get(tf));
    if (metTfs.length >= Math.min(this.cfg.required, this.cfg.timeframes.length)) {
      this.state = 'fired';
      const values: Record<string, { k: number; d: number }> = {};
      for (const tf of metTfs) {
        const p = this.prev.get(tf);
        if (p) values[tf] = { k: p.k, d: p.d };
      }
      this.lastFire = { timeframes: metTfs, values };
      return true;
    }
    return false;
  }

  /** Whether the condition is currently met (for AND-combinations). */
  get satisfied(): boolean {
    return this.state === 'fired';
  }
}
