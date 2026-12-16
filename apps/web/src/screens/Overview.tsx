import { useMemo } from 'react';
import { engine, short } from '../engine/engine';
import { useStore } from '../engine/store';
import { GridGauge } from '../ui/GridGauge';
import { IndicatorBackdrop } from '../ui/IndicatorBackdrop';
import { macdGaugeValue, portfolioToday } from '../ui/botStats';
import { fmtAgo, fmtNum, fmtSigned, fmtTime, fmtUsd, toneClass, toneOf } from '../ui/format';
import { Button, Card, Label, LiveNum, Pill, Sparkline } from '../ui/primitives';
import { Tip } from '../ui/Tip';
import { CardBoundary } from '../ui/CardBoundary';
import { BotCard, dragTrigger, gaugeTriggers } from './BotCard';

/** A bot card that can't take the rest of the app down with it. */
function SafeBotCard({ id }: { id: string }) {
  const symbol = useStore(engine.store, (s) => s.bots[id]?.detail.symbol);
  const updatedAt = useStore(engine.store, (s) => s.bots[id]?.updatedAt);
  return (
    <CardBoundary label={symbol ? short(symbol) : 'Bot'} resetKey={updatedAt}>
      <BotCard id={id} />
    </CardBoundary>
  );
}

function ConnectionPill() {
  const conn = useStore(engine.store, (s) => s.connection);
  const last = useStore(engine.store, (s) => s.lastUpdate);
  const mode = useStore(engine.store, (s) => s.mode);
  const tone = conn === 'live' ? 'up' : conn === 'connecting' ? 'accent' : conn === 'stale' ? 'warn' : 'down';
  const text =
    conn === 'live'
      ? mode === 'mock'
        ? 'Demo · live'
        : 'Live'
      : conn === 'connecting'
        ? 'Connecting'
        : conn === 'stale'
          ? 'Stale'
          : 'Offline';
  return (
    <span className="flex items-center gap-2" data-testid="connection">
      <Pill tone={tone} pulse={conn === 'live'}>
        {text}
      </Pill>
      {last > 0 && <span className="text-[11px] text-faint">updated {fmtAgo(last)}</span>}
    </span>
  );
}

function Hero() {
  const equity = useStore(engine.store, (s) => s.equityNow);
  const start = useStore(engine.store, (s) => s.equityDayStart);
  const hist = useStore(engine.store, (s) => s.equityHistory);
  const pnl = equity !== null && start !== null ? equity - start : null;
  const pct = pnl !== null && start ? (pnl / start) * 100 : null;
  const values = useMemo(() => {
    const since = Date.now() - 86_400_000;
    const v = hist.filter((h) => h.ts >= since).map((h) => h.equity);
    return equity !== null ? [...v, equity] : v;
  }, [hist, equity]);
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center">
          <Label>Total equity</Label>
          <Tip
            title={'Total equity'}
            text={
              "Everything in your Pionex account in USDT: bots, positions and spare balance. The line under it is today's change since the day started."
            }
          />
        </div>
        <ConnectionPill />
      </div>
      <div className="mt-1 flex items-end justify-between gap-3">
        <div>
          <LiveNum value={equity} className="text-[30px] leading-tight font-semibold">
            {fmtUsd(equity)}
          </LiveNum>
          <div className={`num text-[14px] ${toneClass[toneOf(pnl)]}`}>
            {fmtSigned(pnl)} ({fmtSigned(pct, 2, '%')}) today
          </div>
        </div>
        <Sparkline
          values={values.length > 1 ? values : equity !== null ? [equity, equity] : []}
          width={120}
          height={44}
          color={pnl !== null && pnl < 0 ? 'var(--down)' : 'var(--up)'}
        />
      </div>
    </Card>
  );
}

