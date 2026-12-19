import { EndpointNotAllowedError } from './errors.js';

/**
 * The only requests GridWatch can ever send to Pionex. Everything else (orders, bot create /
 * cancel / adjust / reduce / margin, transfers, earn) throws before a request is built.
 *
 * Pionex has no permission narrower than "Bot trading" for pause/resume, and that permission
 * also allows creating and cancelling bots, so this list is the real safety net.
 * Any change to it must be reviewed: test/allowlist.test.ts pins the exact contents.
 */
export const ALLOWED_GET_PATHS: readonly string[] = Object.freeze([
  // private, read-only
  '/api/v1/bot/orders',
  '/api/v1/bot/orders/futuresGrid/order',
  '/api/v1/bot/orders/spotGrid/order',
  '/api/v1/account/balances',
  '/api/v1/wallet/balancesFull',
  '/uapi/v1/trade/fundingFee',
  // public market data
  '/api/v1/common/symbols',
  '/api/v1/market/tickers',
  '/api/v1/market/bookTickers',
  '/api/v1/market/trades',
  '/api/v1/market/klines',
  '/api/v1/market/indexes',
  '/api/v1/market/fundingRates',
  '/api/v1/market/markKlines',
]);

export const ALLOWED_POST_PATHS: readonly string[] = Object.freeze([
  '/api/v1/bot/orders/futuresGrid/pauseCheck',
  '/api/v1/bot/orders/futuresGrid/pause',
  '/api/v1/bot/orders/futuresGrid/resumeCheck',
  '/api/v1/bot/orders/futuresGrid/resume',
]);

/** Fields each POST may carry. Anything else is refused, so a pause can't be smuggled into a different action. */
export const ALLOWED_POST_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  '/api/v1/bot/orders/futuresGrid/pauseCheck': [
    'buOrderId',
    'mode',
    'triggerPausePriceUp',
    'triggerPausePriceDown',
  ],
  '/api/v1/bot/orders/futuresGrid/pause': [
    'buOrderId',
    'mode',
    'stopProfitEnabled',
    'stopLossEnabled',
    'triggerPausePriceUp',
    'triggerPausePriceDown',
  ],
  '/api/v1/bot/orders/futuresGrid/resumeCheck': ['buOrderId'],
  '/api/v1/bot/orders/futuresGrid/resume': [
    'buOrderId',
    'triggerResumePriceUp',
    'triggerResumePriceDown',
    'isResumeImmediate',
  ],
});

export function assertAllowed(method: string, path: string, body?: Record<string, unknown>): void {
  if (path.includes('?') || path.includes('#') || path.includes('..'))
    throw new EndpointNotAllowedError(method, path);
  if (method === 'GET') {
    if (!ALLOWED_GET_PATHS.includes(path)) throw new EndpointNotAllowedError(method, path);
    if (body !== undefined) throw new EndpointNotAllowedError(method, path);
    return;
  }
  if (method === 'POST') {
    if (!ALLOWED_POST_PATHS.includes(path)) throw new EndpointNotAllowedError(method, path);
    const fields = ALLOWED_POST_FIELDS[path] ?? [];
    for (const k of Object.keys(body ?? {})) {
      if (!fields.includes(k)) throw new EndpointNotAllowedError(method, `${path} (field ${k})`);
    }
    return;
  }
  throw new EndpointNotAllowedError(method, path);
}

export function isAllowedUrl(method: string, url: string, rawBody?: string): boolean {
  const m = /^https:\/\/api\.pionex\.com(\/[^?#]*)(\?[^#]*)?$/.exec(url);
  if (!m || !m[1]) return false;
  try {
    let body: Record<string, unknown> | undefined;
    if (method === 'POST') {
      if (rawBody === undefined) {
        body = {};
      } else {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
        body = parsed as Record<string, unknown>;
      }
    } else if (rawBody !== undefined) {
      return false;
    }
    assertAllowed(method, m[1], body);
    return true;
  } catch {
    return false;
  }
}
