import type { Candle, HmacSigner, HttpRequest, HttpResponse, Transport } from '../types/index.js';
import { gridCoordinate } from '../grid/levels.js';
import { canonicalMessage, type Query } from '../pionex/signing.js';
import { MockClock, mulberry32 } from './rng.js';

/**
 * A fake Pionex for demos and tests: 2 futures grids + 1 spot grid, live prices with injectable
 * spikes and dips, grid fills, and a pause/resume controller with realistic delay and occasional
 * failure. It speaks the same JSON as Pionex, so the real client runs against it unchanged.
 */

interface SymState {
  price: number;
  vol: number; // per-second relative volatility
  drift: number; // per-second drift (spikes set this temporarily)
  driftUntil: number;
  precision: number;
  candles: Candle[]; // 1-minute candles, oldest first
}

interface MockBot {
  id: string;
  type: 'futures_grid' | 'spot_grid';
  base: string; // XRP.PERP for futures
  quote: string;
  symbol: string;
  top: number;
  bottom: number;
  row: number;
  gridType: 'arithmetic' | 'geometric';
  trend: 'long' | 'short' | 'no_trend';
  leverage: number;
  investment: number;
  createTime: number;
  status: string;
  position: number;
  entry: number;
  gridProfit: number;
  paired: number;
  funding: number;
  fees: number;
  lastBlock: number;
  pausePrice: number | null;
  triggerResumeUp: number | null;
  triggerResumeDown: number | null;
  triggerPauseUp: number | null;
  triggerPauseDown: number | null;
  stopLossEnabled: boolean;
  stopProfitEnabled: boolean;
  pendingUntil: number | null;
  pendingTarget: 'paused' | 'running' | null;
}

export interface MockOptions {
  clock: MockClock;
  signer?: HmacSigner;
  credentials?: { key: string; secret: string };
  /** Simulate a read-only key: bot trading calls answer PERMISSION_DENIED. */
  readOnly?: boolean;
  /** Share of control calls that fail with BOT_INTERNAL_ERROR (0..1). */
  failureRate?: number;
  /** Network latency in ms (reported, the mock answers instantly). */
  controlDelayMs?: number;
  seed?: number;
}

export const MOCK_BOT_IDS = { xrp: 'mock-fg-xrp', btc: 'mock-fg-btc', eth: 'mock-sg-eth' } as const;

export class MockPionex implements Transport {
  readonly clock: MockClock;
  private rnd: () => number;
  private syms = new Map<string, SymState>();
  private bots: MockBot[] = [];
  private lastStep: number;
  private fundingNext: number;
  readonly requests: HttpRequest[] = [];

  constructor(private readonly o: MockOptions) {
    this.clock = o.clock;
    this.rnd = mulberry32(o.seed ?? 42);
    const now = this.clock.now();
    this.lastStep = now;
    this.fundingNext = Math.ceil(now / (8 * 3_600_000)) * 8 * 3_600_000;
    this.addSymbol('XRP_USDT_PERP', 2.45, 4, 0.00012);
    this.addSymbol('BTC_USDT_PERP', 96_500, 1, 0.00008);
    this.addSymbol('ETH_USDT', 3_650, 2, 0.0001);
    this.bots = [
      this.bot(
        MOCK_BOT_IDS.xrp,
        'futures_grid',
        'XRP.PERP',
        'XRP_USDT_PERP',
        2.6,
        2.3,
        20,
        'arithmetic',
        'long',
        5,
        500,
        now - 9.5 * 86_400_000,
      ),
      this.bot(
        MOCK_BOT_IDS.btc,
        'futures_grid',
        'BTC.PERP',
        'BTC_USDT_PERP',
        102_000,
        91_000,
        30,
        'geometric',
        'no_trend',
        3,
        1_200,
        now - 23.2 * 86_400_000,
      ),
      this.bot(
        MOCK_BOT_IDS.eth,
        'spot_grid',
        'ETH',
        'ETH_USDT',
        3_900,
        3_300,
        40,
        'arithmetic',
        'long',
        1,
        800,
        now - 41 * 86_400_000,
      ),
    ];
    this.backfillHistory(now, 3 * 24 * 60);
  }

  // ------------------------------------------------------------------ scenario controls

