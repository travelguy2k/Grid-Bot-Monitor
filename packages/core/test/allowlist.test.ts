import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_GET_PATHS,
  ALLOWED_POST_FIELDS,
  ALLOWED_POST_PATHS,
  EndpointNotAllowedError,
  PionexClient,
  assertAllowed,
  isAllowedUrl,
} from '../src/index.js';
import { MockClock } from '../src/mock/index.js';
import { nodeSigner } from './helpers.js';

const FORBIDDEN_POSTS = [
  '/api/v1/trade/order',
  '/api/v1/trade/massOrder',
  '/api/v1/bot/orders/futuresGrid/create',
  '/api/v1/bot/orders/futuresGrid/cancel',
  '/api/v1/bot/orders/futuresGrid/adjustParams',
  '/api/v1/bot/orders/futuresGrid/reduce',
  '/api/v1/bot/orders/futuresGrid/addMargin',
  '/api/v1/bot/orders/futuresGrid/reduceMargin',
  '/api/v1/bot/orders/futuresGrid/updateTriggerProfitLoss',
  '/api/v1/bot/orders/spotGrid/create',
  '/api/v1/bot/orders/spotGrid/cancel',
  '/api/v1/bot/orders/spotGrid/profit',
  '/api/v1/bot/orders/smartCopy/create',
  '/api/v1/earn/dual/invest',
  '/api/v1/assets/transfer',
  '/uapi/v1/trade/order',
];

describe('endpoint allowlist', () => {
  it('pins the exact POST paths (adding one must fail this test and be reviewed)', () => {
    expect([...ALLOWED_POST_PATHS].sort()).toEqual([
      '/api/v1/bot/orders/futuresGrid/pause',
      '/api/v1/bot/orders/futuresGrid/pauseCheck',
      '/api/v1/bot/orders/futuresGrid/resume',
      '/api/v1/bot/orders/futuresGrid/resumeCheck',
    ]);
  });

  it('pins the GET paths', () => {
    expect(ALLOWED_GET_PATHS.length).toBe(14);
    for (const p of ALLOWED_GET_PATHS) expect(p).toMatch(/^\/(api|uapi)\/v1\//);
  });

  it.each(FORBIDDEN_POSTS)('blocks POST %s', (p) => {
    expect(() => assertAllowed('POST', p, {})).toThrow(EndpointNotAllowedError);
  });

  it('blocks DELETE and unknown methods', () => {
    expect(() => assertAllowed('DELETE', '/api/v1/trade/order')).toThrow(EndpointNotAllowedError);
    expect(() => assertAllowed('PUT', '/api/v1/bot/orders')).toThrow(EndpointNotAllowedError);
  });

  it('blocks extra fields on allowed POSTs', () => {
    expect(() =>
      assertAllowed('POST', '/api/v1/bot/orders/futuresGrid/pause', {
        buOrderId: 'x',
        mode: 'immediate',
        closeSellModel: 'TO_USDT',
      }),
    ).toThrow();
    expect(() =>
      assertAllowed('POST', '/api/v1/bot/orders/futuresGrid/resume', {
        buOrderId: 'x',
        triggerResumePriceUp: '1',
      }),
    ).not.toThrow();
  });

  it('blocks path tricks and disallowed POST bodies in isAllowedUrl', () => {
    expect(() => assertAllowed('POST', '/api/v1/bot/orders/futuresGrid/pause/../cancel', {})).toThrow();
    expect(() => assertAllowed('GET', '/api/v1/bot/orders?x=1')).toThrow();
    expect(isAllowedUrl('GET', 'https://evil.example/api/v1/bot/orders')).toBe(false);
    expect(isAllowedUrl('GET', 'https://api.pionex.com/api/v1/bot/orders?timestamp=1')).toBe(true);
    expect(isAllowedUrl('GET', 'https://api.pionex.com/api/v1/bot/orders?timestamp=1', '{}')).toBe(false);
    expect(
      isAllowedUrl(
        'POST',
        'https://api.pionex.com/api/v1/bot/orders/futuresGrid/pause?timestamp=1',
        '{"buOrderId":"1","mode":"immediate"}',
      ),
    ).toBe(true);
    expect(
      isAllowedUrl(
        'POST',
        'https://api.pionex.com/api/v1/bot/orders/futuresGrid/pause?timestamp=1',
        '{"buOrderId":"1","closeSellModel":"TO_USDT"}',
      ),
    ).toBe(false);
    expect(
      isAllowedUrl(
        'POST',
        'https://api.pionex.com/api/v1/bot/orders/futuresGrid/pause?timestamp=1',
        'not-json',
      ),
    ).toBe(false);
    expect(
      isAllowedUrl('POST', 'https://api.pionex.com/api/v1/bot/orders/futuresGrid/pause?timestamp=1', '[]'),
    ).toBe(false);
  });

  it('client throws before the transport is called', async () => {
    let calls = 0;
    const client = new PionexClient({
      transport: { request: async () => (calls++, { status: 200, body: '{"result":true,"data":{}}' }) },
      signer: nodeSigner,
      clock: new MockClock(0),
      credentials: { key: 'k', secret: 's' },
    });
    // Reach the private send() on purpose: the guard must hold even below the public methods.
    const raw = client as unknown as { send: (...a: unknown[]) => Promise<unknown> };
    await expect(
      raw.send('POST', '/api/v1/bot/orders/futuresGrid/cancel', {}, { buOrderId: 'x' }, true),
    ).rejects.toThrow(EndpointNotAllowedError);
    expect(calls).toBe(0);
  });

  it('no source file in core names a POST path outside the allowlist', () => {
    const dir = join(__dirname, '../src');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name));
        else if (e.name.endsWith('.ts')) files.push(join(d, e.name));
      }
    };
    walk(dir);
    const posts = new Set<string>();
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/send(?:<[^>]*>)?\('POST',\s*'([^']+)'/g)) posts.add(m[1]!);
    }
    for (const p of posts) expect(ALLOWED_POST_PATHS).toContain(p);
  });
});

describe('personal relay allowlist', () => {
  it('matches the core allowlist exactly', () => {
    const relay = JSON.parse(
      readFileSync(join(__dirname, '../../../tools/personal-relay/allowlist.json'), 'utf8'),
    ) as { get: string[]; post: string[]; postFields: Record<string, string[]> };
    expect([...relay.get].sort()).toEqual([...ALLOWED_GET_PATHS].sort());
    expect([...relay.post].sort()).toEqual([...ALLOWED_POST_PATHS].sort());
    expect(Object.keys(relay.postFields).sort()).toEqual(Object.keys(ALLOWED_POST_FIELDS).sort());
    for (const path of ALLOWED_POST_PATHS) {
      expect([...(relay.postFields[path] ?? [])].sort()).toEqual(
        [...(ALLOWED_POST_FIELDS[path] ?? [])].sort(),
      );
    }
  });
});
