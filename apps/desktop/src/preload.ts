/**
 * Gives the web app the same bridge the Android plugin offers (see apps/web/src/platform/native.ts).
 * Each call goes to the main process, which checks that it comes from GridWatch's own page.
 */
import { contextBridge, ipcRenderer } from 'electron';

const call =
  (name: string) =>
  (arg?: unknown): Promise<unknown> =>
    ipcRenderer.invoke(`gw:${name}`, arg);

contextBridge.exposeInMainWorld('gridwatchDesktop', {
  request: call('request'),
  saveCredentials: call('saveCredentials'),
  loadCredentials: call('loadCredentials'),
  hasCredentials: call('hasCredentials'),
  clearCredentials: call('clearCredentials'),
  confirmIdentity: call('confirmIdentity'),
  showNotification: call('showNotification'),
  notificationStatus: call('notificationStatus'),
  requestNotifications: call('requestNotifications'),
  openNotificationSettings: call('openNotificationSettings'),
  writeSnapshot: call('writeSnapshot'),
  refreshNow: call('refreshNow'),
  appVersion: call('appVersion'),
  log: call('log'),
  readLog: call('readLog'),
});
