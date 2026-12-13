import { PIONEX_MAX_REQ_PER_SEC, PIONEX_REST_BASE } from '../config.js';
import type {
  BotDetail,
  BotSummary,
  Candle,
  Clock,
  FuturesGridDetail,
  HmacSigner,
  SpotGridDetail,
  SymbolInfo,
  Timeframe,
  Transport,
} from '../types/index.js';
import { assertAllowed } from './allowlist.js';
import { PionexError, plainMessage } from './errors.js';
import {
  mapBotSummary,
  mapFuturesGrid,
  mapKlines,
  mapSpotGrid,
  mapSymbol,
  num,
  viewOnly,
} from './mappers.js';
import { canonicalQuery, signRequest, type Query } from './signing.js';

export const TIMEFRAME_INTERVAL: Record<Timeframe, string> = {
  '1m': '1M',
  '5m': '5M',
  '15m': '15M',
  '1h': '60M',
};
export const TIMEFRAME_MS: Record<Timeframe, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
};

export interface Credentials {
  key: string;
  secret: string;
}

export interface PionexClientOptions {
  transport: Transport;
  signer: HmacSigner;
  clock: Clock;
  credentials?: Credentials;
  baseUrl?: string;
  /** When given, requests are spaced to stay under Pionex's rate limit. */
  sleep?: (ms: number) => Promise<void>;
}

export interface PauseCheckResult {
  ok: boolean;
  reason: string | null;
  liquidationUp: number | null;
  liquidationDown: number | null;
}

export interface PauseOptions {
  keepTakeProfit?: boolean;
  keepStopLoss?: boolean;
  /** Pionex-side conditional pause: pause once the market price reaches either level (contract units). */
  triggerUp?: number | null;
  triggerDown?: number | null;
  pricePrecision?: number;
}

/** Body fields for an immediate or a conditional pause. */
function pauseMode(opts: PauseOptions): Record<string, unknown> {
  const p = opts.pricePrecision ?? 8;
  const up = opts.triggerUp ?? null;
  const down = opts.triggerDown ?? null;
  if (up === null && down === null) return { mode: 'immediate' };
  return {
    mode: 'conditional',
    ...(up !== null ? { triggerPausePriceUp: up.toFixed(p) } : {}),
    ...(down !== null ? { triggerPausePriceDown: down.toFixed(p) } : {}),
  };
}

export interface ResumeOptions {
  /** Native Pionex conditional resume. Up must be above, down below, the current market price. */
  triggerUp?: number | null;
  triggerDown?: number | null;
  /** Price precision for formatting trigger prices. */
  pricePrecision?: number;
}

export interface Balance {
  coin: string;
  free: number;
  locked: number;
}

export interface FundingFeeRecord {
  symbol: string;
  amount: number;
  ts: number;
}

