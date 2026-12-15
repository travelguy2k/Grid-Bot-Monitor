import { engine, short } from '../engine/engine';
import { useStore } from '../engine/store';
import { playChime } from '../ui/chime';
import { fmtDateTime } from '../ui/format';
import type { StochAlertRule } from '@gridwatch/core';
import { TipHeading } from '../ui/InfoTip';
import { Card, Label, Toggle } from '../ui/primitives';
import { useEffect, useState } from 'react';
import {
  askNotifyPermission,
  deviceWord,
  isNative,
  notifyPermission,
  openNotifySettings,
  testNotify,
  type NotifyPermission,
} from '../platform/native';

/** Notification permission, checked again whenever the app comes back to the front (e.g. from Settings). */
function useNotifyPermission(): [NotifyPermission | null, (p: NotifyPermission) => void] {
  const [perm, setPerm] = useState<NotifyPermission | null>(null);
  useEffect(() => {
    const check = () => void notifyPermission().then(setPerm);
    check();
    const onVis = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  return [perm, setPerm];
}

const TYPE_ICON: Record<string, string> = {
  sudden_move: '⚡',
  fill: '◆',
  daily_pnl: '∑',
  drawdown: '↘',
  liquidation_distance: '⚠',
  out_of_range: '⇥',
  near_edge: '⇤',
  state_changed: '●',
  auto_resume_reminder: '⏰',
  control_failed: '✕',
  connection_lost: '⌁',
  stoch_rsi: '≈',
  funding: '%',
  event: '📅',
};

function NumberField({
  label,
  value,
  onChange,
  suffix,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  suffix: string;
}) {
  return (
    <label className="flex min-h-[48px] items-center justify-between gap-3">
      <span className="text-[14px]">{label}</span>
      <span className="flex items-center gap-1.5">
        <input
          inputMode="decimal"
          defaultValue={value}
          onBlur={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n) && n > 0) onChange(n);
            else e.target.value = String(value);
          }}
          className="num h-10 w-20 rounded-xl border border-border-strong bg-surface-2 px-2 text-right"
          aria-label={label}
        />
        <span className="w-6 text-[12px] text-muted">{suffix}</span>
      </span>
    </label>
  );
}

function Stepper({
  label,
  value,
  min,
  max,
  onChange,
  step = 5,
  format,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
  step?: number;
  format?: (n: number) => string;
}) {
  return (
    <div className="flex min-h-[48px] items-center justify-between gap-3">
      <span className="text-[14px]">{label}</span>
      <span className="flex items-center gap-1">
        <button
          type="button"
          aria-label={`${label} down ${step}`}
          disabled={value <= min}
          onClick={() => onChange(Math.max(min, value - step))}
          className="h-10 w-10 rounded-full border border-border-strong text-[18px] disabled:opacity-30"
        >
          −
        </button>
        <span className="num min-w-10 px-1 text-center text-[16px] font-semibold">
          {format ? format(value) : value}
        </span>
        <button
          type="button"
          aria-label={`${label} up ${step}`}
          disabled={value >= max}
          onClick={() => onChange(Math.min(max, value + step))}
          className="h-10 w-10 rounded-full border border-border-strong text-[18px] disabled:opacity-30"
        >
          +
        </button>
      </span>
    </div>
  );
}

