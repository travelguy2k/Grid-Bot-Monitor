import { expect, test } from '@playwright/test';
import { hold, openDemo } from './helpers';

/** Phone-first screenshots: 360 / 390 / 430 wide, dark and light, plus 130% text. */
const WIDTHS = [360, 390, 430];
const OUT = 'e2e/screenshots';

for (const width of WIDTHS) {
  for (const theme of ['dark', 'light'] as const) {
    test(`overview ${width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await openDemo(page, theme);
      await page.screenshot({ path: `${OUT}/overview-${width}-${theme}.png` });
      // Nothing may overflow sideways on a phone.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      // Touch targets: every visible button is at least 32px tall (primary controls are 48+).
      const small = await page.evaluate(
        () =>
          [...document.querySelectorAll('main button')]
            .map((b) => b.getBoundingClientRect())
            .filter((r) => r.width > 0 && r.height > 0 && r.height < 32).length,
      );
      expect(small).toBe(0);
    });
  }
}

test('large text (130%) at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  await page.addStyleTag({ content: 'html { font-size: 130% !important; } body { zoom: 1.3; }' });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/overview-390-text130.png` });
});

test('every tab renders at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  for (const tab of ['bots', 'history', 'alerts', 'settings'] as const) {
    await page.getByTestId(`tab-${tab}`).click();
    await expect(page.getByTestId(tab)).toBeVisible();
    await page.screenshot({ path: `${OUT}/tab-${tab}-390.png` });
  }
});

test('pause sheet, quick pause with undo-able toast, then resume', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  await page.getByTestId('pause-XRP').click();
  await expect(page.getByTestId('pause-sheet')).toBeVisible();
  const resumeBtns = await page
    .getByRole('group', { name: 'Auto-resume options' })
    .getByRole('button')
    .allTextContents();
  expect(resumeBtns).toEqual(['None', 'Price', 'Grids', '%', 'Stoch RSI', 'Timer']);
  await page.getByRole('button', { name: 'Price', exact: true }).click();
  await page.getByRole('button', { name: '±1%' }).click();
  await expect(page.getByTestId('plan-summary')).toContainText('Pionex watches it');
  await page.screenshot({ path: `${OUT}/sheet-pause-390.png` });
  await page.keyboard.press('Escape');

  await hold(page, 'quick-XRP');
  await expect(page.getByTestId('toast')).toContainText('Paused XRP · resumes on', { timeout: 15_000 });
  await expect(page.getByTestId('paused-panel')).toBeVisible();
  await expect(page.getByTestId('bot-card-XRP').getByTestId('paused-counter')).toBeVisible();
  await expect(page.getByTestId('bot-card-XRP').getByTestId('paused-stoch-marker-5m')).toHaveAttribute(
    'data-dir',
    /up|down|flat/,
    { timeout: 15_000 },
  );
  await page
    .getByTestId('bot-card-XRP')
    .getByTestId('paused-stoch')
    .screenshot({ path: `${OUT}/paused-stoch-390.png` });
  await page.screenshot({ path: `${OUT}/quick-paused-390.png` });

  await page.getByTestId('resume-XRP').click();
  await expect(page.getByTestId('resume-sheet')).toBeVisible();
  await page.screenshot({ path: `${OUT}/sheet-resume-390.png` });
  await hold(page, 'confirm-resume');
  await expect(page.getByTestId('bot-card-XRP').getByText('Running')).toBeVisible({ timeout: 15_000 });
});