export class PionexClient {
  private readonly base: string;
  private lastRequestAt = 0;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly opts: PionexClientOptions) {
    this.base = opts.baseUrl ?? PIONEX_REST_BASE;
  }

  get hasCredentials(): boolean {
    return !!this.opts.credentials;
  }

  // ------------------------------------------------------------------ transport

  private async throttle(): Promise<void> {
    const sleep = this.opts.sleep;
    if (!sleep) return;
    const gap = 1000 / PIONEX_MAX_REQ_PER_SEC;
    const run = this.queue.then(async () => {
      const wait = this.lastRequestAt + gap - this.opts.clock.now();
      if (wait > 0) await sleep(wait);
      this.lastRequestAt = this.opts.clock.now();
    });
    this.queue = run.catch(() => undefined);
    await run;
  }

  private async send<T>(
    method: 'GET' | 'POST',
    path: string,
    query: Query,
    body: Record<string, unknown> | undefined,
    signed: boolean,
  ): Promise<T> {
    // The allowlist runs before anything is built or sent.
    assertAllowed(method, path, method === 'POST' ? (body ?? {}) : undefined);
    await this.throttle();

    let url: string;
    let headers: Record<string, string> = {};
    let bodyStr: string | undefined;
    if (signed) {
      const creds = this.opts.credentials;
      if (!creds) throw new PionexError('NO_KEY', 'Add a Pionex API key first.', 0, '');
      const s = await signRequest(
        this.opts.signer,
        creds,
        this.base,
        method,
        path,
        query,
        this.opts.clock.now(),
        body,
      );
      url = s.url;
      headers = s.headers;
      bodyStr = s.body;
    } else {
      const q = canonicalQuery(query);
      url = `${this.base}${path}${q ? `?${q}` : ''}`;
    }

    const res = await this.opts.transport.request({
      method,
      url,
      headers,
      ...(bodyStr !== undefined ? { body: bodyStr } : {}),
    });
    return parseEnvelope<T>(res.status, res.body);
  }

  // ------------------------------------------------------------------ public market data

  async symbols(symbol?: string): Promise<SymbolInfo[]> {
    const d = await this.send<{ symbols?: Record<string, unknown>[] }>(
      'GET',
      '/api/v1/common/symbols',
      { symbol },
      undefined,
      false,
    );
    return (d.symbols ?? []).map(mapSymbol);
  }

  async lastPrice(symbol: string): Promise<number | null> {
    const d = await this.send<{ tickers?: { close?: string }[] }>(
      'GET',
      '/api/v1/market/tickers',
      { symbol },
      undefined,
      false,
    );
    return num(d.tickers?.[0]?.close);
  }

  async markPrice(symbol: string): Promise<{
    mark: number | null;
    index: number | null;
    fundingRate: number | null;
    nextFundingTime: number | null;
  }> {
    const d = await this.send<Record<string, unknown>>(
      'GET',
      '/api/v1/market/indexes',
      { symbol },
      undefined,
      false,
    );
    const row = (Array.isArray(d.indexes) ? d.indexes[0] : d) as Record<string, unknown> | undefined;
    return {
      mark: num(row?.markPrice),
      index: num(row?.indexPrice),
      fundingRate: num(row?.fundingRate ?? row?.nextFundingRate),
      nextFundingTime: num(row?.nextFundingTime),
    };
  }

  /** Oldest first. Pionex caps limit at 500 and pages backwards with endTime. */
  async klines(symbol: string, tf: Timeframe, limit = 200, endTime?: number): Promise<Candle[]> {
    const d = await this.send<{ klines?: unknown[] }>(
      'GET',
      '/api/v1/market/klines',
      { symbol, interval: TIMEFRAME_INTERVAL[tf], limit: Math.min(limit, 500), endTime },
      undefined,
      false,
    );
    return mapKlines(d.klines ?? [], this.opts.clock.now(), TIMEFRAME_MS[tf]);
  }

  // ------------------------------------------------------------------ private reads

  async balances(): Promise<Balance[]> {
    const d = await this.send<{ balances?: Record<string, unknown>[] }>(
      'GET',
      '/api/v1/account/balances',
      {},
      undefined,
      true,
    );
    return (d.balances ?? []).map((b) => ({
      coin: String(b.coin ?? ''),
      free: num(b.free) ?? 0,
      locked: num(b.frozen ?? b.locked) ?? 0,
    }));
  }

  async listBots(maxPages = 10): Promise<BotSummary[]> {
    const out: BotSummary[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const d = await this.send<{ results?: Record<string, unknown>[]; nextPageToken?: string }>(
        'GET',
        '/api/v1/bot/orders',
        { pageToken },
        undefined,
        true,
      );
      for (const r of d.results ?? []) {
        const s = mapBotSummary(r);
        if (s && s.status !== 'canceled') out.push(s);
      }
      if (!d.nextPageToken || d.nextPageToken === pageToken) break;
      pageToken = d.nextPageToken;
    }
    return out;
  }

  async futuresGrid(id: string, markPrice: number | null, canControl: boolean): Promise<FuturesGridDetail> {
    const d = await this.send<Record<string, unknown>>(
      'GET',
      '/api/v1/bot/orders/futuresGrid/order',
      { buOrderId: id },
      undefined,
      true,
    );
    return mapFuturesGrid(d, id, markPrice, canControl);
  }

  async spotGrid(id: string): Promise<SpotGridDetail> {
    const d = await this.send<Record<string, unknown>>(
      'GET',
      '/api/v1/bot/orders/spotGrid/order',
      { buOrderId: id },
      undefined,
      true,
    );
    return mapSpotGrid(d, id);
  }

  async botDetail(summary: BotSummary, markPrice: number | null, canControl: boolean): Promise<BotDetail> {
    if (summary.kind === 'futures_grid') return this.futuresGrid(summary.id, markPrice, canControl);
    if (summary.kind === 'spot_grid') return this.spotGrid(summary.id);
    return viewOnly(summary);
  }

  async fundingFees(symbol: string): Promise<FundingFeeRecord[]> {
    const d = await this.send<Record<string, unknown>>(
      'GET',
      '/uapi/v1/trade/fundingFee',
      { symbol },
      undefined,
      true,
    );
    const rows = (Array.isArray(d.fundingFees) ? d.fundingFees : Array.isArray(d) ? d : []) as Record<
      string,
      unknown
    >[];
    return rows.map((r) => ({
      symbol: String(r.symbol ?? symbol),
      amount: num(r.fee ?? r.amount) ?? 0,
      ts: num(r.time ?? r.timestamp) ?? 0,
    }));
  }

  // ------------------------------------------------------------------ controls (futures grid only)

  async pauseCheck(id: string, opts: PauseOptions = {}): Promise<PauseCheckResult> {
    const d = await this.send<Record<string, unknown>>(
      'POST',
      '/api/v1/bot/orders/futuresGrid/pauseCheck',
      {},
      { buOrderId: id, ...pauseMode(opts) },
      true,
    );
    return checkResult(d);
  }

  async pause(id: string, opts: PauseOptions = {}): Promise<void> {
    await this.send(
      'POST',
      '/api/v1/bot/orders/futuresGrid/pause',
      {},
      {
        buOrderId: id,
        ...pauseMode(opts),
        stopProfitEnabled: opts.keepTakeProfit ?? true,
        stopLossEnabled: opts.keepStopLoss ?? true,
      },
      true,
    );
  }

  async resumeCheck(id: string): Promise<PauseCheckResult> {
    const d = await this.send<Record<string, unknown>>(
      'POST',
      '/api/v1/bot/orders/futuresGrid/resumeCheck',
      {},
      { buOrderId: id },
      true,
    );
    return checkResult(d);
  }

  /** Immediate resume, or a Pionex-side conditional resume when a trigger is given. */
  async resume(id: string, opts: ResumeOptions = {}): Promise<void> {
    const p = opts.pricePrecision ?? 8;
    const up = opts.triggerUp ?? null;
    const down = opts.triggerDown ?? null;
    const body: Record<string, unknown> = { buOrderId: id };
    if (up === null && down === null) {
      body.isResumeImmediate = true;
    } else {
      body.isResumeImmediate = false;
      if (up !== null) body.triggerResumePriceUp = up.toFixed(p);
      if (down !== null) body.triggerResumePriceDown = down.toFixed(p);
    }
    await this.send('POST', '/api/v1/bot/orders/futuresGrid/resume', {}, body, true);
  }

  /** Cancel a Pionex-side resume trigger and keep the bot paused. */
  async cancelResumeTrigger(id: string): Promise<void> {
    await this.send(
      'POST',
      '/api/v1/bot/orders/futuresGrid/resume',
      {},
      { buOrderId: id, isResumeImmediate: false },
      true,
    );
  }
}