  /** Push price up (+) or down (−) by `pct` over `seconds`. */
  injectMove(symbol: string, pct: number, seconds: number): void {
    const s = this.sym(symbol);
    s.drift = Math.log(1 + pct / 100) / seconds;
    s.driftUntil = this.clock.now() + seconds * 1000;
  }

  setPrice(symbol: string, price: number): void {
    this.sym(symbol).price = price;
    this.stepTo(this.clock.now());
  }

  price(symbol: string): number {
    this.stepTo(this.clock.now());
    return this.sym(symbol).price;
  }

  /** Advance simulated time, stepping prices once per second. */
  advance(ms: number): void {
    this.clock.advance(ms);
    this.stepTo(this.clock.now());
  }

  botState(id: string): Readonly<MockBot> | undefined {
    return this.bots.find((b) => b.id === id);
  }

  // ------------------------------------------------------------------ Transport

  async request(req: HttpRequest): Promise<HttpResponse> {
    this.requests.push(req);
    this.stepTo(this.clock.now());
    const m = /^https:\/\/api\.pionex\.com(\/[^?]*)(?:\?(.*))?$/.exec(req.url);
    if (!m) return { status: 404, body: '{"error_msg":"404 Route Not Found"}' };
    const path = m[1]!;
    const query: Record<string, string> = {};
    for (const part of (m[2] ?? '').split('&').filter(Boolean)) {
      const [k, v] = part.split('=');
      query[k!] = v ?? '';
    }
    const isPrivate =
      path.startsWith('/api/v1/bot') ||
      path.startsWith('/api/v1/account') ||
      path.startsWith('/api/v1/wallet') ||
      path.startsWith('/uapi');
    if (isPrivate) {
      const authErr = await this.checkAuth(req, path, query);
      if (authErr) return authErr;
    }
    const body = req.body ? (JSON.parse(req.body) as Record<string, unknown>) : {};
    try {
      return ok(this.route(req.method, path, query, body));
    } catch (e) {
      if (e instanceof MockFail)
        return {
          status: e.http,
          body: JSON.stringify({
            result: false,
            code: e.code,
            message: e.message,
            timestamp: this.clock.now(),
          }),
        };
      throw e;
    }
  }

  private async checkAuth(
    req: HttpRequest,
    path: string,
    query: Record<string, string>,
  ): Promise<HttpResponse | null> {
    const fail = (code: string, message: string) => ({
      status: 200,
      body: JSON.stringify({ result: false, code, message, timestamp: this.clock.now() }),
    });
    const key = req.headers['PIONEX-KEY'];
    const sig = req.headers['PIONEX-SIGNATURE'];
    if (!key) return fail('APIKEY_LOST', 'Apikey lost');
    if (!sig) return fail('SIGNATURE_LOST', 'Signature lost');
    const ts = Number(query.timestamp);
    if (!Number.isFinite(ts) || Math.abs(ts - this.clock.now()) > 20_000)
      return fail('INVALID_TIMESTAMP', 'Invalid timestamp');
    if (this.o.credentials && this.o.signer) {
      if (key !== this.o.credentials.key) return fail('INVALID_APIKEY', 'Invalid apikey');
      const expected = await this.o.signer.hmacSha256Hex(
        this.o.credentials.secret,
        canonicalMessage(req.method, path, query as Query, req.body),
      );
      if (expected !== sig) return fail('INVALID_SIGNATURE', 'Invalid signature');
    }
    return null;
  }

