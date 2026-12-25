import { useEffect, useRef, useState } from 'react';
import { APP_NAME } from '@gridwatch/core';
import { engine } from '../engine/engine';
import { isDeviceWatchedPlan, isNativeWatcherHealthy } from '../engine/nativeResume';
import type { Settings as S } from '../engine/settings';
import { useStore } from '../engine/store';
import { exportBackup, importBackup } from '../engine/vault';
import { wipeAll } from '../platform/db';
import {
  appVersion,
  deviceWord,
  forgetBackgroundKey,
  isAndroid,
  isDesktop,
  isNative,
  openBatterySettings,
  readDesktopLog,
} from '../platform/native';
import { BatteryUnrestrictedCard } from '../ui/BatteryCard';
import { Button, Card, Label, Segmented, Toggle } from '../ui/primitives';
import { useNow } from '../ui/useNow';
import { WidgetMockups } from '../widgets/WidgetMockups';

export function Settings() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    void appVersion().then(setVersion);
    if (!isAndroid()) return;
    void engine.refreshBatteryStatus();
    const onVis = () => {
      if (document.visibilityState === 'visible') void engine.refreshBatteryStatus();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  const s = useStore(engine.store, (x) => x.settings);
  const mode = useStore(engine.store, (x) => x.mode);
  const label = useStore(engine.store, (x) => x.profileLabel);
  const caps = useStore(engine.store, (x) => x.caps);
  const bots = useStore(engine.store, (x) => x.bots);
  const order = useStore(engine.store, (x) => x.order);
  const nativeResume = useStore(engine.store, (x) => x.nativeResume);
  const batteryUnrestricted = useStore(engine.store, (x) => x.batteryUnrestricted);
  const now = useNow(10_000);
  const deviceWatchedBots = order
    .map((id) => bots[id])
    .filter(
      (v): v is NonNullable<typeof v> =>
        !!v &&
        v.detail.status === 'paused' &&
        !!v.plan &&
        v.plan.status === 'watching' &&
        isDeviceWatchedPlan(v.plan.plan),
    );
  const bgWatchingCount = deviceWatchedBots.filter((v) =>
    isNativeWatcherHealthy(nativeResume, v.plan!.plan.id, now),
  ).length;
  const set = (p: Partial<S>) => void engine.updateSettings(p);
  const [pass, setPass] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [check, setCheck] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3" data-testid="settings">
      <Card className="p-4">
        <Label>Account</Label>
        <div className="mt-1 flex items-center justify-between">
          <div>
            <div className="text-[15px] font-medium">{label ?? '—'}</div>
            <div className="text-[12px] text-muted">
              {mode === 'mock'
                ? 'Demo data. Nothing leaves this device.'
                : isNative()
                  ? `Key saved in this ${deviceWord()}'s secure storage (${isDesktop() ? 'Keychain' : 'Android Keystore'}). Requests are signed here and go straight to Pionex.`
                  : 'Requests are signed here and sent to Pionex through your own relay.'}
            </div>
            {mode === 'relay' && caps && (
              <div className="mt-1 text-[12px]" data-testid="key-permission">
                {caps.botControl === 'yes' ? (
                  <span className="text-up">Bot trading allowed: pause and resume are on.</span>
                ) : caps.botControl === 'no' ? (
                  <span className="text-warn">Read only: pause and resume are off.</span>
                ) : (
                  <span className="text-muted">
                    Bot trading not confirmed yet: Pionex only confirms it on a real pause or resume. In
                    Pionex, make sure this key has the Bot trading permission.
                  </span>
                )}
              </div>
            )}
          </div>
          {mode === 'relay' && !isNative() && (
            <Button tone="ghost" onClick={() => engine.lock()}>
              Lock
            </Button>
          )}
        </div>
        {mode === 'mock' ? (
          <Button className="mt-3 w-full" onClick={() => void engine.signOut()}>
            Leave demo
          </Button>
        ) : (
          <Button className="mt-3 w-full" onClick={() => engine.changeKey()} data-testid="change-key">
            Change API key
          </Button>
        )}
      </Card>

      <Card className="p-4">
        <Label>Appearance</Label>
        <div className="mt-2">
          <Segmented
            value={s.theme}
            onChange={(theme) => set({ theme })}
            label="Theme"
            options={[
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
              { value: 'system', label: 'System' },
            ]}
          />
        </div>
        <Toggle
          checked={s.showTips}
          onChange={(showTips) => set({ showTips })}
          label="Show tips (ⓘ)"
          hint="Small ⓘ icons next to labels explain what each number or option means."
        />
        <Toggle
          checked={s.showGaugeCluster}
          onChange={(showGaugeCluster) => set({ showGaugeCluster })}
          label="Gauge row on Overview"
        />
        <div className="mt-1 mb-2">
          <div className="mb-1 text-[13px] text-muted">Gauge on bot cards</div>
          <Segmented
            size="sm"
            value={s.gaugeDefault}
            onChange={(gaugeDefault) => set({ gaugeDefault })}
            label="Gauge on bot cards"
            options={[
              { value: 'shown', label: 'All' },
              { value: 'running_futures', label: 'Running futures' },
              { value: 'hidden', label: 'None' },
            ]}
          />
        </div>
        <Toggle
          checked={s.showStoch}
          onChange={(showStoch) => set({ showStoch })}
          label="Stoch RSI chips on cards"
        />
      </Card>

      <Card className="p-4" data-testid="backdrop-settings">
        <Label>Indicators on gauges</Label>
        <Toggle
          checked={s.gaugeStochArc}
          onChange={(gaugeStochArc) => set({ gaugeStochArc })}
          label="Stoch RSI arc inside the gauge"
          hint="0 at the left end, 100 at the right. Redder toward 0 (low), greener toward 100 (high)."
        />
        <Toggle
          checked={s.gaugeSpeedArc}
          onChange={(gaugeSpeedArc) => set({ gaugeSpeedArc })}
          label="Speed arc inside the gauge"
          hint="The outermost thin arc: how far price moved in 5 minutes, against your sudden-move alert level. Amber, then red, as it gets close."
        />
        <Toggle
          checked={s.gaugeMacdArc}
          onChange={(gaugeMacdArc) => set({ gaugeMacdArc })}
          label="MACD arc inside the gauge"
          hint="Centred at the top: swings right in green when MACD is above its signal, left in red when below."
        />
        <div className="mt-1 mb-3">
          <div className="mb-1 text-[13px] text-muted">Stoch RSI arcs</div>
          <Segmented
            size="sm"
            value={s.gaugeStochArcs}
            onChange={(gaugeStochArcs) => set({ gaugeStochArcs })}
            label="Stoch RSI arcs"
            options={[
              { value: 'three', label: '5m · 15m · 1h' },
              { value: 'one', label: 'One timeframe' },
            ]}
          />
        </div>
        <div className="mt-1 mb-3">
          <div className="mb-1 text-[13px] text-muted">
            {s.gaugeStochArcs === 'three' ? 'MACD timeframe' : 'Arc timeframe'}
          </div>
          <Segmented
            size="sm"
            value={s.gaugeStochArcTf}
            onChange={(gaugeStochArcTf) => set({ gaugeStochArcTf })}
            label="Arc timeframe"
            options={[
              { value: '5m', label: '5m' },
              { value: '15m', label: '15m' },
              { value: '1h', label: '1h' },
            ]}
          />
        </div>
        <div className="mb-3" data-testid="stoch-glow-setting">
          <div className="mb-1 text-[13px] text-muted">Glow the arc when Stoch RSI is near the ends</div>
          <Segmented
            size="sm"
            value={String(s.stochGlowLevel)}
            onChange={(v) => set({ stochGlowLevel: Number(v) })}
            label="Stoch RSI glow level"
            options={[
              { value: '0', label: 'Off' },
              { value: '5', label: '<5 / >95' },
              { value: '10', label: '<10 / >90' },
              { value: '15', label: '<15 / >85' },
              { value: '20', label: '<20 / >80' },
            ]}
          />
        </div>
        <div className="text-[13px] font-medium">Chart behind the gauge</div>
        <p className="mt-0.5 text-[12px] text-muted">
          Faint chart from the gauge down to the Stoch chips. Stoch RSI and MACD share one band.
        </p>
        <Toggle
          checked={s.indicatorBackdrop.stoch}
          onChange={(stoch) => set({ indicatorBackdrop: { ...s.indicatorBackdrop, stoch } })}
          label="Stoch RSI (%K and %D)"
        />
        <Toggle
          checked={s.indicatorBackdrop.macd}
          onChange={(macd) => set({ indicatorBackdrop: { ...s.indicatorBackdrop, macd } })}
          label="MACD (12, 26, 9)"
        />
        <Toggle
          checked={s.indicatorBackdrop.bollinger}
          onChange={(bollinger) => set({ indicatorBackdrop: { ...s.indicatorBackdrop, bollinger } })}
          label="Bollinger Bands (20, 2)"
        />
        <div className="mt-1">
          <div className="mb-1 text-[13px] text-muted">Timeframe</div>
          <Segmented
            size="sm"
            value={s.indicatorBackdrop.timeframe}
            onChange={(timeframe) => set({ indicatorBackdrop: { ...s.indicatorBackdrop, timeframe } })}
            label="Indicator timeframe"
            options={[
              { value: '5m', label: '5m' },
              { value: '15m', label: '15m' },
              { value: '1h', label: '1h' },
            ]}
          />
        </div>
      </Card>

      <Card className="p-4">
        <Label>Stoch RSI</Label>
        <p className="mt-1 text-[12px] text-muted">
          RSI {s.stoch.rsiLength} · Stoch {s.stoch.stochLength} · %K {s.stoch.kSmoothing} · %D{' '}
          {s.stoch.dSmoothing} · OB {s.stoch.overbought} / OS {s.stoch.oversold} (TradingView defaults)
        </p>
        <div className="mt-2">
          <Segmented
            size="sm"
            value={s.stochMode}
            onChange={(stochMode) => set({ stochMode })}
            label="Reading"
            options={[
              { value: 'live', label: 'Live (forming candle)' },
              { value: 'closed', label: 'Closed candles only' },
            ]}
          />
        </div>
      </Card>

      <Card className="p-4">
        <Label>Pause and resume</Label>
        <Toggle
          checked={s.askFirst}
          onChange={(askFirst) => set({ askFirst })}
          label="Ask before any auto-resume"
          hint="Device-side triggers send a reminder instead of resuming."
        />
        <div className="mb-2">
          <div className="mb-1 text-[13px] text-muted">Default anti-wick</div>
          <Segmented
            size="sm"
            label="Default anti-wick"
            value={s.antiWick.mode}
            onChange={(m) =>
              set({
                antiWick:
                  m === 'hold'
                    ? { mode: 'hold', ms: 30_000 }
                    : m === 'none'
                      ? { mode: 'none' }
                      : { mode: 'candle_close_1m' },
              })
            }
            options={[
              { value: 'none', label: 'Instant' },
              { value: 'hold', label: 'Hold 30s' },
              { value: 'candle_close_1m', label: '1m close' },
            ]}
          />
        </div>
        <Toggle
          checked={s.stochResume.enabled}
          onChange={(enabled) => set({ stochResume: { ...s.stochResume, enabled } })}
          label="Include Stoch RSI in new % profiles"
          hint="Smart default: after a spike up, resume when 5m %K falls out of overbought (and the reverse)."
        />
        <p className="mt-1 text-[12px] text-faint">
          Each symbol keeps 4 saved trigger profiles (Price, Grids, %, Stoch RSI) plus a customizable grid-line
          pause default. Tap <b>Custom</b> or <b>Next line</b> on any bot card to edit them.
        </p>
      </Card>

      {isAndroid() && (
        <Card className="p-4" data-testid="background-resume-settings">
          <Label>Background resume</Label>
          {mode === 'relay' && deviceWatchedBots.length > 0 ? (
            <p
              className={`mt-1 text-[13px] ${bgWatchingCount > 0 ? 'text-up' : 'text-warn'}`}
              data-testid="settings-bg-status"
            >
              {bgWatchingCount > 0
                ? `Watching ${bgWatchingCount} ${bgWatchingCount === 1 ? 'bot' : 'bots'} in the background.`
                : 'Not watching in the background right now.'}
            </p>
          ) : (
            <p className="mt-1 text-[12px] text-muted">
              Device-side resume plans (Stoch RSI, timer, anti-wick, ask first) are watched in the background
              while your phone sleeps.
            </p>
          )}
          {batteryUnrestricted === false ? (
            <BatteryUnrestrictedCard className="mt-3" />
          ) : (
            <>
              {batteryUnrestricted === true && (
                <p className="mt-2 text-[12px] text-up">
                  Battery is set to Unrestricted so GridPilot can resume while your phone sleeps.
                </p>
              )}
              <Button
                tone="ghost"
                className="mt-2 w-full"
                onClick={() => void openBatterySettings()}
                data-testid="open-battery-settings"
              >
                Battery settings
              </Button>
            </>
          )}
        </Card>
      )}

      <Card className="p-4">
        <Label>Stats</Label>
        <div className="mt-2" data-testid="coin-margin-units">
          <div className="mb-1 text-[13px] text-muted">Coin-margined bots: show amounts in</div>
          <Segmented
            size="sm"
            value={s.coinMarginUnits}
            onChange={(coinMarginUnits) => set({ coinMarginUnits })}
            label="Coin-margined bot amounts"
            options={[
              { value: 'coin', label: 'Coin (like Pionex)' },
              { value: 'usdt', label: 'USDT' },
            ]}
          />
          <p className="mt-1 text-[12px] text-faint">
            USDT and coin-margined bots are detected one by one, so you can run both. Totals on the Overview
            are always in USDT.
          </p>
        </div>
        <div className="mt-2">
          <Segmented
            size="sm"
            value={s.dayBoundary}
            onChange={(dayBoundary) => set({ dayBoundary })}
            label="Day starts at"
            options={[
              { value: 'local', label: 'Local midnight' },
              { value: 'utc', label: 'UTC midnight' },
            ]}
          />
        </div>
        <div className="mt-2" data-testid="day-range-mode-setting">
          <div className="mb-1 text-[13px] text-muted">Daily low / high gauge window</div>
          <Segmented
            size="sm"
            value={s.dayRangeMode}
            onChange={(dayRangeMode) => set({ dayRangeMode })}
            label="Daily low / high window"
            options={[
              { value: 'midnight', label: 'Since midnight' },
              { value: '24h', label: 'Rolling 24h' },
            ]}
          />
        </div>
        <Toggle
          checked={s.excludePaused}
          onChange={(excludePaused) => set({ excludePaused })}
          label="Averages count only running time"
        />
      </Card>

      {mode === 'relay' && !isNative() && (
        <Card className="p-4">
          <Label>Security</Label>
          <div className="mt-2 mb-2">
            <div className="mb-1 text-[13px] text-muted">Auto-lock</div>
            <Segmented
              size="sm"
              value={String(s.autoLockMinutes)}
              onChange={(x) => set({ autoLockMinutes: Number(x) })}
              label="Auto-lock"
              options={[
                { value: '5', label: '5m' },
                { value: '15', label: '15m' },
                { value: '60', label: '1h' },
              ]}
            />
          </div>
          <label className="block text-[13px] text-muted">
            Personal relay address
            <input
              defaultValue={s.relayUrl}
              onBlur={(e) => set({ relayUrl: e.target.value.trim() })}
              className="num mt-1 h-11 w-full rounded-xl border border-border-strong bg-surface-2 px-3 text-[13px] text-text"
            />
          </label>
        </Card>
      )}

      {mode === 'relay' && (
        <Card className="p-4" data-testid="data-check">
          <Label>Data check</Label>
          <p className="mt-1 text-[12px] text-muted">
            If a number looks wrong, copy this and send it to whoever helps you with {APP_NAME}. It holds what
            Pionex sent and what the app made of it: amounts and prices, but no key and no account ids. The
            app never sends it anywhere by itself.
          </p>
          <div className="mt-2 flex gap-2">
            <Button className="flex-1" onClick={() => setCheck(engine.dataCheck())}>
              {check ? 'Refresh' : 'Show'}
            </Button>
            {check && (
              <Button
                tone="accent"
                className="flex-1"
                onClick={() => {
                  void navigator.clipboard.writeText(check).then(() => setCopied(true));
                  setTimeout(() => setCopied(false), 2_000);
                }}
              >
                {copied ? 'Copied' : 'Copy'}
              </Button>
            )}
          </div>
          {check && (
            <textarea
              readOnly
              value={check}
              aria-label="Data check"
              className="num mt-2 h-48 w-full rounded-xl border border-border-strong bg-surface-2 p-2 text-[11px]"
            />
          )}
        </Card>
      )}

      {isDesktop() && <MacLogCard />}

      <Card className="p-4">
        <Label>Backup</Label>
        <p className="mt-1 text-[12px] text-muted">
          Settings and resume plans, encrypted with a passphrase. Your API key is never in the backup.
        </p>
        <input
          type="password"
          value={pass}
          onChange={(e) => setPass(e.target.value)}
          placeholder="Backup passphrase"
          className="mt-2 h-11 w-full rounded-xl border border-border-strong bg-surface-2 px-3"
          aria-label="Backup passphrase"
        />
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Button
            disabled={pass.length < 8}
            onClick={async () => {
              const blob = await exportBackup(pass);
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `${APP_NAME.toLowerCase()}-backup.json`;
              a.click();
              setMsg('Backup saved.');
            }}
          >
            Export
          </Button>
          <Button disabled={pass.length < 8} onClick={() => file.current?.click()}>
            Import
          </Button>
        </div>
        <input
          ref={file}
          type="file"
          accept="application/json"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f)
              setMsg(
                (await importBackup(f, pass)) ? 'Backup restored.' : 'Wrong passphrase or not a backup file.',
              );
          }}
        />
        {msg && <p className="mt-2 text-[12px] text-muted">{msg}</p>}
      </Card>

      <Card className="p-4">
        <Label>Widgets</Label>
        <p className="mt-1 mb-3 text-[12px] text-muted">
          Preview of the Android and Mac widgets. Widgets only show data; they can never pause or resume.
        </p>
        <WidgetMockups />
      </Card>

      <Card className="p-4">
        <Label>Privacy</Label>
        <p className="mt-1 text-[12px] text-muted">
          No accounts, no analytics, no tracking.{' '}
          {isNative()
            ? `${APP_NAME} talks directly from this device to Pionex. Your API key is stored locally in secure storage and never leaves this device except as a request signature.`
            : `${APP_NAME} only talks to Pionex (through your own local relay). Your key never leaves this device except as a request signature.`}
        </p>
        <a
          href="https://travelguy2k.github.io/Grid-Bot-Monitor/privacy.html"
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-block text-[12px] font-medium text-accent underline underline-offset-2"
        >
          Read full privacy policy ↗
        </a>
        {confirmWipe ? (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button tone="ghost" onClick={() => setConfirmWipe(false)}>
              Keep data
            </Button>
            <Button
              tone="down"
              onClick={async () => {
                engine.stop();
                // The phone/Mac app keeps the key in secure storage outside the app's data: remove it too.
                await forgetBackgroundKey().catch(() => undefined);
                await wipeAll();
                location.reload();
              }}
            >
              Erase everything
            </Button>
          </div>
        ) : (
          <Button tone="ghost" className="mt-3 w-full text-down" onClick={() => setConfirmWipe(true)}>
            Erase all data on this device…
          </Button>
        )}
      </Card>
      <p className="pb-2 text-center text-[11px] text-faint">
        {APP_NAME}
        {version ? ` ${version}` : ''} · open source (MIT) · not affiliated with Pionex
      </p>
    </div>
  );
}

/** Mac app only: copies the app's own log (pause and resume steps, Pionex's replies, no key). */
function MacLogCard() {
  const [state, setState] = useState<'idle' | 'copied' | 'empty'>('idle');
  return (
    <Card className="p-4" data-testid="mac-log">
      <Label>Mac log</Label>
      <p className="mt-1 text-[12px] text-muted">
        If pause, resume or the widget misbehaves, copy this and paste it to whoever helps you with {APP_NAME}.
        It lists what the app sent to Pionex and the replies, but never your key.
      </p>
      <Button
        className="mt-2 w-full"
        onClick={() => {
          void readDesktopLog().then(async (t) => {
            if (!t) return setState('empty');
            await navigator.clipboard.writeText(t);
            setState('copied');
            setTimeout(() => setState('idle'), 2_000);
          });
        }}
      >
        {state === 'copied' ? 'Copied' : state === 'empty' ? 'Nothing logged yet' : 'Copy Mac log'}
      </Button>
    </Card>
  );
}
