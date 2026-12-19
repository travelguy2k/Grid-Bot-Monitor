#!/usr/bin/env node
// GridWatch personal relay: OPTIONAL, runs only on your own computer, off by default.
//
// Why: Pionex does not allow browser pages to call its API or price feed (no CORS, and the
// WebSocket rejects browser origins). The Android and Mac apps don't need this. Use it only to
// run the browser version against your real key on your own machine.
//
// What it does:
//   - Listens on 127.0.0.1 only (not reachable from other devices).
//   - Forwards REST calls to https://api.pionex.com for the same allowlist the app enforces.
//     Requests are signed in the browser; the relay never sees your API secret.
//   - Streams public trades as Server-Sent Events: GET /stream?symbol=XRP_USDT_PERP
//   - Adds CORS headers for ONE origin (default http://localhost:5173).
//   - Logs nothing about requests or responses.
//
// Run:  node tools/personal-relay/relay.mjs [--port 8788] [--origin http://localhost:5173]
// Needs Node 22+ (built-in fetch and WebSocket). No dependencies.

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const allow = JSON.parse(readFileSync(join(here, 'allowlist.json'), 'utf8'));

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const PORT = Number(arg('port', process.env.GRIDWATCH_RELAY_PORT ?? 8788));
const ORIGIN = arg('origin', process.env.GRIDWATCH_RELAY_ORIGIN ?? 'http://localhost:5173');
const HOST = '127.0.0.1';
const UPSTREAM = 'https://api.pionex.com';
const WS_PUBLIC = 'wss://ws.pionex.com/wsPub';
const SYMBOL = /^[A-Z0-9]{1,20}_[A-Z0-9]{1,10}(_PERP)?$/;
const LOCAL_HOST = /^(127\.0\.0\.1|localhost)(:\d+)?$/i;

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', ORIGIN);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'PIONEX-KEY, PIONEX-SIGNATURE, Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
}

function deny(res, status, msg) {
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ result: false, code: 'RELAY_DENIED', message: msg }));
}

export function isAllowed(method, path) {
  if (path.includes('..')) return false;
  if (method === 'GET') return allow.get.includes(path);
  if (method === 'POST') return allow.post.includes(path);
  return false;
}

export function isAllowedBody(path, rawBody) {
  const fields = allow.postFields?.[path];
  if (!fields || typeof rawBody !== 'string') return false;
  let parsed;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  return Object.keys(parsed).every((k) => fields.includes(k));
}

async function readBody(req, limit = 4096) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function stream(req, res, symbol) {
  cors(res);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  let ws;
  let closed = false;
  let backoff = 1000;
  const connect = () => {
    if (closed) return;
    ws = new WebSocket(WS_PUBLIC);
    ws.onopen = () => {
      backoff = 1000;
      ws.send(JSON.stringify({ op: 'SUBSCRIBE', topic: 'TRADE', symbol }));
    };
    ws.onmessage = (e) => {
      const text = String(e.data);
      if (text.includes('"PING"')) {
        ws.send(text.replace('PING', 'PONG'));
        return;
      }
      res.write(`data: ${text}\n\n`);
    };
    ws.onclose = () => {
      if (!closed) setTimeout(connect, (backoff = Math.min(backoff * 2, 30_000)));
    };
    ws.onerror = () => ws.close();
  };
  connect();
  const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 25_000);
  req.on('close', () => {
    closed = true;
    clearInterval(keepAlive);
    try {
      ws?.close();
    } catch {
      // already closed
    }
  });
}

export function createRelay() {
  return createServer(async (req, res) => {
    const host = req.headers.host;
    if (host && !LOCAL_HOST.test(host)) return deny(res, 403, `Host ${host} is not allowed`);
    const origin = req.headers.origin;
    if (origin && origin !== ORIGIN)
      return deny(res, 403, `Origin ${origin} is not allowed. Start the relay with --origin ${origin}`);
    const url = new URL(req.url ?? '/', `http://${HOST}`);

    if (req.method === 'OPTIONS') {
      cors(res);
      res.writeHead(204);
      return res.end();
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      cors(res);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"ok":true}');
    }
    if (req.method === 'GET' && url.pathname === '/stream') {
      const symbol = url.searchParams.get('symbol') ?? '';
      if (!SYMBOL.test(symbol)) return deny(res, 400, 'Bad symbol');
      return stream(req, res, symbol);
    }
    if (!isAllowed(req.method, url.pathname))
      return deny(res, 403, `${req.method} ${url.pathname} is not on the GridWatch allowlist`);

    try {
      const headers = {};
      for (const h of ['pionex-key', 'pionex-signature', 'content-type'])
        if (req.headers[h]) headers[h] = req.headers[h];
      const body = req.method === 'POST' ? await readBody(req) : undefined;
      if (req.method === 'POST' && !isAllowedBody(url.pathname, body))
        return deny(res, 403, `POST ${url.pathname} body is not on the GridWatch allowlist`);
      const upstream = await fetch(`${UPSTREAM}${url.pathname}${url.search}`, {
        method: req.method,
        headers,
        body,
      });
      const text = await upstream.text();
      cors(res);
      res.writeHead(upstream.status, {
        'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
      });
      res.end(text);
    } catch (e) {
      deny(res, 502, `Could not reach Pionex: ${e.message}`);
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  createRelay().listen(PORT, HOST, () => {
    console.log(
      `GridWatch personal relay on http://${HOST}:${PORT} (allowing origin ${ORIGIN}). Ctrl+C to stop.`,
    );
  });
}