  private route(
    method: string,
    path: string,
    q: Record<string, string>,
    body: Record<string, unknown>,
  ): unknown {
    const now = this.clock.now();
    if (method === 'GET') {
      switch (path) {
        case '/api/v1/common/symbols':
          return {
            symbols: [...this.syms.entries()]
              .filter(([s]) => !q.symbol || s === q.symbol)
              .map(([s, st]) => ({ symbol: s, quotePrecision: st.precision, basePrecision: 4 })),
          };
        case '/api/v1/market/tickers': {
          const s = this.sym(q.symbol ?? '');
          const day = s.candles.slice(-1440);
          return {
            tickers: [
              {
                symbol: q.symbol,
                time: now,
                open: fmt(day[0]?.open ?? s.price, s.precision),
                close: fmt(s.price, s.precision),
                high: fmt(Math.max(...day.map((c) => c.high)), s.precision),
                low: fmt(Math.min(...day.map((c) => c.low)), s.precision),
              },
            ],
          };
        }
        case '/api/v1/market/indexes': {
          const s = this.sym(q.symbol ?? '');
          return {
            indexes: [
              {
                symbol: q.symbol,
                markPrice: fmt(s.price, s.precision),
                indexPrice: fmt(s.price, s.precision),
                fundingRate: '0.0001',
                nextFundingTime: this.fundingNext,
              },
            ],
          };
        }
        case '/api/v1/market/klines':
          return {
            klines: this.klines(
              q.symbol ?? '',
              q.interval ?? '1M',
              Number(q.limit ?? 100),
              q.endTime ? Number(q.endTime) : undefined,
            ),
          };
        case '/api/v1/account/balances':
          return {
            balances: [
              { coin: 'USDT', free: '1234.56', frozen: '0' },
              { coin: 'XRP', free: '150', frozen: '0' },
            ],
          };
        case '/api/v1/bot/orders':
          return {
            results: this.bots.map((b) => ({
              buOrderType: b.type,
              buOrderId: b.id,
              base: b.base,
              quote: b.quote,
              status: b.status,
              createTime: b.createTime,
              buOrderData: { status: b.status },
            })),
          };
        case '/api/v1/bot/orders/futuresGrid/order':
          return this.futuresDetail(this.findBot(q.buOrderId, 'futures_grid'));
        case '/api/v1/bot/orders/spotGrid/order':
          return this.spotDetail(this.findBot(q.buOrderId, 'spot_grid'));
        case '/uapi/v1/trade/fundingFee':
          return { fundingFees: [] };
      }
      throw new MockFail('404', 'Route not found', 404);
    }
    // POST controls
    if (this.o.readOnly) throw new MockFail('PERMISSION_DENIED', 'Permission denied', 200);
    const b = this.findBot(String(body.buOrderId ?? ''), 'futures_grid');
    const fails = () => this.rnd() < (this.o.failureRate ?? 0);
    switch (path) {
      case '/api/v1/bot/orders/futuresGrid/pauseCheck':
        return b.status === 'running'
          ? { checkResult: true }
          : { checkResult: false, reason: 'ORDER_NOT_RUNNING' };
      case '/api/v1/bot/orders/futuresGrid/resumeCheck':
        return b.status === 'paused'
          ? { checkResult: true }
          : { checkResult: false, reason: 'ORDER_NOT_PAUSED' };
      case '/api/v1/bot/orders/futuresGrid/pause':
        if (b.status !== 'running') throw new MockFail('BOT_INVALID_ARGUMENT', 'order not running', 200);
        if (fails()) throw new MockFail('BOT_INTERNAL_ERROR', 'Internal error', 200);
        if (body.mode === 'conditional') {
          const cur = this.sym(b.symbol).price;
          const up = body.triggerPausePriceUp !== undefined ? Number(body.triggerPausePriceUp) : null;
          const down = body.triggerPausePriceDown !== undefined ? Number(body.triggerPausePriceDown) : null;
          if ((up !== null && !(up > cur)) || (down !== null && !(down > 0 && down < cur)))
            throw new MockFail('BOT_INVALID_ARGUMENT', 'invalid trigger price', 200);
          b.triggerPauseUp = up;
          b.triggerPauseDown = down;
          b.stopLossEnabled = body.stopLossEnabled !== false;
          b.stopProfitEnabled = body.stopProfitEnabled !== false;
          return { triggerPausePriceUp: body.triggerPausePriceUp ?? '', triggerPausePriceDown: body.triggerPausePriceDown ?? '' };
        }
        b.status = 'pre_pause';
        b.stopLossEnabled = body.stopLossEnabled !== false;
        b.stopProfitEnabled = body.stopProfitEnabled !== false;
        b.pendingTarget = 'paused';
        b.pendingUntil = now + (this.o.controlDelayMs ?? 2_500);
        return { stopLossEnabled: b.stopLossEnabled, stopProfitEnabled: b.stopProfitEnabled };
      case '/api/v1/bot/orders/futuresGrid/resume': {
        if (b.status !== 'paused') throw new MockFail('BOT_INVALID_ARGUMENT', 'order not paused', 200);
        const cur = this.sym(b.symbol).price;
        const up = body.triggerResumePriceUp !== undefined ? Number(body.triggerResumePriceUp) : null;
        const down = body.triggerResumePriceDown !== undefined ? Number(body.triggerResumePriceDown) : null;
        const immediate =
          body.isResumeImmediate === true ||
          (body.isResumeImmediate === undefined && up === null && down === null);
        if (!immediate) {
          if ((up !== null && !(up > cur)) || (down !== null && !(down > 0 && down < cur))) {
            throw new MockFail('P_TRADING_BOT_INVALID_TRIGGER_PRICE_PARAM', 'invalid trigger price', 400);
          }
          b.triggerResumeUp = up;
          b.triggerResumeDown = down;
          return { code: 0, message: 'ok' };
        }
        if (fails()) throw new MockFail('BOT_INTERNAL_ERROR', 'Internal error', 200);
        this.startResume(b, now);
        return { code: 0, message: 'ok' };
      }
    }
    throw new MockFail('404', 'Route not found', 404);
  }