function checkResult(d: Record<string, unknown>): PauseCheckResult {
  return {
    ok: d.checkResult === true,
    reason: typeof d.reason === 'string' && d.reason ? d.reason : null,
    liquidationUp: num(d.estimateLiquidationPriceUp),
    liquidationDown: num(d.estimateLiquidationPriceDown),
  };
}

/** Pionex errors usually arrive as HTTP 200 with result:false; some use {code:number, reason}. */
export function parseEnvelope<T>(status: number, body: string): T {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(body) as Record<string, unknown>;
  } catch {
    if (status === 429)
      throw new PionexError('RATE_LIMITED', 'Too many requests. Waiting before trying again.', status, body);
    if (status === 451)
      throw new PionexError(
        'REGION_BLOCKED',
        'Pionex is not reachable from this network or region.',
        status,
        body,
      );
    throw new PionexError(
      'BAD_RESPONSE',
      `Pionex returned an unexpected response (HTTP ${status}).`,
      status,
      body.slice(0, 200),
    );
  }
  const failed =
    j.result === false || (j.result === undefined && j.code !== undefined && j.code !== 0) || status >= 400;
  if (failed) {
    const code = String(j.reason ?? j.code ?? `HTTP_${status}`);
    const msg = String(j.message ?? j.reason ?? 'Pionex refused the request.');
    throw new PionexError(code, plainMessage(code, msg), status, body.slice(0, 500));
  }
  return (j.data ?? {}) as T;
}
