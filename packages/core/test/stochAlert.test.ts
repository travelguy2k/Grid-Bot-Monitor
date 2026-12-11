import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STOCH_ALERT,
  EMPTY_STOCH_ALERT_STATE,
  checkStochAlert,
  describeStochAlert,
  type StochAlertRule,
} from '../src/index.js';

const rule: StochAlertRule = { ...DEFAULT_STOCH_ALERT, timeframes: ['15m'], overbought: 85, oversold: 15 };

describe('Stoch RSI alerts', () => {
  it('first reading is only a baseline; entering overbought alerts once', () => {
    let s = EMPTY_STOCH_ALERT_STATE;
    let r = checkStochAlert(rule, { '15m': { k: 90, openTime: 1 } }, s);
    expect(r.events).toHaveLength(0); // already OB when we started watching
    s = r.state;
    r = checkStochAlert(rule, { '15m': { k: 50, openTime: 2 } }, s);
    expect(r.events).toHaveLength(0);
    r = checkStochAlert(rule, { '15m': { k: 86, openTime: 3 } }, r.state);
    expect(r.events).toEqual([{ zone: 'ob', timeframes: ['15m'], values: { '15m': 86 } }]);
    // Still overbought next candle: no repeat.
    r = checkStochAlert(rule, { '15m': { k: 92, openTime: 4 } }, r.state);
    expect(r.events).toHaveLength(0);
  });

  it('uses the chosen level: 82 is not overbought at 85', () => {
    let r = checkStochAlert(rule, { '15m': { k: 50, openTime: 1 } }, EMPTY_STOCH_ALERT_STATE);
    r = checkStochAlert(rule, { '15m': { k: 82, openTime: 2 } }, r.state);
    expect(r.events).toHaveLength(0);
  });

  it('the same candle seen twice does not alert twice', () => {
    let r = checkStochAlert(rule, { '15m': { k: 50, openTime: 1 } }, EMPTY_STOCH_ALERT_STATE);
    r = checkStochAlert(rule, { '15m': { k: 10, openTime: 2 } }, r.state);
    expect(r.events[0]!.zone).toBe('os');
    r = checkStochAlert(rule, { '15m': { k: 10, openTime: 2 } }, r.state);
    expect(r.events).toHaveLength(0);
  });

  it('requireAll: alerts when the last timeframe joins the others', () => {
    const all: StochAlertRule = { ...rule, timeframes: ['5m', '15m'], requireAll: true };
    let r = checkStochAlert(
      all,
      { '5m': { k: 50, openTime: 1 }, '15m': { k: 50, openTime: 1 } },
      EMPTY_STOCH_ALERT_STATE,
    );
    r = checkStochAlert(all, { '5m': { k: 90, openTime: 2 }, '15m': { k: 70, openTime: 1 } }, r.state);
    expect(r.events).toHaveLength(0);
    r = checkStochAlert(all, { '5m': { k: 91, openTime: 3 }, '15m': { k: 88, openTime: 2 } }, r.state);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]!.zone).toBe('ob');
    expect(describeStochAlert('XRP', r.events[0]!).title).toBe('XRP Stoch RSI overbought (5m/15m)');
  });

  it('disabled rule never alerts', () => {
    const off = { ...rule, enabled: false };
    let r = checkStochAlert(off, { '15m': { k: 50, openTime: 1 } }, EMPTY_STOCH_ALERT_STATE);
    r = checkStochAlert(off, { '15m': { k: 95, openTime: 2 } }, r.state);
    expect(r.events).toHaveLength(0);
  });
});
