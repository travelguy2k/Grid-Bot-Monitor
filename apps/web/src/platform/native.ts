import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { isAllowedUrl, type HttpRequest, type HttpResponse, type Transport } from '@gridwatch/core';

/**
 * Native shells (the Android app today, the Mac app later) can call Pionex directly: no CORS, no
 * relay. Requests still pass the same endpoint allowlist before they leave the device.
 */
/**
 * The Mac desktop app (apps/desktop) exposes the same bridge as the Android plugin, from its preload
 * script. Its main process sends the requests to Pionex (after the same allowlist check), keeps the
 * key in the macOS Keychain and asks for Touch ID.
 */
interface DesktopBridge extends GridWatchNativePlugin {
  request(req: HttpRequest): Promise<HttpResponse>;
}
const desktop: DesktopBridge | undefined = (globalThis as { gridwatchDesktop?: DesktopBridge })
  .gridwatchDesktop;

/** The Mac app (as opposed to the Android app). */
export function isDesktop(): boolean {
  return desktop !== undefined;
}

/** "Mac" or "phone", for text that names the device the key is kept on. */
export function deviceWord(): string {
  return isDesktop() ? 'Mac' : 'phone';
}

export function isNative(): boolean {
  return isDesktop() || Capacitor.isNativePlatform();
}

export function nativeTransport(): Transport {
  return {
    async request(req: HttpRequest): Promise<HttpResponse> {
      if (!isAllowedUrl(req.method, req.url)) throw new Error(`Blocked: ${req.method} ${req.url}`);
      if (desktop) return desktop.request(req);
      const res = await CapacitorHttp.request({
        method: req.method,
        url: req.url,
        headers: req.headers,
        ...(req.body !== undefined ? { data: req.body } : {}),
        // Keep the body as the exact string that was signed, and read the reply as text.
        responseType: 'text',
        shouldEncodeUrlParams: false,
      });
      const body = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
      return { status: res.status, body };
    },
  };
}

/** One bot as the home-screen widget shows it. Written by the app, refreshed by the background job. */
export interface WidgetBot {
  id: string;
  kind: string;
  symbol: string;
  short: string;
  status: string;
  price: number | null;
  precision: number;
  todayProfit: number | null;
  /** Grid profit at the start of today (the background job subtracts it to get today's profit). */
  dayStartGridProfit: number | null;
  gridProfit: number | null;
  /** Completed grids (Pionex exchangeOrderPairedCount): now, and at the start of today. */
  completedGrids: number | null;
  dayStartGrids: number | null;
  gridsToday: number | null;
  grid: { lower: number; upper: number; rows: number; mode: string } | null;
  /** Grid line the bot was paused at (the paused counter's reference), for the widget. */
  pauseLine?: number | null;
}

/** What the background job needs to check Stoch RSI and notify while the app is closed. */
export interface BackgroundStochAlert {
  enabled: boolean;
  timeframes: string[];
  overbought: number;
  oversold: number;
  requireAll: boolean;
  rsiLength: number;
  stochLength: number;
  kSmoothing: number;
  dSmoothing: number;
}

export interface WidgetSnapshot {
  ts: number;
  dayKey: string;
  equity: number | null;
  todayPnl: number | null;
  bots: WidgetBot[];
  /** Off when notifications are off in Settings. Alerts only: the background job never pauses or resumes. */
  stochAlert?: BackgroundStochAlert;
  /** Bot paused / resumed / stopped, near the grid edge, out of range: checked by the background job too. */
  botAlerts?: { enabled: boolean; nearEdgeLines: number };
}

interface GridWatchNativePlugin {
  saveCredentials(o: { key: string; secret: string }): Promise<void>;
  clearCredentials(): Promise<void>;
  hasCredentials(): Promise<{ value: boolean }>;
  loadCredentials(): Promise<{ key?: string; secret?: string }>;
  confirmIdentity(o: { reason: string }): Promise<{ result: 'ok' | 'cancel' | 'unavailable' }>;
  writeSnapshot(o: { json: string }): Promise<void>;
  readSnapshot?(): Promise<{ json: string; today: string }>;
  refreshNow(): Promise<void>;
  appVersion(): Promise<{ version: string }>;
  showNotification(o: { title: string; body: string; tag: string; delayMs?: number }): Promise<void>;
  notificationStatus(): Promise<{ state: NotifyPermission }>;
  requestNotifications(): Promise<{ state: NotifyPermission }>;
  openNotificationSettings(): Promise<void>;
}

/** granted, prompt (can still ask) or denied (turned off in the phone's or browser's settings). */
export type NotifyPermission = 'granted' | 'prompt' | 'denied';

