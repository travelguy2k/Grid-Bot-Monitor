import type { HmacSigner } from '../types/index.js';

export type QueryValue = string | number | boolean;
export type Query = Record<string, QueryValue | undefined | null>;

// Pionex signs values unencoded while URLSearchParams would encode them. Restricting values to
// characters that never need encoding makes both readings of the docs produce the same bytes.
const SAFE_VALUE = /^[A-Za-z0-9_.-]*$/;

/** Sorted `k=v&k=v` (ASCII order by key), dropping undefined/null. Throws on values needing encoding. */
export function canonicalQuery(query: Query): string {
  const entries = Object.entries(query).filter(
    (e): e is [string, QueryValue] => e[1] !== undefined && e[1] !== null,
  );
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return entries
    .map(([k, v]) => {
      const s = String(v);
      if (!SAFE_VALUE.test(s) || !SAFE_VALUE.test(k)) {
        throw new Error(`Query parameter ${k} has characters that would need URL encoding`);
      }
      return `${k}=${s}`;
    })
    .join('&');
}

/** `{METHOD}{PATH}?{SORTED_QUERY}{BODY}` exactly as Pionex hashes it. */
export function canonicalMessage(method: 'GET' | 'POST', path: string, query: Query, body?: string): string {
  return `${method}${path}?${canonicalQuery(query)}${body ?? ''}`;
}

/** Compact JSON (no whitespace): the exact bytes that must be both signed and sent. */
export function compactBody(body: Record<string, unknown>): string {
  return JSON.stringify(body);
}

export interface SignedRequest {
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export async function signRequest(
  signer: HmacSigner,
  creds: { key: string; secret: string },
  baseUrl: string,
  method: 'GET' | 'POST',
  path: string,
  query: Query,
  timestamp: number,
  body?: Record<string, unknown>,
): Promise<SignedRequest> {
  const q = { ...query, timestamp };
  const bodyStr = body ? compactBody(body) : undefined;
  const signature = await signer.hmacSha256Hex(creds.secret, canonicalMessage(method, path, q, bodyStr));
  const headers: Record<string, string> = { 'PIONEX-KEY': creds.key, 'PIONEX-SIGNATURE': signature };
  if (bodyStr !== undefined) headers['Content-Type'] = 'application/json';
  return {
    url: `${baseUrl}${path}?${canonicalQuery(q)}`,
    headers,
    ...(bodyStr !== undefined ? { body: bodyStr } : {}),
  };
}

/** Private WebSocket URL: sign `/ws?key=..&timestamp=..websocket_auth`. */
export async function signWebSocketUrl(
  signer: HmacSigner,
  creds: { key: string; secret: string },
  wsBase: string,
  timestamp: number,
): Promise<string> {
  const q = canonicalQuery({ key: creds.key, timestamp });
  const signature = await signer.hmacSha256Hex(creds.secret, `/ws?${q}websocket_auth`);
  return `${wsBase}?${q}&signature=${signature}`;
}
