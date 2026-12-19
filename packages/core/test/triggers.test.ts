import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QUICK_PAUSE,
  PriceTriggerWatcher,
  QuickPauseError,
  StochConditionTracker,
  TriggerValidationError,
  backInRangePreset,
  crossedDuringGap,
  describeCondition,
  describeLevels,
  distancePct,
  evaluatePlan,
  priceExecutorFor,
  quickPauseDefaultFor,
  quickPauseLevels,
  smartDefaultCondition,
  summarizePlan,
  validatePriceTrigger,
  type ResumePlan,
} from '../src/index.js';

describe('Quick Pause offsets', () => {
  it('absolute, Either', () => {
    const l = quickPauseLevels(2.45, { kind: 'abs', value: 0.04 }, 'either', 4);
    expect(l).toMatchObject({ up: 2.49, down: 2.41 });
    expect(describeLevels(2.45, l, 4)).toBe('Paused at 2.4500 → resumes at ≥ 2.4900 or ≤ 2.4100');
  });

  it('percent, Down only, rounded to tick', () => {
    const l = quickPauseLevels(96_543.2, { kind: 'pct', value: 1.2 }, 'down', 1);
    expect(l.up).toBeNull();
    expect(l.down).toBe(95384.7);
  });

  it('Up only', () => {
    expect(quickPauseLevels(100, { kind: 'pct', value: 2 }, 'up', 2)).toMatchObject({ up: 102, down: null });
  });

  it('validation', () => {
    expect(() => quickPauseLevels(2.45, { kind: 'abs', value: 0 }, 'either', 4)).toThrow(QuickPauseError);
    expect(() => quickPauseLevels(2.45, { kind: 'abs', value: 0.00001 }, 'either', 4)).toThrow(/decimal/);
    expect(() => quickPauseLevels(2.45, { kind: 'pct', value: 60 }, 'either', 4)).toThrow(/50%/);
    expect(() => quickPauseLevels(0, { kind: 'pct', value: 1 }, 'either', 4)).toThrow();
  });

  it('warns when a level lands outside the grid range', () => {
    const l = quickPauseLevels(2.58, { kind: 'abs', value: 0.04 }, 'either', 4, {
      upper: 2.6,
      lower: 2.3,
      rows: 20,
      mode: 'arithmetic',
    });
    expect(l.warnings).toContain('The up level is above the grid range.');
  });

  // Grid 2.00–3.00 in 10 rows: lines every 0.10.
  const grid = { lower: 2, upper: 3, rows: 10, mode: 'arithmetic' as const };

  it('grids: Next line (1) is just past the buy/sell line each way from current grid', () => {
    // At 2.43, nearest/current grid line is 2.40 -> 1 grid up is 2.50 (trigger 2.505), 1 grid down is 2.30 (trigger 2.295).
    const l = quickPauseLevels(2.43, { kind: 'grids', value: 1 }, 'either', 4, grid);
    expect(l).toMatchObject({ up: 2.505, down: 2.295, upLine: 2.5, downLine: 2.3 });
  });

  it('grids: counts full grids from the current line in both directions', () => {
    const l = quickPauseLevels(2.5, { kind: 'grids', value: 2 }, 'either', 4, grid);
    expect(l).toMatchObject({ up: 2.705, down: 2.295, upLine: 2.7, downLine: 2.3 });
  });

  it('grids: 5 up only, rounded away from the line', () => {
    const l = quickPauseLevels(2.43, { kind: 'grids', value: 5 }, 'up', 2, grid);
    expect(l.up).toBe(2.91);
    expect(l.down).toBeNull();
  });

  it('grids: going down is always strictly below the rounded grid line, even on tight grids', () => {
    const tight = { lower: 10, upper: 20, rows: 300, mode: 'geometric' as const };
    for (const ref of [12.345, 14.567, 17.891]) {
      const l = quickPauseLevels(ref, { kind: 'grids', value: 5 }, 'either', 2, tight);
      const upShown = Number(l.upLine!.toFixed(2));
      const downShown = Number(l.downLine!.toFixed(2));
      expect(l.up!).toBeGreaterThan(upShown);
      expect(l.down!).toBeLessThan(downShown);
    }
  });

  it('grids: drops a side with too few lines and refuses when none is left', () => {
    const l = quickPauseLevels(2.83, { kind: 'grids', value: 5 }, 'either', 4, grid);
    expect(l.up).toBeNull();
    expect(l.down).toBe(2.295);
    expect(l.warnings[0]).toMatch(/above the price/);
    expect(() => quickPauseLevels(2.83, { kind: 'grids', value: 5 }, 'up', 4, grid)).toThrow(QuickPauseError);
    expect(() => quickPauseLevels(2.43, { kind: 'grids', value: 2 }, 'up', 4)).toThrow(/grid/);
    expect(() => quickPauseLevels(2.43, { kind: 'grids', value: 1.5 }, 'up', 4, grid)).toThrow(/whole/);
  });

  it('per-symbol defaults fall back to global', () => {
    const d = {
      ...DEFAULT_QUICK_PAUSE,
      perSymbol: {
        XRP_USDT: { offset: { kind: 'abs' as const, value: 0.04 }, direction: 'either' as const },
      },
    };
    expect(quickPauseDefaultFor('XRP_USDT_PERP', d).offset).toEqual({ kind: 'abs', value: 0.04 });
    expect(quickPauseDefaultFor('BTC_USDT_PERP', d)).toBe(d.global);
  });
});