const Native: GridWatchNativePlugin = desktop ?? registerPlugin<GridWatchNativePlugin>('GridWatchNative');

/** Lets the background job and widget read bots (read-only GETs) while the app is closed. */
export async function shareKeyWithBackground(key: string, secret: string): Promise<void> {
  if (!isNative()) return;
  await Native.saveCredentials({ key, secret });
}

/** Fingerprint, face or screen lock (phone app). 'unavailable' in a browser or with no screen lock. */
export async function confirmIdentity(reason: string): Promise<'ok' | 'cancel' | 'unavailable'> {
  if (!isNative()) return 'unavailable';
  try {
    return (await Native.confirmIdentity({ reason })).result;
  } catch {
    return 'unavailable';
  }
}

/** The key kept in the Android Keystore (null in a browser or before the first setup). */
export async function loadSavedKey(): Promise<{ key: string; secret: string } | null> {
  if (!isNative()) return null;
  const r = await Native.loadCredentials();
  return r.key && r.secret ? { key: r.key, secret: r.secret } : null;
}

export async function forgetBackgroundKey(): Promise<void> {
  if (!isNative()) return;
  await Native.clearCredentials();
}

export async function writeWidgetSnapshot(s: WidgetSnapshot): Promise<void> {
  if (!isNative()) return;
  await Native.writeSnapshot({ json: JSON.stringify(s) });
}

/**
 * Start-of-day grid profit and grid count per bot that the phone's background job recorded today
 * (it refreshes every 15 minutes while the app is closed). Empty when there's none for today.
 */
export async function backgroundDayStart(): Promise<Map<string, { profit: number; grids: number | null }>> {
  const out = new Map<string, { profit: number; grids: number | null }>();
  if (!isNative() || isDesktop() || !Native.readSnapshot) return out;
  try {
    const r = await Native.readSnapshot();
    const snap = JSON.parse(r.json) as {
      baseDate?: string;
      bots?: { id: string; dayStartGridProfit: number | null; dayStartGrids: number | null }[];
    };
    if (!snap.baseDate || snap.baseDate !== r.today) return out;
    for (const b of snap.bots ?? [])
      if (typeof b.dayStartGridProfit === 'number')
        out.set(b.id, { profit: b.dayStartGridProfit, grids: b.dayStartGrids ?? null });
  } catch {
    // No snapshot yet: today starts when the app first sees it.
  }
  return out;
}

/** Android system notification (the WebView has no Notification API). Never pauses or resumes. */
export async function nativeNotify(title: string, body: string, tag: string): Promise<void> {
  if (!isNative()) return;
  await Native.showNotification({ title, body, tag });
}

/**
 * A test notification after a short wait, so there's time to lock the phone (most watches only get
 * notifications while the phone is locked). Android waits natively; elsewhere a timer does.
 */
export async function testNotify(delayMs: number): Promise<void> {
  const title = 'GridWatch test alert';
  const body = 'If this is on your watch, bot alerts will be too.';
  if (isNative() && !isDesktop()) {
    await Native.showNotification({ title, body, tag: 'test', delayMs });
    return;
  }
  setTimeout(() => {
    if (isNative()) void Native.showNotification({ title, body, tag: 'test' }).catch(() => undefined);
    else if (typeof Notification !== 'undefined' && Notification.permission === 'granted')
      new Notification(title, { body });
  }, delayMs);
}

/** Whether alerts can show as notifications: Android's permission in the app, the browser's otherwise. */
export async function notifyPermission(): Promise<NotifyPermission> {
  if (isNative()) {
    try {
      return (await Native.notificationStatus()).state;
    } catch {
      return 'denied';
    }
  }
  if (typeof Notification === 'undefined') return 'denied';
  return Notification.permission === 'default' ? 'prompt' : Notification.permission;
}

export async function askNotifyPermission(): Promise<NotifyPermission> {
  if (isNative()) {
    try {
      return (await Native.requestNotifications()).state;
    } catch {
      return 'denied';
    }
  }
  if (typeof Notification === 'undefined') return 'denied';
  const r = await Notification.requestPermission();
  return r === 'default' ? 'prompt' : r;
}

/** Android only: GridWatch's notification page in the phone's settings. */
export async function openNotifySettings(): Promise<void> {
  if (isNative()) await Native.openNotificationSettings();
}

/** The installed app's version (e.g. "v0.1.5"), or null in a browser or an older app. */
export async function appVersion(): Promise<string | null> {
  if (!isNative()) return null;
  try {
    const v = (await Native.appVersion()).version;
    return v ? (v.startsWith('v') ? v : `v${v}`) : null;
  } catch {
    return null;
  }
}