  // ------------------------------------------------------------------ simulation

  private stepTo(t: number): void {
    while (this.lastStep + 1000 <= t) {
      this.lastStep += 1000;
      for (const [symbol, s] of this.syms) {
        const z = this.gauss();
        const drift = this.lastStep < s.driftUntil ? s.drift : 0;
        s.price = s.price * Math.exp(drift + s.vol * z);
        this.recordCandle(s, this.lastStep);
        this.onPrice(symbol, s.price, this.lastStep);
      }
      if (this.lastStep >= this.fundingNext) {
        for (const b of this.bots)
          if (b.type === 'futures_grid')
            b.funding -= Math.abs(b.position) * this.sym(b.symbol).price * 0.0001;
        this.fundingNext += 8 * 3_600_000;
      }
    }
    for (const b of this.bots) {
      if (b.pendingUntil !== null && t >= b.pendingUntil) {
        if (b.pendingTarget === 'paused') {
          b.status = 'paused';
          b.pausePrice = this.sym(b.symbol).price;
        } else {
          b.status = 'running';
          b.pausePrice = null;
          b.lastBlock = Math.floor(gridCoordinate(this.gridOf(b), this.sym(b.symbol).price));
        }
        b.pendingUntil = null;
        b.pendingTarget = null;
      } else if (b.pendingUntil !== null && b.status === 'pre_pause' && t >= b.pendingUntil - 1_500) {
        b.status = 'pausing';
      }
    }
  }

  private onPrice(symbol: string, price: number, ts: number): void {
    for (const b of this.bots) {
      if (b.symbol !== symbol) continue;
      if (
        b.status === 'running' &&
        ((b.triggerPauseUp !== null && price >= b.triggerPauseUp) ||
          (b.triggerPauseDown !== null && price <= b.triggerPauseDown))
      ) {
        b.triggerPauseUp = null;
        b.triggerPauseDown = null;
        b.status = 'pre_pause';
        b.pendingTarget = 'paused';
        b.pendingUntil = ts + 2_500;
        continue;
      }
      if (b.status === 'paused') {
        if (
          (b.triggerResumeUp !== null && price >= b.triggerResumeUp) ||
          (b.triggerResumeDown !== null && price <= b.triggerResumeDown)
        ) {
          b.triggerResumeUp = null;
          b.triggerResumeDown = null;
          this.startResume(b, ts);
        }
        continue;
      }
      if (b.status !== 'running') continue;
      const block = Math.floor(gridCoordinate(this.gridOf(b), price));
      if (block !== b.lastBlock && block >= 0 && block < b.row) {
        // Each level crossed fills one order; every second fill completes a grid cycle.
        const steps = Math.abs(block - b.lastBlock);
        const perGrid = (b.investment * b.leverage) / b.row;
        const spacing = (b.top - b.bottom) / b.row / price;
        for (let i = 0; i < steps; i++) {
          b.fees += perGrid * 0.0005;
          if (this.rnd() < 0.5) {
            b.paired += 1;
            b.gridProfit += perGrid * spacing * 0.9;
          }
        }
        if (b.type === 'futures_grid')
          b.position +=
            (block < b.lastBlock ? 1 : -1) * steps * (perGrid / price) * (b.trend === 'no_trend' ? 1 : 0.6);
        b.lastBlock = block;
      }
    }
  }

