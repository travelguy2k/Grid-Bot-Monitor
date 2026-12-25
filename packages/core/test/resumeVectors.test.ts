import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  PriceTriggerWatcher,
  StochConditionTracker,
  crossedDuringGap,
  evaluatePlan,
  type AntiWick,
  type ArmState,
  type Candle,
  type Levels,
  type PlanDecision,
  type PlanInputs,
  type ResumePlan,
  type StochObservation,
  type StochTriggerConfig,
} from '../src/index.js';

type PriceEvent =
  | { type: 'price'; price: number; ts: number }
  | { type: 'candle'; close: number; closed: boolean };

interface ResumeVectors {
  evaluatePlan: {
    name: string;
    plan: ResumePlan;
    inputs: PlanInputs;
    expected: PlanDecision;
  }[];
  priceWatcher: {
    name: string;
    up: number | null;
    down: number | null;
    antiWick: AntiWick;
    events: PriceEvent[];
    expected: ('up' | 'down' | null)[];
  }[];
  stochTracker: {
    name: string;
    config: StochTriggerConfig;
    levels: Levels;
    observations: StochObservation[];
    expected: boolean[];
    finalState: ArmState;
  }[];
  crossedDuringGap: {
    name: string;
    up: number | null;
    down: number | null;
    candles: { high: number; low: number }[];
    expected: 'up' | 'down' | null;
  }[];
}

// Shared reference vectors that the Android native port must match identically.
const vectors = JSON.parse(
  readFileSync(new URL('./vectors/resume-vectors.json', import.meta.url), 'utf8'),
) as ResumeVectors;

describe('resume vectors: evaluatePlan', () => {
  for (const v of vectors.evaluatePlan) {
    it(v.name, () => {
      expect(evaluatePlan(v.plan, v.inputs)).toEqual(v.expected);
    });
  }
});

describe('resume vectors: priceWatcher', () => {
  for (const v of vectors.priceWatcher) {
    it(v.name, () => {
      const watcher = new PriceTriggerWatcher(v.up, v.down, v.antiWick);
      const actual = v.events.map((e) => {
        if (e.type === 'price') return watcher.onPrice(e.price, e.ts);
        const candle: Candle = {
          openTime: 0,
          open: e.close,
          high: e.close,
          low: e.close,
          close: e.close,
          volume: 0,
          closed: e.closed,
        };
        return watcher.onCandleClose(candle);
      });
      expect(actual).toEqual(v.expected);
    });
  }
});

describe('resume vectors: stochTracker', () => {
  for (const v of vectors.stochTracker) {
    it(v.name, () => {
      const tracker = new StochConditionTracker(v.config, v.levels);
      const actual = v.observations.map((o) => tracker.observe(o));
      expect(actual).toEqual(v.expected);
      expect(tracker.armState).toBe(v.finalState);
    });
  }
});

describe('resume vectors: crossedDuringGap', () => {
  for (const v of vectors.crossedDuringGap) {
    it(v.name, () => {
      const candles: Candle[] = v.candles.map((c, idx) => ({
        openTime: idx * 60_000,
        open: c.low,
        high: c.high,
        low: c.low,
        close: c.high,
        volume: 0,
        closed: true,
      }));
      expect(crossedDuringGap(v.up, v.down, candles)).toBe(v.expected);
    });
  }
});