test('custom pause: 4 saved profiles, multi-trigger grids + presets, arrows, Instant', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  await hold(page, 'quick-XRP', 120);
  const sheet = page.getByTestId('quick-sheet');
  await expect(sheet).toBeVisible();
  // All 4 saved trigger profiles are available: Price, Grids, %, Stoch RSI.
  for (const slot of ['price', 'grids', 'pct', 'stoch']) {
    await expect(sheet.getByTestId(`profile-tab-${slot}`)).toBeVisible();
  }
  await sheet.getByTestId('profile-tab-grids').click();
  await expect(sheet.getByTestId('grids-value')).toHaveText('2');
  await sheet.getByRole('button', { name: '±5 grids' }).click();
  await expect(sheet.getByTestId('grids-value')).toHaveText('5');
  await expect(sheet.getByTestId('grid-pause-preview')).toContainText('rises 5 grids');
  await expect(sheet.getByTestId('grid-pause-preview')).toContainText('drops 5 grids');
  await sheet.getByTestId('grids-up').click();
  await expect(sheet.getByTestId('grids-value')).toHaveText('6');
  await sheet.getByTestId('grids-down').click();
  await sheet.getByTestId('grids-down').click();
  await expect(sheet.getByTestId('grids-value')).toHaveText('4');
  await expect(sheet.getByTestId('grid-pause-preview')).toContainText('rises 4 grids');
  await expect(sheet.getByTestId('grid-pause-preview')).toContainText('drops 4 grids');
  await sheet.getByRole('button', { name: 'Next line' }).click();
  await expect(sheet.getByTestId('grids-value')).toHaveText('1');
  await expect(sheet.getByTestId('grids-down')).toBeDisabled();
  await expect(sheet.getByTestId('grid-pause-preview')).toContainText('rises 1 grid');
  await expect(sheet.getByTestId('grid-pause-preview')).toContainText('drops 1 grid');
  await sheet.getByRole('button', { name: '±10 grids' }).click();
  // Multiple triggers can be combined inside a saved profile (e.g. Grids + Stoch RSI).
  await sheet.getByRole('group', { name: 'Auto-resume options' }).getByRole('button', { name: 'Stoch RSI' }).click();
  await expect(sheet.getByTestId('stoch-panel')).toBeVisible();
  await page.screenshot({ path: `${OUT}/quick-grids-390.png` });
  await hold(page, 'confirm-quick');
  await expect(page.getByTestId('toast')).toContainText('Paused XRP · resumes on ±10g + Stoch', {
    timeout: 15_000,
  });
});

test('a short tap never pauses', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  await hold(page, 'quick-XRP', 120);
  // A tap opens the options sheet instead of pausing.
  await expect(page.getByTestId('quick-sheet')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(3_500);
  await expect(page.getByTestId('bot-card-XRP').getByText('Running')).toBeVisible();
});

test('running gauge: three Stoch RSI arcs replace the chips; coins today top right', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page, 'dark');
  const card = page.getByTestId('bot-card-XRP');
  const arcs = card.getByTestId('stoch-arcs');
  for (const tf of ['1h', '5m', '15m']) await expect(arcs.getByTestId(`stoch-arc-${tf}`)).toBeVisible();
  await expect(card.getByTestId('stoch-chip-15m')).toHaveCount(0);
  await expect(card.getByTestId('tokens-today')).toBeVisible();
  await expect(card.getByTestId('apr-stat')).toBeVisible();
  await page.screenshot({ path: `${OUT}/gauge-three-arcs-390.png` });
});

test('widget previews', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  await page.getByTestId('tab-settings').click();
  await page.getByTestId('widgets').scrollIntoViewIfNeeded();
  await page.getByTestId('widgets').screenshot({ path: `${OUT}/widgets-android.png` });
  await page.getByRole('radio', { name: 'macOS' }).click();
  await page.getByTestId('widgets').screenshot({ path: `${OUT}/widgets-mac.png` });
});

test('pause at grid lines (customizable count), then resume at next grid line', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  await page.getByTestId('pause-XRP').click();
  await page.getByRole('radio', { name: 'At grid lines' }).click();
  await expect(page.getByTestId('line-grids-value')).toHaveText('1');
  await page.getByTestId('line-grids-up').click();
  await expect(page.getByTestId('line-grids-value')).toHaveText('2');
  await page.getByTestId('line-grids-down').click();
  await expect(page.getByTestId('line-grids-value')).toHaveText('1');
  await expect(page.getByTestId('line-pause-preview')).toContainText('buy line');
  await expect(page.getByTestId('line-pause-preview')).toContainText('sell line');
  await page.screenshot({ path: `${OUT}/sheet-pause-line-390.png` });
  await hold(page, 'confirm-pause');
  await expect(page.getByTestId('next-line-XRP')).toContainText('Armed');
  await page.screenshot({ path: `${OUT}/card-armed-390.png` });
  // Push price through the next line in the demo: the armed pause fires.
  await page.getByRole('button', { name: 'XRP spike +3%' }).click();
  await expect(page.getByTestId('paused-panel')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('paused-panel').click();
  await expect(page.getByTestId('trigger-sheet')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByTestId('resume-XRP').click();
  await hold(page, 'resume-next-line');
  // Pionex holds the trigger, or (the demo spike still running) it has already fired and resumed.
  await expect(
    page
      .getByTestId('paused-panel')
      .filter({ hasText: 'Pionex is watching' })
      .or(page.getByTestId('pause-XRP')),
  ).toBeVisible({ timeout: 15_000 });
  // The pause is in History → Pauses.
  await page.getByTestId('tab-history').click();
  await page.getByRole('radio', { name: 'Pauses' }).click();
  await expect(page.getByTestId('pause-episode').first()).toContainText('XRP');
  await page.screenshot({ path: `${OUT}/history-pauses-390.png` });
});

test('card: hold Next line to arm a pause at the next grid line', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  await expect(page.getByTestId('next-line-XRP')).toContainText('Next line');
  await page.getByTestId('bot-card-XRP').getByTestId('control-row').scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 200);
  await page
    .getByTestId('bot-card-XRP')
    .getByTestId('control-row')
    .screenshot({ path: `${OUT}/control-row-390.png` });
  await hold(page, 'next-line-XRP');
  await expect(page.getByTestId('next-line-XRP')).toContainText('Armed');
  await expect(page.getByTestId('next-line-XRP')).toContainText('↓');
  await expect(page.getByTestId('next-line-XRP')).toContainText('↑');
});

