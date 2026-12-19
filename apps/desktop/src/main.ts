/**
 * GridWatch for Mac. Shows the same web app as the phone, in a window, and does for it what a
 * browser can't:
 *  - sends its requests straight to Pionex (Pionex sends no CORS headers, so a web page can't),
 *    after the same endpoint allowlist check the app itself makes;
 *  - keeps the API key encrypted with the macOS Keychain (Electron safeStorage);
 *  - asks for Touch ID before pause or resume.
 * Nothing is sent anywhere but api.pionex.com.
 */
import {
  app,
  BrowserWindow,
  ipcMain,
  net,
  Notification,
  protocol,
  safeStorage,
  shell,
  systemPreferences,
  type IpcMainInvokeEvent,
} from 'electron';
import { isAllowedUrl } from '@gridwatch/core';
import { access, appendFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ORIGIN = 'app://gridwatch';
const WEB_ROOT = path.join(__dirname, 'web');
const credFile = () => path.join(app.getPath('userData'), 'pionex-key.bin');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

/** Only our own page may use the bridge. */
function fromApp(e: IpcMainInvokeEvent): void {
  const url = e.senderFrame?.url ?? '';
  if (!url.startsWith(`${ORIGIN}/`)) throw new Error('Not allowed');
}

/**
 * A small log of what the Mac app did (requests by path and HTTP status, Touch ID results, pause and
 * resume steps), so a problem can be traced. Never the key, the secret or a signature: query
 * strings and headers are left out. Settings → Copy Mac log reads it.
 */
const logFile = () => path.join(app.getPath('logs'), 'gridwatch.log');
async function log(line: string): Promise<void> {
  try {
    const f = logFile();
    await mkdir(path.dirname(f), { recursive: true });
    const size = await stat(f).then((x) => x.size).catch(() => 0);
    if (size > 300_000) await writeFile(f, '');
    await appendFile(f, `${new Date().toISOString()} ${line.replace(/\s+/g, ' ').slice(0, 400)}\n`);
  } catch {
    // logging must never break anything
  }
}
const pathOnly = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return '?';
  }
};

function handle(name: string, fn: (arg: never) => unknown): void {
  ipcMain.handle(`gw:${name}`, async (e, arg) => {
    fromApp(e);
    return fn(arg as never);
  });
}

interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
}

handle('request', async (req: HttpRequest) => {
  if (
    !req ||
    typeof req.url !== 'string' ||
    (req.method === 'POST' && typeof req.body !== 'string') ||
    !isAllowedUrl(req.method, req.url, req.method === 'POST' ? req.body : undefined)
  ) {
    void log(`blocked ${req?.method} ${pathOnly(req?.url ?? '')}`);
    throw new Error(`Blocked: ${req?.method} ${pathOnly(req?.url ?? '')}`);
  }
  try {
    const res = await net.fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'POST' ? req.body : undefined,
      cache: 'no-store',
      credentials: 'omit',
    });
    const body = await res.text();
    // Every POST (pause, resume and their dry runs) is logged with Pionex's reply; GETs only when
    // Pionex refuses (it often answers HTTP 200 with result:false).
    if (req.method === 'POST' || res.status >= 400 || /"result"\s*:\s*false/.test(body))
      void log(`${req.method} ${pathOnly(req.url)} -> ${res.status} ${body.slice(0, 240)}`);
    return { status: res.status, body };
  } catch (e) {
    void log(`${req.method} ${pathOnly(req.url)} failed: ${String(e)}`);
    throw e;
  }
});

handle('saveCredentials', async ({ key, secret }: { key: string; secret: string }) => {
  if (!key || !secret) throw new Error('Missing key');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Keychain encryption is not available');
  await writeFile(credFile(), safeStorage.encryptString(JSON.stringify({ key, secret })), { mode: 0o600 });
});

handle('loadCredentials', async () => {
  try {
    const raw = await readFile(credFile());
    const { key, secret } = JSON.parse(safeStorage.decryptString(raw)) as { key?: string; secret?: string };
    return key && secret ? { key, secret } : {};
  } catch {
    return {};
  }
});

handle('hasCredentials', async () => {
  try {
    await readFile(credFile());
    return { value: true };
  } catch {
    return { value: false };
  }
});

handle('clearCredentials', async () => {
  await rm(credFile(), { force: true });
  await rm(widgetFile(), { force: true });
  await rm(widgetContainerFile(), { force: true });
});