describe('price triggers', () => {
  it('wrong-side levels are blocked', () => {
    expect(() => validatePriceTrigger(2.4, null, 2.45)).toThrow(TriggerValidationError);
    expect(() => validatePriceTrigger(null, 2.5, 2.45)).toThrow(TriggerValidationError);
    expect(() => validatePriceTrigger(null, null, 2.45)).toThrow();
    expect(() => validatePriceTrigger(2.5, 2.4, 2.45)).not.toThrow();
  });

  it('back-in-range preset', () => {
    const g = { upper: 2.6, lower: 2.3, rows: 20, mode: 'arithmetic' as const };
    expect(backInRangePreset(g, 2.2)).toEqual({ up: 2.3, down: null });
    expect(backInRangePreset(g, 2.7)).toEqual({ up: null, down: 2.6 });
    expect(() => backInRangePreset(g, 2.4)).toThrow();
    expect(distancePct(2.49, 2.45)).toBeCloseTo(1.633, 2);
  });

  it('anti-wick hold: a wick does not fire, holding past the level does', () => {
    const w = new PriceTriggerWatcher(2.5, null, { mode: 'hold', ms: 30_000 });
    expect(w.onPrice(2.51, 0)).toBeNull();
    expect(w.onPrice(2.49, 10_000)).toBeNull(); // wick back
    expect(w.onPrice(2.51, 20_000)).toBeNull();
    expect(w.holdRemainingMs(35_000)).toBe(15_000);
    expect(w.onPrice(2.52, 50_000)).toBe('up');
  });

  it('candle-close mode uses only closed 1m candles', () => {
    const w = new PriceTriggerWatcher(null, 2.4, { mode: 'candle_close_1m' });
    expect(w.onPrice(2.39, 0)).toBeNull();
    expect(
      w.onCandleClose({
        openTime: 0,
        open: 2.41,
        high: 2.42,
        low: 2.38,
        close: 2.41,
        volume: 1,
        closed: true,
      }),
    ).toBeNull();
    expect(
      w.onCandleClose({
        openTime: 60_000,
        open: 2.41,
        high: 2.41,
        low: 2.38,
        close: 2.395,
        volume: 1,
        closed: true,
      }),
    ).toBe('down');
  });

  it('satisfied latch clears when price goes back past the level', () => {
    const w = new PriceTriggerWatcher(2.5, null, { mode: 'none' });
    w.onPrice(2.51, 0);
    expect(w.satisfied).toBe(true);
    w.onPrice(2.49, 1);
    expect(w.satisfied).toBe(false);
  });

  it('detects a level crossed while unwatched', () => {
    const c = (low: number, high: number) => ({
      openTime: 0,
      open: 2.45,
      high,
      low,
      close: 2.45,
      volume: 1,
      closed: true,
    });
    expect(crossedDuringGap(2.5, 2.4, [c(2.42, 2.47), c(2.41, 2.51)])).toBe('up');
    expect(crossedDuringGap(2.5, 2.4, [c(2.42, 2.47)])).toBeNull();
  });
});

