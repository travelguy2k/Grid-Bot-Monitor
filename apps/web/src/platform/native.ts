import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { isAllowedUrl, type HttpRequest, type HttpResponse, type Transport } from '@gridwatch/core';
import {
  parseNativeResumeState,
  type NativeResumePlanPayload,
  type NativeResumeState,
} from '../engine/nativeResume';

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
  log?(o: { line: string }): Promise<void>;
  readLog?(): Promise<{ text: string }>;
}
const desktop: DesktopBridge | undefined = (globalThis as { gridwatchDesktop?: DesktopBridge })
  .gridwatchDesktop;

/** The Mac app (as opposed to the Android app). */
export function isDesktop(): boolean {
  return desktop !== undefined;
}

/** The Android phone app (as opposed to the Mac app or a browser). */
export function isAndroid(): boolean {
  return Capacitor.isNativePlatform() && !isDesktop();
}

/** Adds a line to the Mac app's log (nothing elsewhere). Never pass keys or signatures. */
export function desktopLog(line: string): void {
  desktop?.log?.({ line }).catch(() => undefined);
}

/** The Mac app's recent log, for Settings → Copy Mac log. */
export async function readDesktopLog(): Promise<string> {
  try {
    return (await desktop?.readLog?.())?.text ?? '';
  } catch {
    return '';
  }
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
      if (!isAllowedUrl(req.method, req.url, req.body)) throw new Error(`Blocked: ${req.method} ${req.url}`);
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
  /** Coin-margined futures grid: gridProfit / todayProfit are in the coin, not USDT. */
  coinMargined?: boolean;
  /** Daily (or rolling 24h) low and high prices for the wide widget's range bar. */
  dayLow?: number | null;
  dayHigh?: number | null;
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
  /** Off when notifications are off in Settings. Alerts only: Stoch RSI alerts never pause or resume. */
  stochAlert?: BackgroundStochAlert;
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
  showNotification(o: { title: string; body: string; tag: string }): Promise<void>;
  notificationStatus(): Promise<{ state: NotifyPermission }>;
  requestNotifications(): Promise<{ state: NotifyPermission }>;
  openNotificationSettings(): Promise<void>;
  syncResumePlans?(o: { json: string }): Promise<void>;
  readResumeState?(): Promise<{ json: string | NativeResumeState }>;
  ackResumeOutcomes?(o: { ids: string[] }): Promise<void>;
  claimResume?(o: { planId: string }): Promise<{ granted: boolean; status?: ClaimResumeStatus }>;
  finishResumeClaim?(o: { planId: string; ok: boolean; message: string }): Promise<void>;
  batteryStatus?(): Promise<{ unrestricted: boolean }>;
  openBatterySettings?(): Promise<void>;
}

/** granted, prompt (can still ask) or denied (turned off in the phone's or browser's settings). */
export type NotifyPermission = 'granted' | 'prompt' | 'denied';

const Native: GridWatchNativePlugin = desktop ?? registerPlugin<GridWatchNativePlugin>('GridWatchNative');

/** Saves the key in native secure storage for the widget, background checks, and Android background resume plans. */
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

function isUnimplemented(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const rec = e as { code?: unknown; message?: unknown };
  return (
    rec.code === 'UNIMPLEMENTED' ||
    (typeof rec.message === 'string' && rec.message.toLowerCase().includes('not implemented'))
  );
}

/**
 * Android only: replaces the full set of device-watched resume plans in the foreground service.
 * No-op on desktop and in a browser.
 */
export async function syncResumePlans(plans: NativeResumePlanPayload[]): Promise<boolean> {
  if (!isAndroid() || !Native.syncResumePlans) return false;
  try {
    await Native.syncResumePlans({ json: JSON.stringify({ plans }) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Android only: reads the background resume service's plan statuses, outcomes and running flag.
 * Returns null on desktop, in a browser, or if not supported.
 */
export async function readResumeState(): Promise<NativeResumeState | null> {
  if (!isAndroid() || !Native.readResumeState) return null;
  try {
    const r = await Native.readResumeState();
    return parseNativeResumeState(r?.json);
  } catch {
    return null;
  }
}

/** Android only: acknowledges applied outcome IDs so the background store can drop them. */
export async function ackResumeOutcomes(ids: string[]): Promise<boolean> {
  if (!isAndroid() || !Native.ackResumeOutcomes || !ids.length) return false;
  try {
    await Native.ackResumeOutcomes({ ids });
    return true;
  } catch {
    return false;
  }
}

export type ClaimResumeStatus = 'granted' | 'firing' | 'finished' | 'unknown' | 'error';

export interface ClaimResumeResult {
  supported: boolean;
  granted: boolean;
  status: ClaimResumeStatus;
}

const VALID_CLAIM_STATUSES = new Set<ClaimResumeStatus>([
  'granted',
  'firing',
  'finished',
  'unknown',
  'error',
]);

/**
 * Android only: atomically claims a plan before sending a resume from the web view so the phone
 * service and web view can never double-send. Returns { supported: false, granted: true, status: 'granted' }
 * on desktop and in a browser.
 */
export async function claimResume(planId: string): Promise<ClaimResumeResult> {
  if (!isAndroid() || !Native.claimResume) return { supported: false, granted: true, status: 'granted' };
  try {
    const r = await Native.claimResume({ planId });
    const granted = !!r?.granted;
    const rawStatus =
      typeof r?.status === 'string' && VALID_CLAIM_STATUSES.has(r.status as ClaimResumeStatus)
        ? (r.status as ClaimResumeStatus)
        : null;
    const status: ClaimResumeStatus = rawStatus ?? (granted ? 'granted' : 'error');
    return { supported: true, granted: granted && status === 'granted', status };
  } catch (e) {
    if (isUnimplemented(e)) return { supported: false, granted: true, status: 'granted' };
    return { supported: true, granted: false, status: 'error' };
  }
}

/** Android only: releases a previously granted web resume claim with its outcome. No-op elsewhere. */
export async function finishResumeClaim(planId: string, ok: boolean, message: string): Promise<void> {
  if (!isAndroid() || !Native.finishResumeClaim) return;
  try {
    await Native.finishResumeClaim({ planId, ok, message });
  } catch {
    // Best-effort handoff.
  }
}

/**
 * Android only: checks PowerManager.isIgnoringBatteryOptimizations.
 * Returns { supported: false, unrestricted: true } on desktop and in a browser.
 */
export async function batteryStatus(): Promise<{ supported: boolean; unrestricted: boolean }> {
  if (!isAndroid() || !Native.batteryStatus) return { supported: false, unrestricted: true };
  try {
    const r = await Native.batteryStatus();
    return { supported: true, unrestricted: !!r?.unrestricted };
  } catch {
    return { supported: false, unrestricted: true };
  }
}

/** Android only: opens this app's details page in system settings so the user can set Battery > Unrestricted. */
export async function openBatterySettings(): Promise<boolean> {
  if (!isAndroid() || !Native.openBatterySettings) return false;
  try {
    await Native.openBatterySettings();
    return true;
  } catch {
    return false;
  }
}
