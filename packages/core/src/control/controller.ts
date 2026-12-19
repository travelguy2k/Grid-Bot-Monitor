import type { AuditEntry, Clock, FuturesGridDetail } from '../types/index.js';
import type { PionexClient } from '../pionex/client.js';
import { PionexError } from '../pionex/errors.js';
import { IdempotencyGuard } from './idempotency.js';

export interface ControllerDeps {
  client: PionexClient;
  clock: Clock;
  sleep: (ms: number) => Promise<void>;
  /** Current price for the audit log and the Quick Pause reference. */
  price: (symbol: string) => number | null;
  audit: (e: AuditEntry) => void;
  newId: () => string;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
}

export interface ControlResult {
  ok: boolean;
  /** Price at the moment Pionex confirmed the new state. */
  confirmedPrice: number | null;
  confirmedAt: number | null;
  message: string;
  detail?: FuturesGridDetail;
  /** Pionex refused for lack of permission (the dry runs pass even then). */
  permissionDenied?: boolean;
}

/**
 * Pause / resume with dry-run first, polling until Pionex confirms (pause is asynchronous),
 * an idempotency guard and audit logging. Never retries a resume more than twice.
 */
export class PauseController {
  private guard: IdempotencyGuard;

  constructor(private readonly d: ControllerDeps) {
    this.guard = new IdempotencyGuard(() => d.clock.now());
  }

  /** Double taps of the same control are ignored; pause then set-trigger right after is fine. */
  isBusy(botId: string, control: 'pause' | 'resume'): boolean {
    return this.guard.isBusy(`${control}:${botId}`);
  }

  pause(
    bot: FuturesGridDetail,
    opts: { keepTakeProfit?: boolean; keepStopLoss?: boolean; action?: 'pause' | 'quick_pause' } = {},
  ): Promise<ControlResult> {
    return this.guard.run(`pause:${bot.id}`, async () => {
      const action = opts.action ?? 'pause';
      const priceAtPress = this.d.price(bot.symbol);
      try {
        const check = await this.d.client.pauseCheck(bot.id);
        if (!check.ok)
          return this.fail(
            bot,
            action,
            priceAtPress,
            check.reason ?? 'Pionex says this bot cannot be paused right now.',
          );
        await this.d.client.pause(bot.id, opts);
        const detail = await this.waitFor(bot, 'paused');
        if (!detail)
          return this.fail(
            bot,
            action,
            priceAtPress,
            'Pionex accepted the pause but has not confirmed it yet. Check the bot in Pionex.',
          );
        const confirmedPrice = this.d.price(bot.symbol) ?? detail.pausePrice;
        const confirmedAt = this.d.clock.now();
        this.log(bot, action, confirmedPrice, 'ok', {
          priceAtPress,
          pausePriceFromPionex: detail.pausePrice,
        });
        return { ok: true, confirmedPrice, confirmedAt, message: 'Paused', detail };
      } catch (e) {
        return this.fail(bot, action, priceAtPress, errorText(e), e);
      }
    });
  }

  /**
   * Pionex-side conditional pause: Pionex pauses the bot once price reaches either level, even with
   * the app closed. Levels are shown the right way up; coin-margined ones are turned over here.
   * Dry-runs first with the same levels.
   */
  pauseAt(
    bot: FuturesGridDetail,
    opts: {
      triggerUp: number | null;
      triggerDown: number | null;
      keepTakeProfit?: boolean;
      keepStopLoss?: boolean;
      pricePrecision?: number;
    },
  ): Promise<ControlResult> {
    return this.guard.run(`pauseAt:${bot.id}`, async () => {
      const price = this.d.price(bot.symbol);
      const t = toContractTriggers(bot, opts);
      const sent = { ...opts, triggerUp: t.triggerUp ?? null, triggerDown: t.triggerDown ?? null };
      if (bot.coinMargined) sent.pricePrecision = 8;
      try {
        const check = await this.d.client.pauseCheck(bot.id, sent);
        if (!check.ok)
          return this.fail(
            bot,
            'set_pause_trigger',
            price,
            check.reason ?? 'Pionex says this pause trigger cannot be set right now.',
          );
        await this.d.client.pause(bot.id, sent);
        this.log(bot, 'set_pause_trigger', price, 'ok', {
          triggerUp: opts.triggerUp,
          triggerDown: opts.triggerDown,
          sentUp: sent.triggerUp,
          sentDown: sent.triggerDown,
          executor: 'pionex',
        });
        return {
          ok: true,
          confirmedPrice: price,
          confirmedAt: this.d.clock.now(),
          message: 'Pause trigger set in Pionex',
        };
      } catch (e) {
        return this.fail(bot, 'set_pause_trigger', price, errorText(e), e);
      }
    });
  }