/** Stoch RSI overbought / oversold alerts. Alerts only: GridWatch never acts on them. */
function StochAlertCard() {
  const rule = useStore(engine.store, (s) => s.settings.stochAlert);
  const set = (p: Partial<StochAlertRule>) => void engine.updateSettings({ stochAlert: { ...rule, ...p } });
  const tfs: ('5m' | '15m' | '1h')[] = ['5m', '15m', '1h'];
  return (
    <Card className="p-4" data-testid="stoch-alert-card">
      <TipHeading label="Stoch RSI alerts">
        Get a notification when Stoch RSI %K moves into overbought (at or above the upper level) or oversold
        (at or below the lower level) on the timeframes you pick. Checked when each candle closes, so a brief
        spike doesn't count, and once per move into a zone. GridWatch never pauses or resumes on these: you
        decide in Pionex.
      </TipHeading>
      <Toggle checked={rule.enabled} onChange={(enabled) => set({ enabled })} label="Alert me" />
      {rule.enabled && (
        <>
          <div className="mt-1 flex gap-1.5" role="group" aria-label="Alert timeframes">
            {tfs.map((tf) => {
              const on = rule.timeframes.includes(tf);
              return (
                <button
                  key={tf}
                  aria-pressed={on}
                  onClick={() =>
                    set({
                      timeframes: on ? rule.timeframes.filter((x) => x !== tf) : [...rule.timeframes, tf],
                    })
                  }
                  className={`min-h-[40px] flex-1 rounded-full border text-[13px] ${on ? 'border-accent bg-accent/15 text-accent' : 'border-border-strong text-muted'}`}
                >
                  {tf}
                </button>
              );
            })}
          </div>
          <Stepper
            label="Overbought at"
            value={rule.overbought}
            min={55}
            max={95}
            onChange={(overbought) => set({ overbought })}
          />
          <Stepper
            label="Oversold at"
            value={rule.oversold}
            min={5}
            max={45}
            onChange={(oversold) => set({ oversold })}
          />
          {rule.timeframes.length > 1 && (
            <Toggle
              checked={rule.requireAll}
              onChange={(requireAll) => set({ requireAll })}
              label="Only when all agree"
              hint="One alert when every chosen timeframe is overbought (or oversold) at the same time. Off: an alert per timeframe."
            />
          )}
          {rule.timeframes.length === 0 && (
            <p className="text-[12px] text-down">Pick at least one timeframe.</p>
          )}
        </>
      )}
    </Card>
  );
}

/**
 * Bot alerts for the phone and a paired watch. The watch app (Huawei Health, Galaxy Wearable…)
 * mirrors GridWatch's phone notifications; nothing extra runs on the watch.
 */
function WatchAlertCard({ perm }: { perm: NotifyPermission | null }) {
  const cfg = useStore(engine.store, (s) => s.settings.botAlerts);
  const notifications = useStore(engine.store, (s) => s.settings.notifications);
  const set = (p: Partial<typeof cfg>) => void engine.updateSettings({ botAlerts: { ...cfg, ...p } });
  const [sent, setSent] = useState(false);
  const [howTo, setHowTo] = useState(false);
  const ready = notifications && perm === 'granted';
  return (
    <Card className="p-4" data-testid="watch-alert-card">
      <TipHeading label="Bot alerts on your watch">
        GridWatch tells your phone when a bot pauses, resumes or stops, when the price gets near the top or
        bottom of the grid, and when it leaves the grid range. Your watch shows these through its phone app
        (Huawei Health for a Huawei watch). With GridWatch closed, the phone checks about every 15 minutes.
      </TipHeading>
      <Stepper
        label="Near grid edge"
        value={cfg.nearEdgeLines}
        min={0}
        max={10}
        step={1}
        format={(n) => (n === 0 ? 'Off' : `${n} line${n > 1 ? 's' : ''}`)}
        onChange={(nearEdgeLines) => set({ nearEdgeLines })}
      />
      <p className="-mt-1 text-[12px] text-muted">
        Alert once when a running bot comes within this many grid lines of its top or bottom line.
      </p>
      <Toggle
        checked={cfg.notifyWhileOpen}
        onChange={(notifyWhileOpen) => set({ notifyWhileOpen })}
        label="Also while GridWatch is open"
        hint="Send the phone notification even when the app is on screen, so your watch still buzzes."
      />
      {!ready && <p className="mt-1 text-[12px] text-down">Turn on Notifications above first.</p>}
      <button
        type="button"
        disabled={!ready || sent}
        onClick={() => {
          setSent(true);
          void testNotify(10_000);
          engine.toast(
            'Lock your phone now. The test alert arrives in 10 seconds.',
            'neutral',
            undefined,
            8_000,
          );
          setTimeout(() => setSent(false), 12_000);
        }}
        className="mt-2 min-h-[44px] w-full rounded-full border border-accent text-[14px] text-accent disabled:opacity-40"
      >
        {sent ? 'Test on its way…' : 'Send a test alert to my watch'}
      </button>
      <button
        type="button"
        aria-expanded={howTo}
        onClick={() => setHowTo(!howTo)}
        className="mt-2 min-h-[40px] w-full text-left text-[13px] text-accent"
      >
        {howTo ? '▾' : '▸'} Set up a Huawei watch
      </button>
      {howTo && (
        <ol className="list-decimal space-y-1.5 pl-5 text-[13px] text-muted" data-testid="huawei-steps">
          <li>In GridWatch, turn on Notifications above and allow them when asked.</li>
          <li>
            Open <b>Huawei Health</b> → <b>Devices</b> → your watch → <b>Notifications</b>. Turn notifications
            on, then turn on <b>GridWatch</b> in the app list.
          </li>
          <li>
            If Health asks for notification access, allow it. On a Samsung phone it's in Settings → Apps → ⋮ →
            Special access → Notification access → Huawei Health.
          </li>
          <li>
            Still in Health's Notifications page, check <b>Notification mode</b>. If notifications should
            reach the watch while you use the phone, pick notify on both devices or turn off muting while
            using the phone.
          </li>
          <li>
            Keep GridWatch and Huawei Health running in the background: Settings → Apps → each app → Battery →
            Unrestricted.
          </li>
          <li>Tap “Send a test alert”, lock the phone, and wait 10 seconds.</li>
        </ol>
      )}
    </Card>
  );
}