  private startResume(b: MockBot, now: number): void {
    b.status = 'pre_resume';
    b.triggerResumeUp = null;
    b.triggerResumeDown = null;
    b.pendingTarget = 'running';
    b.pendingUntil = now + (this.o.controlDelayMs ?? 2_500);
  }

  private recordCandle(s: SymState, ts: number): void {
    const open = Math.floor(ts / 60_000) * 60_000;
    const last = s.candles[s.candles.length - 1];
    if (last && last.openTime === open) {
      last.high = Math.max(last.high, s.price);
      last.low = Math.min(last.low, s.price);
      last.close = s.price;
      last.volume += 1;
    } else {
      if (last) last.closed = true;
      s.candles.push({
        openTime: open,
        open: s.price,
        high: s.price,
        low: s.price,
        close: s.price,
        volume: 1,
        closed: false,
      });
      if (s.candles.length > 15_000) s.candles.splice(0, s.candles.length - 15_000);
    }
  }

  private backfillHistory(now: number, minutes: number): void {
    for (const s of this.syms.values()) {
      const out: Candle[] = [];
      let p = s.price;
      const start = Math.floor(now / 60_000) * 60_000;
      for (let i = 0; i < minutes; i++) {
        const close = p;
        const open = close / Math.exp(s.vol * Math.sqrt(60) * this.gauss());
        const hi = Math.max(open, close) * (1 + Math.abs(this.gauss()) * s.vol * 4);
        const lo = Math.min(open, close) * (1 - Math.abs(this.gauss()) * s.vol * 4);
        out.push({
          openTime: start - (i + 1) * 60_000,
          open,
          high: hi,
          low: lo,
          close,
          volume: 10,
          closed: true,
        });
        p = open;
      }
      s.candles = out.reverse();
    }
  }

  private klines(symbol: string, interval: string, limit: number, endTime?: number): unknown[] {
    const mins = { '1M': 1, '5M': 5, '15M': 15, '30M': 30, '60M': 60, '4H': 240 }[interval];
    if (!mins) throw new MockFail('MARKET_PARAMETER_ERROR', 'interval param error', 200);
    const s = this.sym(symbol);
    const size = mins * 60_000;
    const agg = new Map<number, Candle>();
    for (const c of s.candles) {
      if (endTime !== undefined && c.openTime > endTime) continue;
      const k = Math.floor(c.openTime / size) * size;
      const a = agg.get(k);
      if (!a) agg.set(k, { ...c, openTime: k });
      else {
        a.high = Math.max(a.high, c.high);
        a.low = Math.min(a.low, c.low);
        a.close = c.close;
        a.volume += c.volume;
      }
    }
    const rows = [...agg.values()].sort((a, b) => b.openTime - a.openTime).slice(0, Math.min(limit, 500));
    return rows.map((c) => ({
      time: c.openTime,
      open: fmt(c.open, s.precision),
      high: fmt(c.high, s.precision),
      low: fmt(c.low, s.precision),
      close: fmt(c.close, s.precision),
      volume: String(c.volume),
    }));
  }

  private futuresDetail(b: MockBot): unknown {
    const p = this.sym(b.symbol).precision;
    const price = this.sym(b.symbol).price;
    const lev = b.leverage;
    const liq = b.trend === 'short' ? b.top * (1 + 1 / lev) : b.bottom * (1 - 0.8 / lev);
    return {
      base: b.base,
      quote: b.quote,
      status: b.status,
      createTime: b.createTime,
      buOrderData: {
        status: b.status,
        top: fmt(b.top, p),
        bottom: fmt(b.bottom, p),
        row: b.row,
        gridType: b.gridType,
        trend: b.trend,
        leverage: b.leverage,
        quoteInvestment: String(b.investment),
        position: String(Math.abs(b.position)),
        positionOpenPrice: fmt(b.entry || price, p),
        liquidationPrice: fmt(liq, p),
        pausePrice: b.pausePrice === null ? '' : fmt(b.pausePrice, p),
        triggerResumePriceUp: b.triggerResumeUp === null ? '' : fmt(b.triggerResumeUp, p),
        triggerResumePriceDown: b.triggerResumeDown === null ? '' : fmt(b.triggerResumeDown, p),
        triggerPausePriceUp: b.triggerPauseUp === null ? '' : fmt(b.triggerPauseUp, p),
        triggerPausePriceDown: b.triggerPauseDown === null ? '' : fmt(b.triggerPauseDown, p),
        stopLossEnabled: b.stopLossEnabled,
        stopProfitEnabled: b.stopProfitEnabled,
        gridProfit: b.gridProfit.toFixed(6),
        exchangeOrderPairedCount: b.paired,
        totalFee: b.fees.toFixed(6),
        totalFundingFee: b.funding.toFixed(6),
        fundingFeePayment: Math.min(0, b.funding).toFixed(6),
      },
    };
  }

