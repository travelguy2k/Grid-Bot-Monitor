import { describe, expect, it } from 'vitest';
import {
  AlertDeduper,
  DecryptError,
  IdempotencyGuard,
  MIN_SAMPLES,
  NOT_A_PREDICTION,
  auditToCsv,
  diffSchedule,
  fromBase64,
  open,
  preEventTitle,
  reactionStats,
  scenarioFor,
  scenarioLines,
  scheduleAlerts,
  seal,
  toBase64,
  tzOffsetMs,
  utf8Decode,
  utf8Encode,
  type Candle,
  type EventAlertPrefs,
  type MarketEvent,
} from '../src/index.js';
import { nodeAead, testKdf } from './helpers.js';

describe('alert dedupe', () => {
  it('cooldown per type + symbol', () => {
    const d = new AlertDeduper();
    expect(d.shouldSend('sudden_move', 'XRP', 0)).toBe(true);
    expect(d.shouldSend('sudden_move', 'XRP', 10 * 60_000)).toBe(false);
    expect(d.shouldSend('sudden_move', 'BTC', 10 * 60_000)).toBe(true);
    expect(d.shouldSend('sudden_move', 'XRP', 15 * 60_000)).toBe(true);
    expect(d.shouldSend('drawdown', null, 0)).toBe(true);
    expect(d.shouldSend('drawdown', null, 29 * 60_000)).toBe(false);
  });
  it('Stoch RSI at most once per candle', () => {
    const d = new AlertDeduper();
    expect(d.shouldSendPerCandle('stoch_rsi', 'XRP', 300_000, '5m:enter_ob')).toBe(true);
    expect(d.shouldSendPerCandle('stoch_rsi', 'XRP', 300_000, '5m:enter_ob')).toBe(false);
    expect(d.shouldSendPerCandle('stoch_rsi', 'XRP', 600_000, '5m:enter_ob')).toBe(true);
  });
});

describe('idempotency', () => {
  it('in-flight dedupe and cooldown', async () => {
    let t = 0;
    const g = new IdempotencyGuard(() => t, 2000);
    let runs = 0;
    const fn = async () => ++runs;
    const [a, b] = await Promise.all([g.run('k', fn), g.run('k', fn)]);
    expect(a).toBe(1);
    expect(b).toBe(1);
    await expect(g.run('k', fn)).rejects.toThrow(/repeated tap/);
    t = 3000;
    expect(await g.run('k', fn)).toBe(2);
  });
});