handle('confirmIdentity', async ({ reason }: { reason?: string }) => {
  if (process.platform !== 'darwin' || !systemPreferences.canPromptTouchID())
    return { result: 'unavailable' };
  void log(`touch id asked: ${reason ?? ''}`);
  try {
    // Never wait forever: after a minute the app falls back to the passphrase.
    await Promise.race([
      systemPreferences.promptTouchID(reason || 'confirm it is you'),
      new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 60_000)),
    ]);
    void log('touch id ok');
    return { result: 'ok' };
  } catch (e) {
    void log(`touch id not ok: ${String(e)}`);
    return { result: 'cancel' };
  }
});

handle('showNotification', async ({ title, body }: { title: string; body?: string }) => {
  if (!Notification.isSupported() || !title) return;
  const n = new Notification({ title, body: body ?? '' });
  n.on('click', () => showWindow());
  n.show();
});

// macOS asks the first time a notification is shown; the app has no way to read that answer.
handle('notificationStatus', async () => ({ state: Notification.isSupported() ? 'granted' : 'denied' }));
handle('requestNotifications', async () => ({ state: Notification.isSupported() ? 'granted' : 'denied' }));
handle('openNotificationSettings', async () => {
  await shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension');
});

// The desktop widget (apps/desktop/widget) reads this file: prices, grids and profit today, no key.
// The widget is sandboxed and may only read this one folder (see its entitlements).
const widgetFile = () => path.join(app.getPath('userData'), 'widget.json');
/**
 * The widget's own sandbox folder. macOS makes it the first time the widget runs; an ad hoc signed
 * widget reads it without any special permission, so this is the copy the widget reads first.
 */
const WIDGET_CONTAINER = path.join(os.homedir(), 'Library/Containers/app.gridwatch.desktop.widget/Data');
const widgetContainerFile = () => path.join(WIDGET_CONTAINER, 'Library/Application Support/GridPilot/widget.json');
async function writeWidgetContainer(json: string): Promise<void> {
  if (process.platform !== 'darwin') return;
  try {
    await access(WIDGET_CONTAINER); // never create the container ourselves: macOS owns it
    await mkdir(path.dirname(widgetContainerFile()), { recursive: true });
    await writeFile(widgetContainerFile(), json, { mode: 0o644 });
  } catch {
    // no widget added yet
  }
}
handle('writeSnapshot', async ({ json }: { json?: string }) => {
  if (typeof json !== 'string' || json.length > 200_000) return;
  try {
    JSON.parse(json);
  } catch {
    return;
  }
  await writeFile(widgetFile(), json, { mode: 0o644 });
  await writeWidgetContainer(json);
});
handle('log', async ({ line }: { line?: string }) => {
  if (typeof line === 'string') await log(`app: ${line}`);
});
handle('readLog', async () => {
  try {
    const text = await readFile(logFile(), 'utf8');
    return { text: text.split('\n').slice(-300).join('\n') };
  } catch {
    return { text: '' };
  }
});
// Android-only: the background job.
handle('refreshNow', async () => undefined);
handle('appVersion', async () => ({ version: app.getVersion() }));

let win: BrowserWindow | null = null;
let quitting = false;
app.on('before-quit', () => (quitting = true));

function showWindow(): void {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 380,
    minHeight: 600,
    title: 'GridPilot',
    backgroundColor: '#000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      // Keep prices, Stoch RSI and alerts running while the window is hidden.
      backgroundThrottling: false,
    },
  });
  // Stay on the app: links to other sites open in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) {
      e.preventDefault();
      if (url.startsWith('https://')) void shell.openExternal(url);
    }
  });
  // Closing the window hides it, so alerts keep coming; Quit (⌘Q) stops GridWatch.
  win.on('close', (e) => {
    if (quitting || process.platform !== 'darwin') return;
    e.preventDefault();
    win?.hide();
  });
  win.on('closed', () => (win = null));
  void win.loadURL(`${ORIGIN}/index.html`);
}

void app.whenReady().then(() => {
  // Serve the built web app from inside the app bundle.
  protocol.handle('app', (request) => {
    const { pathname } = new URL(request.url);
    const rel = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    const file = path.normalize(path.join(WEB_ROOT, rel));
    if (!file.startsWith(WEB_ROOT + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  createWindow();
  app.on('activate', showWindow);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