export function Alerts() {
  const alerts = useStore(engine.store, (s) => s.alerts);
  const settings = useStore(engine.store, (s) => s.settings);
  const [perm, setPerm] = useNotifyPermission();
  const native = isNative();
  return (
    <div className="space-y-3" data-testid="alerts">
      <Card className="p-4">
        <Label>Alert rules</Label>
        <NumberField
          label="Sudden move in 5 min"
          value={settings.spike.pct5m}
          suffix="%"
          onChange={(n) => void engine.updateSettings({ spike: { ...settings.spike, pct5m: n } })}
        />
        <NumberField
          label="Sudden move in 15 min"
          value={settings.spike.pct15m}
          suffix="%"
          onChange={(n) => void engine.updateSettings({ spike: { ...settings.spike, pct15m: n } })}
        />
        <NumberField
          label="Liquidation closer than"
          value={settings.liqWarnPct}
          suffix="%"
          onChange={(n) => void engine.updateSettings({ liqWarnPct: n })}
        />
        <Toggle
          checked={settings.notifications && perm === 'granted'}
          label={native ? 'Notifications' : 'Browser notifications'}
          hint={
            perm === 'denied'
              ? native
                ? `Turned off for GridWatch in your ${deviceWord()} settings. Tap to open them and allow notifications.`
                : 'Blocked in browser settings.'
              : native
                ? `Shows alerts on your ${deviceWord()} while GridWatch is in the background.`
                : 'Only while this tab is open. Background alerts need the Android or Mac app, or your own push service.'
          }
          onChange={async (x) => {
            if (x && perm === 'denied' && native) {
              await openNotifySettings();
              void engine.updateSettings({ notifications: true });
              return;
            }
            if (x && perm !== 'granted') setPerm(await askNotifyPermission());
            void engine.updateSettings({ notifications: x });
          }}
        />
        <Toggle
          checked={settings.alertSound}
          label="Sound while the app is open"
          hint="A short chime and a banner for each alert while GridWatch is on screen. In the background, the notification uses your phone's notification sound."
          onChange={(alertSound) => {
            void engine.updateSettings({ alertSound });
            if (alertSound) playChime(false);
          }}
        />
        <p className="mt-1 text-[12px] text-faint">
          Alerts never pause a bot by themselves. Repeats of the same alert are held back for 15–30 minutes.
        </p>
      </Card>
      <WatchAlertCard perm={perm} />
      <StochAlertCard />
      <Card className="p-4">
        <Label>Recent alerts</Label>
        {!alerts.length && (
          <p className="mt-3 text-[13px] text-muted">
            No alerts yet. In demo mode, use the demo controls on Overview to trigger a sudden move.
          </p>
        )}
        <ul className="mt-2 divide-y divide-border">
          {alerts.slice(0, 100).map((a) => (
            <li key={a.id} className="flex gap-3 py-2.5">
              <span className="w-6 shrink-0 text-center text-[16px]" aria-hidden>
                {TYPE_ICON[a.type] ?? '•'}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium">{a.title}</div>
                <div className="text-[12px] text-muted">{a.body}</div>
                <div className="num text-[11px] text-faint">
                  {fmtDateTime(a.ts)}
                  {a.symbol ? ` · ${short(a.symbol)}` : ''}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