describe('Stoch RSI resume conditions', () => {
  const lv = { overbought: 80, oversold: 20 };
  const obs = (tf: '5m' | '15m' | '1h', k: number, t: number, d = 50, closed = true) => ({
    timeframe: tf,
    k,
    d,
    openTime: t,
    closed,
  });

  it('crosses up out of oversold', () => {
    const t = new StochConditionTracker(
      {
        timeframes: ['5m'],
        required: 1,
        condition: { kind: 'k_cross_up_out_of_os' },
        evaluate: 'candle_close',
      },
      lv,
    );
    expect(t.observe(obs('5m', 15, 0))).toBe(false);
    expect(t.observe(obs('5m', 18, 1))).toBe(false);
    expect(t.observe(obs('5m', 23.4, 2))).toBe(true);
    expect(t.firedWith!.values['5m']!.k).toBe(23.4);
  });

  it('crosses down out of overbought', () => {
    const t = new StochConditionTracker(
      {
        timeframes: ['15m'],
        required: 1,
        condition: { kind: 'k_cross_down_out_of_ob' },
        evaluate: 'candle_close',
      },
      lv,
    );
    t.observe(obs('15m', 85, 0));
    expect(t.observe(obs('15m', 78, 1))).toBe(true);
  });

  it('custom overbought line (90): 85 → 78 does not count, 92 → 88 does', () => {
    const t = new StochConditionTracker(
      {
        timeframes: ['15m'],
        required: 1,
        condition: { kind: 'k_cross_down_out_of_ob', level: 90 },
        evaluate: 'candle_close',
      },
      lv,
    );
    t.observe(obs('15m', 85, 0));
    expect(t.observe(obs('15m', 78, 1))).toBe(false);
    t.observe(obs('15m', 92, 2));
    expect(t.observe(obs('15m', 88, 3))).toBe(true);
    expect(describeCondition({ kind: 'k_cross_down_out_of_ob', level: 90 })).toBe(
      'Stoch RSI ▼ out of OB (90)',
    );
  });

  it('bullish %K/%D cross in oversold and bearish in overbought', () => {
    const bull = new StochConditionTracker(
      {
        timeframes: ['5m'],
        required: 1,
        condition: { kind: 'kd_bull_cross_in_os' },
        evaluate: 'candle_close',
      },
      lv,
    );
    bull.observe(obs('5m', 10, 0, 12));
    expect(bull.observe(obs('5m', 14, 1, 12))).toBe(true);
    const bear = new StochConditionTracker(
      {
        timeframes: ['5m'],
        required: 1,
        condition: { kind: 'kd_bear_cross_in_ob' },
        evaluate: 'candle_close',
      },
      lv,
    );
    bear.observe(obs('5m', 50, 0, 40));
    expect(bear.observe(obs('5m', 35, 1, 40))).toBe(false); // not in OB
  });

  it('arming rule: a level already true waits for false → true', () => {
    const t = new StochConditionTracker(
      {
        timeframes: ['5m'],
        required: 1,
        condition: { kind: 'k_level', op: '<=', level: 20 },
        evaluate: 'candle_close',
      },
      lv,
    );
    expect(t.observe(obs('5m', 10, 0))).toBe(false);
    expect(t.armState).toBe('waiting_for_setup');
    expect(t.observe(obs('5m', 12, 1))).toBe(false);
    expect(t.observe(obs('5m', 30, 2))).toBe(false);
    expect(t.armState).toBe('armed');
    expect(t.observe(obs('5m', 19, 3))).toBe(true);
  });

  it('candle-close mode ignores forming candles', () => {
    const t = new StochConditionTracker(
      {
        timeframes: ['5m'],
        required: 1,
        condition: { kind: 'k_cross_up_out_of_os' },
        evaluate: 'candle_close',
      },
      lv,
    );
    t.observe(obs('5m', 15, 0));
    expect(t.observe(obs('5m', 30, 1, 50, false))).toBe(false);
  });

  it('live mode compares with the previous candle, not earlier ticks of the same candle', () => {
    const t = new StochConditionTracker(
      { timeframes: ['5m'], required: 1, condition: { kind: 'k_cross_up_out_of_os' }, evaluate: 'live' },
      lv,
    );
    t.observe(obs('5m', 15, 0, 50, true));
    expect(t.observe(obs('5m', 25, 1, 50, false))).toBe(true);
  });

  it('multi-timeframe 2 of 3 must be met at the same evaluation', () => {
    const t = new StochConditionTracker(
      {
        timeframes: ['5m', '15m', '1h'],
        required: 2,
        condition: { kind: 'k_cross_up_out_of_os' },
        evaluate: 'candle_close',
      },
      lv,
    );
    t.observe(obs('5m', 15, 0));
    t.observe(obs('15m', 15, 0));
    expect(t.observe(obs('5m', 25, 1))).toBe(false); // only 1 of 3
    expect(t.observe(obs('5m', 30, 2))).toBe(false); // 5m no longer "just crossed"
    t.observe(obs('5m', 15, 3));
    expect(t.observe(obs('5m', 25, 4))).toBe(false);
    expect(t.observe(obs('15m', 25, 1))).toBe(true); // 5m met at its latest evaluation + 15m now
  });

  it('3 of 3', () => {
    const t = new StochConditionTracker(
      {
        timeframes: ['5m', '15m', '1h'],
        required: 3,
        condition: { kind: 'k_level', op: '>=', level: 80 },
        evaluate: 'candle_close',
      },
      lv,
    );
    for (const tf of ['5m', '15m', '1h'] as const) t.observe(obs(tf, 50, 0));
    t.observe(obs('5m', 85, 1));
    t.observe(obs('15m', 85, 1));
    expect(t.observe(obs('1h', 85, 1))).toBe(true);
  });

  it('smart default from the move at pause', () => {
    expect(smartDefaultCondition(2.3)).toEqual({ kind: 'k_cross_down_out_of_ob' });
    expect(smartDefaultCondition(-1.1)).toEqual({ kind: 'k_cross_up_out_of_os' });
  });

  it('combined %K extremes (e.g. <= 5 or >= 95) fires on either extreme and honors arming reset', () => {
    const low = new StochConditionTracker(
      {
        timeframes: ['5m'],
        required: 1,
        condition: { kind: 'k_extreme', low: 5, high: 95 },
        evaluate: 'candle_close',
      },
      lv,
    );
    // Already at extreme on first reading -> waits for reset into middle before arming.
    expect(low.observe(obs('5m', 3, 0))).toBe(false);
    expect(low.armState).toBe('waiting_for_setup');
    expect(low.observe(obs('5m', 50, 1))).toBe(false);
    expect(low.armState).toBe('armed');
    expect(low.observe(obs('5m', 96, 2))).toBe(true);

    const lowHit = new StochConditionTracker(
      {
        timeframes: ['5m'],
        required: 1,
        condition: { kind: 'k_extreme', low: 5, high: 95 },
        evaluate: 'candle_close',
      },
      lv,
    );
    expect(lowHit.observe(obs('5m', 40, 0))).toBe(false);
    expect(lowHit.observe(obs('5m', 4, 1))).toBe(true);
    expect(describeCondition({ kind: 'k_extreme', low: 5, high: 95 })).toBe('Stoch RSI %K ≤ 5 or ≥ 95');
  });

  it('combined early turn (%K/%D cross in either extreme)', () => {
    const tUp = new StochConditionTracker(
      {
        timeframes: ['5m'],
        required: 1,
        condition: { kind: 'kd_cross_in_extreme', low: 15, high: 85 },
        evaluate: 'candle_close',
      },
      lv,
    );
    tUp.observe(obs('5m', 10, 0, 12));
    expect(tUp.observe(obs('5m', 14, 1, 12))).toBe(true);

    const tDown = new StochConditionTracker(
      {
        timeframes: ['5m'],
        required: 1,
        condition: { kind: 'kd_cross_in_extreme', low: 15, high: 85 },
        evaluate: 'candle_close',
      },
      lv,
    );
    tDown.observe(obs('5m', 90, 0, 88));
    expect(tDown.observe(obs('5m', 86, 1, 88))).toBe(true);
    expect(describeCondition({ kind: 'kd_cross_in_extreme', low: 15, high: 85 })).toBe(
      'Stoch RSI early turn (15/85)',
    );
  });

  it('combined turn out of either extreme', () => {
    const t = new StochConditionTracker(
      {
        timeframes: ['15m'],
        required: 1,
        condition: { kind: 'k_cross_out_of_extreme', low: 10, high: 90 },
        evaluate: 'candle_close',
      },
      lv,
    );
    t.observe(obs('15m', 92, 0));
    expect(t.observe(obs('15m', 88, 1))).toBe(true);
    expect(describeCondition({ kind: 'k_cross_out_of_extreme', low: 10, high: 90 })).toBe(
      'Stoch RSI ▲/▼ out of 10/90',
    );
  });
});

