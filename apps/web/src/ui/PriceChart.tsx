import { useEffect, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { Candle, GridParams, Timeframe } from '@gridwatch/core';
import { gridLevels } from '@gridwatch/core';
import { engine } from '../engine/engine';

function css(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
}

/** Candles with grid lines, pause price and resume levels. Refreshes every 2 s from the in-memory builders. */
export function PriceChart({
  symbol,
  tf,
  grid,
  precision,
  pausePrice,
  triggers,
}: {
  symbol: string;
  tf: Timeframe;
  grid: GridParams | null;
  precision: number;
  pausePrice: number | null;
  triggers: { up: number | null; down: number | null } | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);

  useEffect(() => {
    if (!host.current) return;
    const c = createChart(host.current, {
      height: 240,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: css('--text-muted'),
        fontFamily: 'JetBrains Mono Variable, monospace',
        fontSize: 10,
        attributionLogo: false,
      },
      grid: { vertLines: { visible: false }, horzLines: { color: css('--border') } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
      crosshair: {
        horzLine: { labelBackgroundColor: css('--surface-2') },
        vertLine: { labelBackgroundColor: css('--surface-2') },
      },
      handleScale: { axisPressedMouseMove: false },
    });
    const s = c.addSeries(CandlestickSeries, {
      upColor: css('--up'),
      downColor: css('--down'),
      wickUpColor: css('--up'),
      wickDownColor: css('--down'),
      borderVisible: false,
      priceFormat: { type: 'price', precision, minMove: Math.pow(10, -precision) },
    });
    chart.current = c;
    series.current = s;
    const ro = new ResizeObserver(() => c.applyOptions({ width: host.current?.clientWidth ?? 300 }));
    ro.observe(host.current);
    return () => {
      ro.disconnect();
      c.remove();
      chart.current = null;
      series.current = null;
    };
  }, [precision]);

  useEffect(() => {
    const s = series.current;
    if (!s) return;
    const lines = [] as ReturnType<typeof s.createPriceLine>[];
    if (grid)
      for (const lv of gridLevels(grid))
        lines.push(
          s.createPriceLine({
            price: lv,
            color: css('--border-strong'),
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: false,
          }),
        );
    if (pausePrice)
      lines.push(
        s.createPriceLine({
          price: pausePrice,
          color: css('--warn'),
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          title: 'paused',
        }),
      );
    if (triggers?.up)
      lines.push(
        s.createPriceLine({
          price: triggers.up,
          color: css('--up'),
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          title: 'resume ≥',
        }),
      );
    if (triggers?.down)
      lines.push(
        s.createPriceLine({
          price: triggers.down,
          color: css('--down'),
          lineWidth: 2,
          lineStyle: LineStyle.Solid,
          title: 'resume ≤',
        }),
      );
    return () => {
      for (const l of lines) s.removePriceLine(l);
    };
  }, [grid, pausePrice, triggers?.up, triggers?.down]);

  useEffect(() => {
    const load = () => {
      const data: Candle[] = engine.candleSeries(symbol, tf).slice(-150);
      series.current?.setData(
        data.map((k) => ({
          time: Math.floor(k.openTime / 1000) as UTCTimestamp,
          open: k.open,
          high: k.high,
          low: k.low,
          close: k.close,
        })),
      );
    };
    load();
    const t = setInterval(load, 2_000);
    return () => clearInterval(t);
  }, [symbol, tf, precision]);

  return <div ref={host} className="w-full" aria-label={`${symbol} ${tf} price chart`} role="img" />;
}
