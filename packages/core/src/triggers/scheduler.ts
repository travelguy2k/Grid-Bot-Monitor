import type { ResumePlan } from '../types/index.js';

export interface PlanInputs {
  now: number;
  /** When Pionex confirmed the pause. */
  pausedAt: number;
  priceSatisfied: boolean;
  stochSatisfied: boolean;
  /** When the device last had a live view (price feed + clock). */
  lastWatchedAt: number;
  /** Price level crossed while the device was not watching (from gap candles). */
  crossedWhileUnwatched: boolean;
  /** Stoch RSI condition was met while the device was not watching (from gap candles). */
  stochWhileUnwatched?: boolean;
}

export type PlanDecision =
  | { action: 'wait' }
  | { action: 'resume'; reason: string }
  | { action: 'ask'; reason: string }
  | { action: 'notify_missed'; reason: string }
  | { action: 'max_wait'; outcome: 'notify' | 'resume' | 'stay_paused' };

/** A gap longer than this counts as "not watching" (device asleep, app killed). */
export const WATCH_GAP_MS = 90_000;

/**
 * Decides what an armed resume plan should do now. Pure: the caller performs the action.
 * Never resumes late: if the trigger point passed while unwatched, it asks instead.
 */
export function evaluatePlan(plan: ResumePlan, i: PlanInputs): PlanDecision {
  const gap = i.now - i.lastWatchedAt > WATCH_GAP_MS;
  const sincePause = i.now - i.pausedAt;

  const timerAt = plan.timer?.at ?? null;
  const timerDue = timerAt !== null && i.now >= timerAt;
  const timerGate = plan.timer?.mode === 'only_after' ? timerDue : true;

  const stochAllowed = sincePause >= plan.minPauseMs;
  const stochOk = !!plan.stoch && stochAllowed && i.stochSatisfied;
  const priceOk = !!plan.price && i.priceSatisfied;

  let conditionMet: boolean;
  let reason: string;
  switch (plan.combine) {
    case 'price_only':
      conditionMet = priceOk;
      reason = 'price level reached';
      break;
    case 'stoch_only':
      conditionMet = stochOk;
      reason = 'Stoch RSI condition met';
      break;
    case 'stoch_or_price':
      conditionMet = stochOk || priceOk;
      reason = priceOk ? 'price level reached' : 'Stoch RSI condition met';
      break;
    case 'stoch_and_price':
      conditionMet = stochOk && priceOk;
      reason = 'price level reached and Stoch RSI condition met';
      break;
  }
  const hasConditions = !!plan.price || !!plan.stoch;
  if (!hasConditions) conditionMet = false;

  let fire = conditionMet && timerGate;
  if (!fire && plan.timer?.mode === 'whichever_first' && timerDue) {
    fire = true;
    reason = 'timer ended';
  }
  if (!fire && !hasConditions && timerDue) {
    fire = true;
    reason = 'timer ended';
  }

  if (fire) {
    // Device was asleep across the trigger moment: never resume late without asking.
    // The timer came due after the device stopped watching, so it is now late.
    const missedTimer = reason === 'timer ended' && gap && timerAt !== null && timerAt > i.lastWatchedAt;
    if (missedTimer || (gap && i.crossedWhileUnwatched)) return { action: 'notify_missed', reason };
    if (gap && i.stochWhileUnwatched) {
      return {
        action: 'notify_missed',
        reason: 'Stoch RSI condition was met while this device was not watching',
      };
    }
    return plan.askFirst ? { action: 'ask', reason } : { action: 'resume', reason };
  }

  if (gap && i.crossedWhileUnwatched)
    return { action: 'notify_missed', reason: 'price level was crossed while this device was not watching' };
  if (gap && i.stochWhileUnwatched) {
    return {
      action: 'notify_missed',
      reason: 'Stoch RSI condition was met while this device was not watching',
    };
  }

  if (plan.maxWait && sincePause >= plan.maxWait.ms) {
    if (plan.maxWait.outcome === 'resume') {
      // Never resume late if max wait passed during an unwatched gap; askFirst always wins over auto-resume.
      if (gap && i.pausedAt + plan.maxWait.ms > i.lastWatchedAt) {
        return {
          action: 'notify_missed',
          reason: 'maximum wait passed while this device was not watching',
        };
      }
      if (plan.askFirst) return { action: 'ask', reason: 'maximum wait reached' };
    }
    return { action: 'max_wait', outcome: plan.maxWait.outcome };
  }
  return { action: 'wait' };
}

/**
 * Pionex can run a plain price trigger itself (works while the phone sleeps). Anything it can't
 * express stays on the device: anti-wick, Stoch RSI AND, "only after timer", "ask first".
 */
export function priceExecutorFor(
  plan: Pick<ResumePlan, 'combine' | 'timer' | 'askFirst' | 'price'>,
): 'pionex' | 'device' {
  if (!plan.price) return 'device';
  if (plan.askFirst) return 'device';
  if (plan.price.antiWick.mode !== 'none') return 'device';
  if (plan.timer?.mode === 'only_after') return 'device';
  if (plan.combine === 'stoch_and_price') return 'device';
  return 'pionex';
}

export function summarizePlan(plan: ResumePlan, precision: number, describeStoch?: string): string {
  const parts: string[] = [];
  if (plan.stoch && describeStoch) parts.push(`${plan.stoch.timeframes.join('/')} ${describeStoch}`);
  if (plan.price) {
    const lv: string[] = [];
    if (plan.price.up !== null) lv.push(`≥ ${plan.price.up.toFixed(precision)}`);
    if (plan.price.down !== null) lv.push(`≤ ${plan.price.down.toFixed(precision)}`);
    parts.push(`price ${lv.join(' / ')}`);
  }
  const joiner = plan.combine === 'stoch_and_price' ? ' and ' : ' or ';
  let s = parts.join(joiner);
  if (plan.timer) s += plan.timer.mode === 'only_after' ? ' (after timer)' : ' or timer';
  return `Resume: ${s || 'manual'}`;
}
