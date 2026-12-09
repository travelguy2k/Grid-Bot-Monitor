import { expect, test } from '@playwright/test';
import { openDemo } from './helpers';

/**
 * Privacy: in demo mode the app must make no request to any other origin at all.
 * In key mode the only allowed hosts are Pionex (via the user's own localhost relay) and a
 * push service the user configured; that path is covered by the core allowlist tests.
 */
test('demo mode contacts no third party', async ({ page }) => {
  const foreign: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol === 'data:' || u.protocol === 'blob:') return;
    if (u.host !== 'localhost:4173') foreign.push(r.url());
  });
  await openDemo(page);
  for (const tab of ['bots', 'history', 'alerts', 'settings', 'overview'] as const)
    await page.getByTestId(`tab-${tab}`).click();
  await page.getByTestId('bot-card-XRP').getByRole('button', { name: 'XRP details' }).click();
  await page.waitForTimeout(2_500);
  expect(foreign).toEqual([]);
});

test('strict CSP is present and limits connections', async ({ page }) => {
  await page.goto('/');
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toBeTruthy();
  const connect = csp!
    .split(';')
    .map((s) => s.trim())
    .find((s) => s.startsWith('connect-src'))!;
  const hosts = connect.split(/\s+/).slice(1);
  for (const h of hosts)
    expect(["'self'", 'https://api.pionex.com', 'wss://ws.pionex.com', 'http://127.0.0.1:8788']).toContain(h);
  expect(csp).toContain("script-src 'self'");
  expect(csp).not.toMatch(/(^|\s)'unsafe-eval'/);
});

test('key mode: secret never stored or sent in plain text; only the local relay is contacted', async ({
  page,
}) => {
  const SECRET = 'S3cr3t-should-never-leave-the-device-0123456789';
  const KEY = 'test-api-key-abc';
  const seen: { url: string; headers: Record<string, string>; body: string | null }[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol === 'data:' || u.protocol === 'blob:' || u.host === 'localhost:4173') return;
    seen.push({ url: r.url(), headers: r.headers(), body: r.postData() });
  });
  // Stand-in for the personal relay: healthy, but Pionex answers with an error (no network here).
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET, POST',
  };
  await page.route('http://127.0.0.1:8788/**', (route) => {
    const url = route.request().url();
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.endsWith('/health')) return route.fulfill({ status: 200, body: '{"ok":true}', headers: cors });
    return route.fulfill({ status: 502, body: '{"error":"upstream unreachable"}', headers: cors });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect a key' }).click();
  await page.getByRole('button', { name: 'Check relay' }).click();
  await page.getByText('Relay found.').waitFor();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel('API key').fill(KEY);
  await page.getByLabel('API secret').fill(SECRET);
  await page.getByLabel('Passphrase', { exact: true }).fill('correct horse battery');
  await page.getByLabel('Repeat passphrase').fill('correct horse battery');
  await page.getByRole('button', { name: 'Save and connect' }).click();
  await page.getByTestId('overview').waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1_500);

  // Everything stored on the device, dumped raw.
  const dump = await page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        const open = indexedDB.open('gridwatch');
        open.onsuccess = () => {
          const d = open.result;
          const names = [...d.objectStoreNames];
          const tx = d.transaction(names, 'readonly');
          const out: unknown[] = [];
          let left = names.length;
          for (const n of names) {
            const req = tx.objectStore(n).getAll();
            req.onsuccess = () => {
              out.push(req.result);
              if (--left === 0) resolve(JSON.stringify(out) + JSON.stringify(localStorage) + document.cookie);
            };
          }
        };
      }),
  );
  expect(dump).toContain(KEY.slice(0, 6)); // the profile exists…
  expect(dump).not.toContain(SECRET); // …but the secret is only in the encrypted envelope

  expect(seen.length).toBeGreaterThan(1);
  for (const r of seen) {
    expect(new URL(r.url).host).toBe('127.0.0.1:8788');
    const all = r.url + JSON.stringify(r.headers) + (r.body ?? '');
    expect(all).not.toContain(SECRET);
  }
  // Signed requests carry the key and a signature, never the secret.
  expect(
    seen.some(
      (r) => r.headers['pionex-key'] === KEY && /^[0-9a-f]{64}$/.test(r.headers['pionex-signature'] ?? ''),
    ),
  ).toBe(true);
});