  /** Immediate resume, or a Pionex-side conditional resume when levels are given. */
  resume(
    bot: FuturesGridDetail,
    opts: {
      triggerUp?: number | null;
      triggerDown?: number | null;
      pricePrecision?: number;
      reason?: string;
    } = {},
  ): Promise<ControlResult> {
    const conditional = (opts.triggerUp ?? null) !== null || (opts.triggerDown ?? null) !== null;
    // Setting a Pionex-side trigger and resuming now are different intents: separate guard keys,
    // so "set trigger, then resume now" within the double-tap window isn't refused.
    return this.guard.run(`${conditional ? 'trigger' : 'resume'}:${bot.id}`, async () => {
      const price = this.d.price(bot.symbol);
      const action = conditional ? 'set_trigger' : 'resume';
      let attempt = 0;
      let lastErr: unknown = null;
      while (attempt < 2) {
        attempt++;
        try {
          const check = await this.d.client.resumeCheck(bot.id);
          if (!check.ok)
            return this.fail(
              bot,
              action,
              price,
              check.reason ?? 'Pionex says this bot cannot be resumed right now.',
            );
          await this.d.client.resume(bot.id, toContractTriggers(bot, opts));
          if (conditional) {
            this.log(bot, action, price, 'ok', {
              triggerUp: opts.triggerUp ?? null,
              triggerDown: opts.triggerDown ?? null,
              executor: 'pionex',
            });
            return {
              ok: true,
              confirmedPrice: price,
              confirmedAt: this.d.clock.now(),
              message: 'Resume trigger set in Pionex',
            };
          }
          const detail = await this.waitFor(bot, 'running');
          if (!detail)
            return this.fail(
              bot,
              action,
              price,
              'Pionex accepted the resume but has not confirmed it yet. Check the bot in Pionex.',
            );
          this.log(bot, action, this.d.price(bot.symbol), 'ok', { reason: opts.reason ?? 'manual', attempt });
          return {
            ok: true,
            confirmedPrice: this.d.price(bot.symbol),
            confirmedAt: this.d.clock.now(),
            message: 'Resumed',
            detail,
          };
        } catch (e) {
          lastErr = e;
          // Only retry server-side faults; a refusal will not change on retry.
          if (!(e instanceof PionexError) || !(e.code === 'BOT_INTERNAL_ERROR' || e.httpStatus >= 500)) break;
          await this.d.sleep(1_000);
        }
      }
      return this.fail(bot, action, price, errorText(lastErr), lastErr);
    });
  }

  private async waitFor(
    bot: FuturesGridDetail,
    want: 'paused' | 'running',
  ): Promise<FuturesGridDetail | null> {
    const interval = this.d.pollIntervalMs ?? 1_500;
    const timeout = this.d.pollTimeoutMs ?? 30_000;
    const start = this.d.clock.now();
    while (this.d.clock.now() - start <= timeout) {
      const detail = await this.d.client.futuresGrid(bot.id, this.d.price(bot.symbol), bot.controllable);
      if (detail.status === want) return detail;
      await this.d.sleep(interval);
    }
    return null;
  }

  private fail(
    bot: FuturesGridDetail,
    action: AuditEntry['action'],
    price: number | null,
    message: string,
    e?: unknown,
  ): ControlResult {
    this.log(bot, action, price, 'error', { message }, e instanceof PionexError ? e.raw : undefined);
    return {
      ok: false,
      confirmedPrice: null,
      confirmedAt: null,
      message,
      ...(e instanceof PionexError && e.isPermissionDenied ? { permissionDenied: true } : {}),
    };
  }

  private log(
    bot: FuturesGridDetail,
    action: AuditEntry['action'],
    price: number | null,
    result: AuditEntry['result'],
    detail: AuditEntry['detail'],
    raw?: string,
  ) {
    this.d.audit({
      id: this.d.newId(),
      ts: this.d.clock.now(),
      botId: bot.id,
      symbol: bot.symbol,
      action,
      priceAtAction: price,
      detail,
      result,
      ...(raw !== undefined ? { pionexResponse: raw } : {}),
    });
  }
}

/**
 * GridWatch shows coin-margined grids the right way up (USDT per coin), but Pionex's contract is
 * priced in coin per USDT. A shown "resume above P" is the contract falling below 1/P, so the
 * two sides swap and each price is inverted before it goes to Pionex.
 */
export function toContractTriggers<
  T extends { triggerUp?: number | null; triggerDown?: number | null; pricePrecision?: number },
>(bot: Pick<FuturesGridDetail, 'coinMargined'>, opts: T): T {
  if (!bot.coinMargined) return opts;
  const inv = (x: number | null | undefined): number | null => (x && x > 0 ? 1 / x : null);
  return {
    ...opts,
    triggerUp: inv(opts.triggerDown),
    triggerDown: inv(opts.triggerUp),
    // Inverted contract prices (e.g. 1 / 90000 BTC ≈ 0.00001111) need 8 decimals, never USDT display precision.
    pricePrecision: 8,
  };
}

function errorText(e: unknown): string {
  if (e instanceof PionexError) return e.message;
  if (e instanceof Error) return `Could not reach Pionex: ${e.message}`;
  return 'Something went wrong.';
}