  private spotDetail(b: MockBot): unknown {
    const p = this.sym(b.symbol).precision;
    return {
      buOrderType: 'spot_grid',
      buOrderId: b.id,
      base: b.base,
      quote: b.quote,
      status: b.status,
      createTime: b.createTime,
      buOrderData: {
        status: b.status,
        top: fmt(b.top, p),
        bottom: fmt(b.bottom, p),
        row: b.row,
        gridType: b.gridType,
        quoteInvestment: String(b.investment),
        gridProfit: b.gridProfit.toFixed(6),
        exchangeOrderPairedCount: b.paired,
        baseAmount: '0.1',
        quoteAmount: '430',
      },
    };
  }

  // ------------------------------------------------------------------ helpers

  private addSymbol(symbol: string, price: number, precision: number, vol: number): void {
    this.syms.set(symbol, { price, vol, drift: 0, driftUntil: 0, precision, candles: [] });
  }

  private bot(
    id: string,
    type: MockBot['type'],
    base: string,
    symbol: string,
    top: number,
    bottom: number,
    row: number,
    gridType: MockBot['gridType'],
    trend: MockBot['trend'],
    leverage: number,
    investment: number,
    createTime: number,
  ): MockBot {
    const price = this.sym(symbol).price;
    const days = (this.clock.now() - createTime) / 86_400_000;
    const paired = Math.round(days * (14 + this.rnd() * 10));
    const b: MockBot = {
      id,
      type,
      base,
      quote: 'USDT',
      symbol,
      top,
      bottom,
      row,
      gridType,
      trend,
      leverage,
      investment,
      createTime,
      status: 'running',
      position: type === 'futures_grid' ? (investment * leverage * 0.3) / price : 0,
      entry: price * 0.995,
      gridProfit: paired * ((investment * leverage) / row) * ((top - bottom) / row / price) * 0.9,
      paired,
      funding: type === 'futures_grid' ? -days * investment * 0.0004 : 0,
      fees: paired * 0.02,
      lastBlock: 0,
      pausePrice: null,
      triggerResumeUp: null,
      triggerResumeDown: null,
      triggerPauseUp: null,
      triggerPauseDown: null,
      stopLossEnabled: true,
      stopProfitEnabled: true,
      pendingUntil: null,
      pendingTarget: null,
    };
    b.lastBlock = Math.floor(gridCoordinate(this.gridOf(b), price));
    return b;
  }

  private gridOf(b: MockBot) {
    return { upper: b.top, lower: b.bottom, rows: b.row, mode: b.gridType };
  }

  private findBot(id: string | undefined, type: MockBot['type']): MockBot {
    const b = this.bots.find((x) => x.id === id && x.type === type);
    if (!b) throw new MockFail('BOT_INVALID_ARGUMENT', 'order not exist', 200);
    return b;
  }

  private sym(symbol: string): SymState {
    const s = this.syms.get(symbol);
    if (!s) throw new MockFail('MARKET_PARAMETER_ERROR', 'symbol error', 200);
    return s;
  }

  private gauss(): number {
    const u = Math.max(1e-12, this.rnd());
    const v = this.rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
}

class MockFail extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly http: number,
  ) {
    super(message);
  }
}

function ok(data: unknown): HttpResponse {
  return { status: 200, body: JSON.stringify({ result: true, data, timestamp: Date.now() }) };
}

function fmt(n: number, p: number): string {
  return n.toFixed(p);
}
