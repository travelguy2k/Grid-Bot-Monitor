import type { Page } from '@playwright/test';

/** Open the demo with a clean device and wait until prices are live. */
export async function openDemo(page: Page, theme: 'dark' | 'light' = 'dark'): Promise<void> {
  await page.goto('/');
  await page.evaluate(async () => {
    await new Promise<void>((res) => {
      const r = indexedDB.deleteDatabase('gridwatch');
      r.onsuccess = r.onerror = r.onblocked = () => res();
    });
  });
  await page.goto('/');
  await page.getByTestId('start-demo').click();
  if (theme === 'light') await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  await page.getByTestId('connection').getByText('Demo · live').waitFor({ timeout: 20_000 });
  // Let candles seed and a few price ticks arrive so the gauge and Stoch chips settle.
  await page.waitForTimeout(3_000);
}

/** Press and hold a hold-to-confirm button. */
export async function hold(page: Page, testId: string, ms = 1_300): Promise<void> {
  const el = page.getByTestId(testId);
  // Centre it: scrollIntoViewIfNeeded can leave it under the fixed tab bar.
  await el.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const b = (await el.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}