test('alerts: the red dot clears once the Alerts tab has been opened', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  // A Pionex pause trigger that fires raises an alert.
  await hold(page, 'next-line-XRP');
  await expect(page.getByTestId('next-line-XRP')).toContainText('Armed');
  await page.getByRole('button', { name: 'XRP spike +3%' }).click();
  const dot = page.locator('[data-testid="tab-alerts"] [aria-label$="new alerts"]');
  await expect(dot).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('tab-alerts').click();
  await expect(dot).toHaveCount(0);
  await page.getByTestId('tab-overview').click();
  await expect(dot).toHaveCount(0);
});

test('stoch rsi: combined extremes (5/95) and early turn up/down toggles', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  await page.getByTestId('pause-XRP').click();
  const sheet = page.getByTestId('pause-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('group', { name: 'Auto-resume options' }).getByRole('button', { name: 'Stoch RSI' }).click();
  const select = sheet.getByTestId('stoch-condition-select');
  await select.selectOption('k_level_band');
  await expect(sheet.getByTestId('stoch-low-toggle')).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByTestId('stoch-high-toggle')).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByTestId('stoch-low-value')).toHaveText('5');
  await expect(sheet.getByTestId('stoch-high-value')).toHaveText('95');
  await expect(sheet.getByTestId('plan-summary')).toContainText('≤ 5 or ≥ 95');
  // Uncheck the high side -> single-sided %K <= 5
  await sheet.getByTestId('stoch-high-toggle').click();
  await expect(sheet.getByTestId('stoch-high-toggle')).toHaveAttribute('aria-checked', 'false');
  await expect(sheet.getByTestId('plan-summary')).toContainText('%K <= 5');
  // Switch to Early turn (%K/%D cross) -> both up & down checked with 5 / 95 preset available
  await select.selectOption('early_turn');
  await expect(sheet.getByTestId('stoch-low-toggle')).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByTestId('stoch-high-toggle')).toHaveAttribute('aria-checked', 'true');
  await sheet.getByRole('button', { name: '5 / 95' }).click();
  await expect(sheet.getByTestId('stoch-low-value')).toHaveText('5');
  await expect(sheet.getByTestId('stoch-high-value')).toHaveText('95');
  await expect(sheet.getByTestId('plan-summary')).toContainText('early turn (5/95)');
  // Uncheck the low side -> Early turn down only
  await sheet.getByTestId('stoch-low-toggle').click();
  await expect(sheet.getByTestId('plan-summary')).toContainText('bearish cross in OB (95)');
});

test('daily range bar (Option A), midnight/24h switch, wide widget preview, and no grid-crossed in activity', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDemo(page);
  const card = page.getByTestId('bot-card-XRP');
  const rangeBar = card.getByTestId('day-range-bar');
  await expect(rangeBar).toBeVisible({ timeout: 15_000 });
  await expect(rangeBar).toContainText('Day range');
  // Switch to Rolling 24h in Settings and verify wide widget preview also shows the day range bar
  await page.getByTestId('tab-settings').click();
  await expect(page.getByTestId('widget-day-range')).toBeVisible();
  await page.getByTestId('day-range-mode-setting').getByRole('radio', { name: 'Rolling 24h' }).click();
  await page.getByTestId('tab-overview').click();
  await expect(card.getByTestId('day-range-bar')).toContainText('24h range');
  // Push a demo spike: Recent activity must never log "Grid crossed"
  await page.getByRole('button', { name: 'XRP spike +3%' }).click();
  await page.waitForTimeout(2_000);
  await expect(page.getByText('Grid crossed')).toHaveCount(0);
});
