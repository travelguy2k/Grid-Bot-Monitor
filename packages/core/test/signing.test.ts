import { describe, expect, it } from 'vitest';
import vectors from './vectors/signing-vectors.json';
import { canonicalMessage, canonicalQuery, signRequest, signWebSocketUrl } from '../src/index.js';
import { nodeSigner } from './helpers.js';

describe('signing', () => {
  for (const v of vectors.rest) {
    it(v.name, async () => {
      const msg = canonicalMessage(v.method as 'GET', v.path, v.query, v.body ?? undefined);
      expect(msg).toBe(v.message);
      expect(await nodeSigner.hmacSha256Hex(vectors.secret, msg)).toBe(v.signature);
    });
  }

  it('signs the private websocket URL', async () => {
    const url = await signWebSocketUrl(
      nodeSigner,
      { key: vectors.websocket.key, secret: vectors.secret },
      'wss://ws.pionex.com/ws',
      vectors.websocket.timestamp,
    );
    expect(url).toBe(
      `wss://ws.pionex.com/ws?key=${vectors.websocket.key}&timestamp=${vectors.websocket.timestamp}&signature=${vectors.websocket.signature}`,
    );
  });

  it('sorts keys in ASCII order and drops undefined', () => {
    expect(canonicalQuery({ b: 1, A: 2, a: 3, c: undefined, d: null })).toBe('A=2&a=3&b=1');
  });

  it('refuses values that would need URL encoding', () => {
    expect(() => canonicalQuery({ symbol: 'BTC USDT' })).toThrow();
    expect(() => canonicalQuery({ x: 'a&b=c' })).toThrow();
  });

  it('POST: timestamp in the query, compact body signed and sent byte-for-byte', async () => {
    const s = await signRequest(
      nodeSigner,
      { key: 'K', secret: 'S' },
      'https://api.pionex.com',
      'POST',
      '/api/v1/bot/orders/futuresGrid/pause',
      {},
      1700000000000,
      { buOrderId: 'abc', mode: 'immediate' },
    );
    expect(s.url).toBe('https://api.pionex.com/api/v1/bot/orders/futuresGrid/pause?timestamp=1700000000000');
    expect(s.body).toBe('{"buOrderId":"abc","mode":"immediate"}');
    const expected = await nodeSigner.hmacSha256Hex(
      'S',
      `POST/api/v1/bot/orders/futuresGrid/pause?timestamp=1700000000000${s.body}`,
    );
    expect(s.headers['PIONEX-SIGNATURE']).toBe(expected);
    expect(s.headers['Content-Type']).toBe('application/json');
  });
});
