import { isAllowedUrl, type HttpRequest, type HttpResponse, type Transport } from '@gridwatch/core';

/**
 * Browser transport. Pionex blocks browser origins, so in a plain browser requests go through the
 * user's own localhost relay. The native shells (Capacitor, macOS) replace this with direct HTTP.
 */
export function relayTransport(relayBase: string): Transport {
  const base = relayBase.replace(/\/$/, '');
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      // Defence in depth: the client already enforces the allowlist; check again at the edge.
      if (!isAllowedUrl(req.method, req.url)) throw new Error(`Blocked: ${req.method} ${req.url}`);
      const url = req.url.replace('https://api.pionex.com', base);
      const res = await fetch(url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
      });
      return { status: res.status, body: await res.text() };
    },
  };
}

export async function relayHealthy(relayBase: string): Promise<boolean> {
  try {
    const r = await fetch(`${relayBase.replace(/\/$/, '')}/health`, { cache: 'no-store' });
    return r.ok;
  } catch {
    return false;
  }
}