describe('audit CSV', () => {
  it('escapes and neutralises formulas', () => {
    const csv = auditToCsv([
      {
        id: '1',
        ts: Date.UTC(2026, 11, 8),
        botId: 'b',
        symbol: 'XRP_USDT_PERP',
        action: 'quick_pause',
        priceAtAction: 2.45,
        detail: { offset: '0.04', note: 'a,"b"' },
        result: 'ok',
        pionexResponse: '=HYPERLINK("x")',
      },
    ]);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe('time_utc,bot_id,symbol,action,price,result,detail,pionex_response');
    expect(lines[1]).toContain('2026-12-08T00:00:00.000Z,b,XRP_USDT_PERP,quick_pause,2.45,ok,');
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")"`);
  });
});

describe('local storage encryption', () => {
  it('round-trips and rejects a wrong passphrase or swapped purpose', async () => {
    const pass = utf8Encode('correct horse');
    const env = await seal(nodeAead, testKdf, pass, 'profile-secret', 'my-api-secret ✓');
    expect(JSON.stringify(env)).not.toContain('my-api-secret');
    expect(await open(nodeAead, testKdf, pass, env, 'profile-secret')).toBe('my-api-secret ✓');
    await expect(open(nodeAead, testKdf, utf8Encode('wrong'), env, 'profile-secret')).rejects.toThrow(
      DecryptError,
    );
    await expect(open(nodeAead, testKdf, pass, { ...env, purpose: 'backup' }, 'backup')).rejects.toThrow(
      DecryptError,
    );
  });
  it('byte helpers', () => {
    const b = utf8Encode('héllo 🚀');
    expect(utf8Decode(b)).toBe('héllo 🚀');
    expect(Buffer.from(b).toString('base64')).toBe(toBase64(b));
    expect(fromBase64(toBase64(b))).toEqual(b);
  });
});

describe('event alerts', () => {
  const ev = (
    id: string,
    at: number,
    importance: MarketEvent['importance'] = 'high',
    extra: Partial<MarketEvent> = {},
  ): MarketEvent => ({
    id,
    name: 'US CPI (YoY)',
    typeKey: 'us_cpi_yoy',
    category: 'us_macro',
    region: 'US',
    at,
    importance,
    consensus: 2.9,
    previous: 3.0,
    actual: null,
    unit: '%',
    relatedSymbols: 'all_crypto',
    sourceUrl: 'https://www.bls.gov/',
    status: 'scheduled',
    ...extra,
  });
  const prefs: EventAlertPrefs = {
    leadMinutes: 5,
    secondLeadMinutes: 30,
    minImportance: 'high',
    categories: ['us_macro', 'central_bank'],
    quietHours: { startHour: 22, endHour: 7 },
    perEvent: {},
  };
  const nyOffset = (ts: number) => tzOffsetMs(ts, 'America/New_York');

  it('schedules lead-time alerts in absolute time, across DST', () => {
    const at = Date.UTC(2026, 2, 11, 12, 30); // 08:30 New York, just after DST starts
    const a = scheduleAlerts([ev('cpi', at)], prefs, 0, nyOffset);
    expect(a.map((x) => x.fireAt)).toEqual([at - 30 * 60_000, at - 5 * 60_000]);
  });

  it('quiet hours suppress all but high impact; importance filter', () => {
    const night = Date.UTC(2026, 11, 9, 4, 0); // 23:00 New York
    const p2 = { ...prefs, minImportance: 'medium' as const };
    expect(scheduleAlerts([ev('m', night, 'medium')], p2, 0, nyOffset)).toHaveLength(0);
    expect(scheduleAlerts([ev('h', night, 'high')], p2, 0, nyOffset)).toHaveLength(2);
    expect(scheduleAlerts([ev('l', night + 12 * 3_600_000, 'low')], prefs, 0, nyOffset)).toHaveLength(0);
  });

  it('reschedule and cancel produce a diff', () => {
    const at = Date.UTC(2026, 11, 10, 13, 30);
    const before = [ev('cpi', at), ev('fomc', at + 86_400_000)];
    const after = [ev('cpi', at + 3_600_000), ev('fomc', at + 86_400_000, 'high', { status: 'cancelled' })];
    const d = diffSchedule(
      before,
      after,
      scheduleAlerts(before, prefs, 0, nyOffset),
      scheduleAlerts(after, prefs, 0, nyOffset),
    );
    expect(d.changedEvents).toEqual([
      { eventId: 'cpi', change: 'rescheduled' },
      { eventId: 'fomc', change: 'cancelled' },
    ]);
    expect(d.cancel).toHaveLength(4);
    expect(d.add).toHaveLength(2);
  });

  it('historical reaction stats need a minimum sample size', () => {
    const mk = (i: number, actual: number, movePct: number) => {
      const at = Date.UTC(2026, 0, 1) + i * 30 * 86_400_000;
      const c: Candle[] = [
        { openTime: at, open: 100, high: 100, low: 100, close: 100 + movePct / 2, volume: 1, closed: true },
        {
          openTime: at + 5 * 60_000,
          open: 100,
          high: 100,
          low: 100,
          close: 100 + movePct,
          volume: 1,
          closed: true,
        },
      ];
      return { event: ev(`e${i}`, at, 'high', { actual, consensus: 2.9 }), candles: c, candleMinutes: 5 };
    };
    expect(reactionStats([mk(0, 3, -1)], 12)).toBeNull();
    const rel = Array.from({ length: 10 }, (_, i) => mk(i, i % 2 ? 3.1 : 2.7, i % 2 ? -1.2 : 1.4));
    const s = reactionStats(rel, 12)!;
    expect(s.samples).toBe(10);
    expect(s.horizons['5m'].avgAbsPct).toBeCloseTo(0.65, 1);
    expect(s.directionSplit).toMatchObject({ beatUpPct: 0, missUpPct: 100, beatSamples: 5, missSamples: 5 });
    expect(MIN_SAMPLES).toBe(6);
  });

  it('scenario text and titles', () => {
    const c = {
      typeKey: 'us_cpi_yoy',
      version: 1,
      above: 'crypto has usually fallen',
      inLine: 'often little change',
      below: 'crypto has usually risen',
    };
    expect(scenarioLines(c, true)).toHaveLength(4);
    expect(scenarioLines(c, false)).toEqual([NOT_A_PREDICTION]);
    expect(scenarioFor(3.1, 2.9)).toBe('above');
    expect(scenarioFor(2.9, 2.9)).toBe('in_line');
    expect(preEventTitle(ev('x', 0), 5)).toBe('In 5 min: US CPI (YoY) · High impact');
  });
});
