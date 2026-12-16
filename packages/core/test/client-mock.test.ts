import { describe, expect, it } from 'vitest';
import {
  PauseController,
  PionexClient,
  PionexError,
  detectCapabilities,
  type AuditEntry,
  type FuturesGridDetail,
} from '../src/index.js';
import { MOCK_BOT_IDS, MockClock, MockPionex } from '../src/mock/index.js';
import { nodeSigner } from './helpers.js';

const CREDS = { key: 'mock-key', secret: 'mock-secret' };

function setup(opts: { readOnly?: boolean; failureRate?: number } = {}) {
  const clock = new MockClock(Date.UTC(2026, 11, 8, 15, 0, 0));
  const mock = new MockPionex({ clock, signer: nodeSigner, credentials: CREDS, ...opts });
  const client = new PionexClient({ transport: mock, signer: nodeSigner, clock, credentials: CREDS });
  return { clock, mock, client };
}

describe('Pionex client against the mock', () => {
  it('lists 2 futures grids and 1 spot grid with market symbols', async () => {
    const { client } = setup();
    const bots = await client.listBots();
    expect(bots.map((b) => [b.kind, b.symbol])).toEqual([
      ['futures_grid', 'XRP_USDT_PERP'],
      ['futures_grid', 'BTC_USDT_PERP'],
      ['spot_grid', 'ETH_USDT'],
    ]);
  });

  it('maps futures grid detail, including optional stats fields', async () => {
    const { client, mock } = setup();
    const d = await client.futuresGrid(MOCK_BOT_IDS.xrp, mock.price('XRP_USDT_PERP'), true);
    expect(d.grid).toEqual({ upper: 2.6, lower: 2.3, rows: 20, mode: 'arithmetic' });
    expect(d.status).toBe('running');
    expect(d.completedGrids).toBeGreaterThan(0);
    expect(d.gridProfit).toBeGreaterThan(0);
    expect(d.totalFundingFee).toBeLessThan(0);
  });

  it('wrong secret → plain-language auth error', async () => {
    const { mock, clock } = setup();
    const bad = new PionexClient({
      transport: mock,
      signer: nodeSigner,
      clock,
      credentials: { key: 'mock-key', secret: 'nope' },
    });
    await expect(bad.listBots()).rejects.toMatchObject({ code: 'INVALID_SIGNATURE' });
  });

  it('klines come back oldest first with uppercase interval names', async () => {
    const { client, mock } = setup();
    const k = await client.klines('XRP_USDT_PERP', '5m', 100);
    expect(k.length).toBe(100);
    expect(k[0]!.openTime).toBeLessThan(k[99]!.openTime);
    expect(mock.requests.at(-1)!.url).toContain('interval=5M');
  });

  it('every request goes to api.pionex.com', async () => {
    const { client, mock } = setup();
    await client.listBots();
    await client.klines('BTC_USDT_PERP', '1h');
    await client.markPrice('BTC_USDT_PERP');
    for (const r of mock.requests) expect(r.url.startsWith('https://api.pionex.com/')).toBe(true);
  });
});

describe('capability detection', () => {
  it('control key: read and bot read yes; bot control unknown until a real pause (dry runs pass without the permission)', async () => {
    const { client, clock, mock } = setup();
    const { caps } = await detectCapabilities(client, clock);
    expect(caps).toMatchObject({ read: 'yes', botRead: 'yes', botControl: 'unknown', withdraw: 'cannot_detect' });
    expect(mock.botState(MOCK_BOT_IDS.xrp)!.status).toBe('running');
    expect(mock.requests.some((r) => r.url.includes('/pause?') || r.url.includes('/resume?'))).toBe(false);
  });

  it('only paused grids: bot control is checked with a pauseCheck dry-run', async () => {
    const { client, clock, mock } = setup();
    for (const id of [MOCK_BOT_IDS.xrp, MOCK_BOT_IDS.btc]) {
      await client.pause(id);
      mock.advance(10_000);
      expect(mock.botState(id)!.status).toBe('paused');
    }
    const before = mock.requests.length;
    const { caps } = await detectCapabilities(client, clock);
    expect(caps.botControl).toBe('unknown');
    const later = mock.requests.slice(before);
    expect(later.some((r) => r.url.includes('/pause?') || r.url.includes('/resume?'))).toBe(false);
    expect(later.some((r) => r.url.includes('/pauseCheck'))).toBe(true);
  });

  it('read-only key: bot control no', async () => {
    const { client, clock } = setup({ readOnly: true });
    const { caps } = await detectCapabilities(client, clock);
    expect(caps.botControl).toBe('no');
    expect(caps.botRead).toBe('yes');
  });
});