describe('resume plan scheduler', () => {
  const base: ResumePlan = {
    id: 'p',
    botId: 'b',
    symbol: 'XRP_USDT_PERP',
    createdAt: 0,
    reference: { price: 2.45, confirmedAt: 0 },
    price: { up: 2.49, down: 2.41, executor: 'device', antiWick: { mode: 'none' } },
    combine: 'price_only',
    minPauseMs: 0,
    askFirst: false,
    source: 'quick_pause',
  };
  const inputs = {
    now: 10_000,
    pausedAt: 0,
    priceSatisfied: false,
    stochSatisfied: false,
    lastWatchedAt: 10_000,
    crossedWhileUnwatched: false,
  };

  it('price only', () => {
    expect(evaluatePlan(base, inputs).action).toBe('wait');
    expect(evaluatePlan(base, { ...inputs, priceSatisfied: true })).toEqual({
      action: 'resume',
      reason: 'price level reached',
    });
  });

  it('ask first', () => {
    expect(evaluatePlan({ ...base, askFirst: true }, { ...inputs, priceSatisfied: true }).action).toBe('ask');
  });

  it('Stoch AND price needs both at once; OR needs either', () => {
    const plan = {
      ...base,
      combine: 'stoch_and_price' as const,
      stoch: {
        timeframes: ['5m' as const],
        required: 1 as const,
        condition: { kind: 'k_cross_up_out_of_os' as const },
        evaluate: 'candle_close' as const,
      },
    };
    expect(evaluatePlan(plan, { ...inputs, priceSatisfied: true }).action).toBe('wait');
    expect(evaluatePlan(plan, { ...inputs, priceSatisfied: true, stochSatisfied: true }).action).toBe(
      'resume',
    );
    expect(
      evaluatePlan({ ...plan, combine: 'stoch_or_price' }, { ...inputs, stochSatisfied: true }).action,
    ).toBe('resume');
  });

  it('minimum pause time blocks Stoch RSI only', () => {
    const plan = {
      ...base,
      combine: 'stoch_or_price' as const,
      minPauseMs: 120_000,
      stoch: {
        timeframes: ['5m' as const],
        required: 1 as const,
        condition: { kind: 'k_cross_up_out_of_os' as const },
        evaluate: 'candle_close' as const,
      },
    };
    expect(evaluatePlan(plan, { ...inputs, stochSatisfied: true }).action).toBe('wait');
    expect(evaluatePlan(plan, { ...inputs, priceSatisfied: true }).action).toBe('resume');
    expect(
      evaluatePlan(plan, { ...inputs, now: 130_000, lastWatchedAt: 130_000, stochSatisfied: true }).action,
    ).toBe('resume');
  });

  it('timer: whichever first, and only after', () => {
    const wf = { ...base, timer: { at: 60_000, mode: 'whichever_first' as const } };
    expect(evaluatePlan(wf, { ...inputs, now: 61_000, lastWatchedAt: 61_000 })).toEqual({
      action: 'resume',
      reason: 'timer ended',
    });
    const oa = { ...base, timer: { at: 60_000, mode: 'only_after' as const } };
    expect(evaluatePlan(oa, { ...inputs, priceSatisfied: true }).action).toBe('wait');
    expect(
      evaluatePlan(oa, { ...inputs, now: 61_000, lastWatchedAt: 61_000, priceSatisfied: true }).action,
    ).toBe('resume');
  });

  it('missed while asleep: never resumes late without asking', () => {
    const wf = {
      ...base,
      price: undefined,
      combine: 'price_only' as const,
      timer: { at: 60_000, mode: 'whichever_first' as const },
    };
    const r = evaluatePlan(wf, { ...inputs, now: 3_600_000, lastWatchedAt: 30_000 });
    expect(r.action).toBe('notify_missed');
    const r2 = evaluatePlan(base, {
      ...inputs,
      now: 3_600_000,
      lastWatchedAt: 30_000,
      crossedWhileUnwatched: true,
      priceSatisfied: true,
    });
    expect(r2.action).toBe('notify_missed');
  });

  it('max wait outcomes', () => {
    for (const outcome of ['notify', 'resume', 'stay_paused'] as const) {
      const plan = { ...base, maxWait: { ms: 3_600_000, outcome } };
      expect(evaluatePlan(plan, { ...inputs, now: 3_700_000, lastWatchedAt: 3_700_000 })).toEqual({
        action: 'max_wait',
        outcome,
      });
    }
  });

  it('chooses Pionex-side execution only for what Pionex can do', () => {
    expect(priceExecutorFor(base)).toBe('pionex');
    expect(priceExecutorFor({ ...base, askFirst: true })).toBe('device');
    expect(
      priceExecutorFor({ ...base, price: { ...base.price!, antiWick: { mode: 'hold', ms: 30_000 } } }),
    ).toBe('device');
    expect(priceExecutorFor({ ...base, combine: 'stoch_and_price' })).toBe('device');
    expect(priceExecutorFor({ ...base, combine: 'stoch_or_price' })).toBe('pionex');
  });

  it('summary line', () => {
    const plan = {
      ...base,
      combine: 'stoch_or_price' as const,
      price: { ...base.price!, down: null },
      stoch: {
        timeframes: ['5m' as const],
        required: 1 as const,
        condition: { kind: 'k_cross_up_out_of_os' as const },
        evaluate: 'candle_close' as const,
      },
    };
    expect(summarizePlan(plan, 4, 'Stoch RSI ▲ out of OS')).toBe(
      'Resume: 5m Stoch RSI ▲ out of OS or price ≥ 2.4900',
    );
  });
});
