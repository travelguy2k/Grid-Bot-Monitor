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
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="flex min-h-[48px] items-center justify-between gap-3">
      <span className="text-[14px]">{label}</span>
      <span className="flex items-center gap-1">
        <button
          type="button"
          aria-label={`${label} down 5`}
          disabled={value <= min}
          onClick={() => onChange(Math.max(min, value - 5))}
          className="h-10 w-10 rounded-full border border-border-strong text-[18px] disabled:opacity-30"
        >
          −
        </button>
        <span className="num w-10 text-center text-[16px] font-semibold">{value}</span>
        <button
          type="button"
          aria-label={`${label} up 5`}
          disabled={value >= max}
          onClick={() => onChange(Math.min(max, value + 5))}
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
        spike doesn&apos;t count, and once per move into a zone. GridPilot never pauses or resumes on these: you
        decide.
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
          checked={settings.dayRangeAlert}
          onChange={(dayRangeAlert) => void engine.updateSettings({ dayRangeAlert })}
          label="New daily high / low"
          hint="Notifies when a bot's price breaks a new high or low for the day (or rolling 24h window)."
        />
        <Toggle
          checked={settings.notifications && perm === 'granted'}
          label={native ? 'Notifications' : 'Browser notifications'}
          hint={
            perm === 'denied'
              ? native
                ? `Turned off for GridPilot in your ${deviceWord()} settings. Tap to open them and allow notifications.`
                : 'Blocked in browser settings.'
              : native
                ? `Shows alerts on your ${deviceWord()} while GridPilot is in the background.`
                : 'Only while this tab is open. Background alerts need the Android or Mac app.'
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
          hint="A short chime and a banner for each alert while GridPilot is on screen. In the background, the notification uses your phone's notification sound."
          onChange={(alertSound) => {
            void engine.updateSettings({ alertSound });
            if (alertSound) playChime(false);
          }}
        />
        <p className="mt-1 text-[12px] text-faint">
          Alerts never pause a bot by themselves. Repeats of the same alert are held back for 15–30 minutes.
        </p>
      </Card>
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