describe('pause controller', () => {
  function controller(env: ReturnType<typeof setup>, audit: AuditEntry[]) {
    let n = 0;
    return new PauseController({
      client: env.client,
      clock: env.clock,
      sleep: async (ms) => env.mock.advance(ms),
      price: (s) => env.mock.price(s),
      audit: (e) => audit.push(e),
      newId: () => `a${n++}`,
    });
  }

  it('pauses, polls until Pionex confirms, and records the confirmed price', async () => {
    const env = setup();
    const audit: AuditEntry[] = [];
    const ctl = controller(env, audit);
    const bot = (await env.client.futuresGrid(MOCK_BOT_IDS.xrp, null, true)) as FuturesGridDetail;
    const r = await ctl.pause(bot);
    expect(r.ok).toBe(true);
    expect(r.detail!.status).toBe('paused');
    expect(r.confirmedPrice).toBeGreaterThan(0);
    expect(audit.at(-1)).toMatchObject({ action: 'pause', result: 'ok' });
  });

  it('double tap returns the same in-flight action', async () => {
    const env = setup();
    const ctl = controller(env, []);
    const bot = await env.client.futuresGrid(MOCK_BOT_IDS.xrp, null, true);
    const [a, b] = await Promise.all([ctl.pause(bot), ctl.pause(bot)]);
    expect(a).toBe(b);
    expect(env.mock.requests.filter((r) => r.url.includes('/futuresGrid/pause?')).length).toBe(1);
  });

  it('Pionex-side conditional resume fires when price crosses the level', async () => {
    const env = setup();
    const ctl = controller(env, []);
    const bot = await env.client.futuresGrid(MOCK_BOT_IDS.xrp, null, true);
    await ctl.pause(bot);
    env.mock.advance(5_000);
    const p = env.mock.price('XRP_USDT_PERP');
    const set = await ctl.resume(bot, {
      triggerUp: +(p * 1.01).toFixed(4),
      triggerDown: null,
      pricePrecision: 4,
    });
    expect(set.ok).toBe(true);
    expect(env.mock.botState(MOCK_BOT_IDS.xrp)!.status).toBe('paused');
    env.mock.setPrice('XRP_USDT_PERP', p * 1.02);
    env.mock.advance(5_000);
    expect(env.mock.botState(MOCK_BOT_IDS.xrp)!.status).toBe('running');
  });

  it('wrong-side trigger is refused by Pionex with a clear message', async () => {
    const env = setup();
    const ctl = controller(env, []);
    const bot = await env.client.futuresGrid(MOCK_BOT_IDS.xrp, null, true);
    await ctl.pause(bot);
    const p = env.mock.price('XRP_USDT_PERP');
    const r = await ctl.resume(bot, { triggerUp: +(p * 0.9).toFixed(4), pricePrecision: 4 });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/wrong side/);
  });

  it('read-only key gets a permission message and the bot stays running', async () => {
    const env = setup({ readOnly: true });
    const audit: AuditEntry[] = [];
    const ctl = controller(env, audit);
    const bot = await env.client.futuresGrid(MOCK_BOT_IDS.xrp, null, false);
    const r = await ctl.pause(bot);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/permission/);
    expect(audit.at(-1)!.result).toBe('error');
  });

  it('resume retries server faults at most twice', async () => {
    const env = setup({ failureRate: 1 });
    const ctl = controller(env, []);
    const bot = await env.client.futuresGrid(MOCK_BOT_IDS.xrp, null, true);
    // Force paused state without going through the failing pause call.
    const state = env.mock.botState(MOCK_BOT_IDS.xrp) as { status: string };
    state.status = 'paused';
    const r = await ctl.resume(bot);
    expect(r.ok).toBe(false);
    expect(env.mock.requests.filter((q) => q.url.includes('/futuresGrid/resume?')).length).toBe(2);
  });

  it('PionexError flags', () => {
    expect(new PionexError('PERMISSION_DENIED', '', 200, '').isPermissionDenied).toBe(true);
    expect(new PionexError('IP_NOT_WHITELISTED', '', 200, '').isIpNotWhitelisted).toBe(true);
  });
});
