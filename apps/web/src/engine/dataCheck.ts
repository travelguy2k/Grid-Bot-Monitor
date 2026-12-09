import type { HttpRequest, HttpResponse, Transport } from '@gridwatch/core';

/**
 * "Data check": keeps the latest raw Pionex replies (bots, balances, prices) on this device so the
 * user can copy them when numbers look wrong. Never sent anywhere by the app. Account ids are
 * blanked out; the signature and timestamp are dropped from the URL.
 */
const MAX_BODY = 30_000;
const HIDE_KEYS =
  /^(buOrderId|userId|keyId|groupId|copyBotOrderId|copyFrom|strategyId|orderId|clientOrderId|uid|accountId)$/;

const log = new Map<string, { ts: number; status: number; body: unknown }>();

function redact(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = HIDE_KEYS.test(k) ? '(hidden)' : redact(x);
    return out;
  }
  return v;
}

function keyOf(req: HttpRequest): string | null {
  const u = new URL(req.url);
  if (req.method !== 'GET' || u.pathname.includes('/market/klines')) return null;
  if (!/\/api\/v1\/(bot|account|market)\//.test(u.pathname)) return null;
  u.searchParams.delete('timestamp');
  u.searchParams.delete('signature');
  const q = [...u.searchParams.entries()]
    .map(([k, x]) => `${k}=${HIDE_KEYS.test(k) ? '(hidden)' : x}`)
    .join('&');
  return u.pathname + (q ? `?${q}` : '');
}

export function recordingTransport(inner: Transport): Transport {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      const res = await inner.request(req);
      try {
        const k = keyOf(req);
        if (k) {
          let body: unknown = res.body.slice(0, MAX_BODY);
          try {
            body = redact(JSON.parse(res.body));
          } catch {
            // keep the text
          }
          log.set(k, { ts: Date.now(), status: res.status, body });
          if (log.size > 40) log.delete(log.keys().next().value!);
        }
      } catch {
        // Recording must never break a request.
      }
      return res;
    },
  };
}

export function dataCheckText(appView: unknown): string {
  const raw = [...log.entries()].map(([k, v]) => ({ request: k, at: new Date(v.ts).toISOString(), ...v }));
  return JSON.stringify({ app: appView, pionex: raw }, null, 1);
}

export function clearDataCheck(): void {
  log.clear();
}