function StatRow() {
  const bots = useStore(engine.store, (s) => s.bots);
  const order = useStore(engine.store, (s) => s.order);
  const settings = useStore(engine.store, (s) => s.settings);
  const views = order.map((id) => bots[id]!).filter(Boolean);
  const t = portfolioToday(views, settings);
  const running = views.filter((v) => v.detail.status === 'running').length;
  const paused = views.filter((v) => v.detail.status === 'paused').length;
  const cells: {
    k: string;
    label: string;
    value: string;
    tone?: 'up' | 'down' | 'muted';
    dim?: boolean;
    tip?: [string, string];
  }[] = [
    {
      k: 'profit_today',
      label: 'Grid $ today',
      value: fmtSigned(t.profit, 2),
      tone: toneOf(t.profit),
      tip: [
        'Grid $ today',
        'USDT the grids have earned today from completed buy-then-sell (or sell-then-buy) pairs. Funding and open-position gains are not included.',
      ],
    },
    {
      k: 'apr_today',
      label: 'APR today',
      value: t.apr === null ? '—' : `${fmtNum(t.apr, 0)}%`,
      dim: t.aprEarly,
      tip: [
        'APR today',
        "Today's grid profit scaled up to a yearly rate on the money invested. Faded early in the day, when a few hours of data can swing it a lot.",
      ],
    },
    {
      k: 'bots',
      label: paused ? `${paused} paused` : 'Running',
      value: `${running}/${views.length}`,
      tip: ['Running', 'How many bots are running out of all your bots. Tap to see the paused ones.'],
    },
  ];
  return (
    <div className="@container" data-testid="stat-row">
      <div className="grid grid-cols-3 gap-1.5">
        {cells.map((c) => (
          <button
            key={c.k}
            className="card relative min-h-[60px] min-w-0 overflow-hidden px-2 py-2 text-left"
            onClick={() => engine.open({ kind: 'stat', botId: null, stat: c.k })}
          >
            <div className="label leading-tight">{c.label}</div>
            {c.tip && <Tip title={c.tip[0]} text={c.tip[1]} className="absolute right-0.5 bottom-1.5" />}
            <div
              className={`num mt-0.5 truncate pr-4 text-[15px] font-semibold ${c.tone ? toneClass[c.tone] : ''} ${c.dim ? 'opacity-50' : ''}`}
            >
              {c.value}
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}

function GaugeCluster() {
  const bots = useStore(engine.store, (s) => s.bots);
  const order = useStore(engine.store, (s) => s.order);
  const settings = useStore(engine.store, (s) => s.settings);
  const conn = useStore(engine.store, (s) => s.connection);
  const grids = order
    .map((id) => bots[id]!)
    .filter((v) => v && 'grid' in v.detail && v.detail.status !== 'canceled');
  if (!settings.showGaugeCluster || grids.length < 2) return null; // one bot: its card already shows the gauge
  return (
    <section aria-label="Grid gauges" className="lg:hidden">
      <div
        className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1"
        style={{ scrollbarWidth: 'none' }}
      >
        {grids.map((v) => {
          const d = v.detail;
          if (!('grid' in d)) return null;
          return (
            <Card
              key={d.id}
              className="relative w-[78%] max-w-[300px] shrink-0 snap-center overflow-hidden p-3"
            >
              <div className="relative flex items-center justify-between px-1">
                <span className="text-[14px] font-semibold">{short(d.symbol)}</span>
                <span className="text-[11px] text-muted">
                  {d.grid.rows} grids · {d.grid.mode === 'inverse' ? 'coin-M' : d.grid.mode}
                </span>
              </div>
              <div className="relative -mx-3 -mb-3 px-3 pt-1 pb-3">
                <IndicatorBackdrop symbol={d.symbol} />
                <div className="relative flex justify-center">
                  <GridGauge
                    grid={d.grid}
                    price={v.price}
                    price15mAgo={v.price15mAgo}
                    prevPrice={v.prevPrice}
                    velocityPct={v.move5m ?? 0}
                    thresholdPct={settings.spike.pct5m}
                    precision={v.pricePrecision}
                    paused={d.status === 'paused'}
                    stale={conn !== 'live'}
                    crossed={v.crossing}
                    triggers={gaugeTriggers(v)}
                    stoch={v.stoch}
                    showStoch={false}
                    stochArcTf={settings.gaugeStochArc ? settings.gaugeStochArcTf : null}
                    stochArcsAll={settings.gaugeStochArcs === 'three'}
                    hideSpeed={!settings.gaugeSpeedArc}
                    macdValue={
                      settings.gaugeMacdArc ? macdGaugeValue(d.symbol, settings.gaugeStochArcTf) : undefined
                    }
                    size="full"
                    onDragTrigger={
                      d.status === 'paused' ? (side, price) => dragTrigger(v, side, price) : undefined
                    }
                    onHubLongPress={() => engine.open({ kind: 'detail', botId: d.id })}
                  />
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

function Activity() {
  const items = useStore(engine.store, (s) => s.activity);
  if (!items.length) return null;
  const icon = { fill: '◆', pause: '❚❚', resume: '▶', alert: '!', cross: '↕', info: '·' } as const;
  return (
    <Card className="p-4">
      <Label>Recent activity</Label>
      <ul className="mt-2 space-y-1.5">
        {items.slice(0, 8).map((a) => (
          <li key={a.id} className="flex items-start gap-2 text-[13px]">
            <span className="w-5 shrink-0 text-center text-muted">{icon[a.kind]}</span>
            <span className="min-w-0 flex-1">
              {a.symbol && <span className="mr-1 font-medium">{short(a.symbol)}</span>}
              <span className="text-muted">{a.text}</span>
            </span>
            <span className="num shrink-0 text-[11px] text-faint">{fmtTime(a.ts)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function DemoControls() {
  const mode = useStore(engine.store, (s) => s.mode);
  if (mode !== 'mock') return null;
  return (
    <Card className="border-dashed p-4" data-testid="demo-controls">
      <Label>Demo controls</Label>
      <p className="mt-1 text-[12px] text-muted">
        Mock data only. Simulate a sudden move to try alerts, Quick Pause and auto-resume.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button tone="up" onClick={() => engine.injectMove('XRP_USDT_PERP', 3, 20)}>
          XRP spike +3%
        </Button>
        <Button tone="down" onClick={() => engine.injectMove('XRP_USDT_PERP', -3, 20)}>
          XRP dip −3%
        </Button>
        <Button tone="down" onClick={() => engine.injectMove('BTC_USDT_PERP', -2.5, 30)}>
          BTC dip −2.5%
        </Button>
        <Button onClick={() => engine.injectMove('ETH_USDT', 1.5, 30)}>ETH +1.5%</Button>
      </div>
    </Card>
  );
}

export function Overview() {
  const order = useStore(engine.store, (s) => s.order);
  const loadError = useStore(engine.store, (s) => s.error);
  const error = useStore(engine.store, (s) => s.error);
  const anyRunningFutures = useStore(engine.store, (s) =>
    s.order.some(
      (id) => s.bots[id]?.detail.kind === 'futures_grid' && s.bots[id]?.detail.status === 'running',
    ),
  );
  return (
    <div className="space-y-3" data-testid="overview">
      {/* Wide screens: equity and the stats sit side by side. */}
      <div className="space-y-3 lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] lg:items-stretch lg:gap-3 lg:space-y-0">
        <Hero />
        <StatRow />
      </div>
      {error && (
        <div className="rounded-xl border border-down/30 bg-down/10 px-3 py-2 text-[13px] text-down">
          {error}
        </div>
      )}
      <GaugeCluster />
      {/* Bot cards: 1 column on phones, 2 on tablets, then as many ~400px columns as fit (4 on 1080p). */}
      <div
        className="space-y-3 md:grid md:grid-cols-2 md:gap-3 md:space-y-0 lg:grid-cols-[repeat(auto-fill,minmax(400px,1fr))]"
        data-testid="bot-grid"
      >
        {order.map((id) => (
          <SafeBotCard key={id} id={id} />
        ))}
      </div>
      {order.length === 0 && (
        <Card className="p-6 text-center text-muted" data-testid="no-bots">
          {loadError ?? 'No bots found for this key.'}
        </Card>
      )}
      {anyRunningFutures && (
        <button
          className="w-full rounded-2xl border border-warn/40 py-3 text-[14px] font-medium text-warn"
          onClick={() => engine.open({ kind: 'pause_all', quick: false })}
          data-testid="pause-all"
        >
          Pause all futures bots…
        </button>
      )}
      <Activity />
      <DemoControls />
    </div>
  );
}
