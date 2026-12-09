import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { AlertRecord, AuditEntry, DailyStatsRow, Envelope } from '@gridwatch/core';

/** Everything the app keeps lives in this IndexedDB database on the device. */
interface Schema extends DBSchema {
  kv: { key: string; value: unknown };
  audit: { key: string; value: AuditEntry; indexes: { ts: number } };
  alerts: { key: string; value: AlertRecord; indexes: { ts: number } };
  daily: { key: [string, string]; value: DailyStatsRow };
  equity: { key: number; value: { ts: number; equity: number } };
}

let dbp: Promise<IDBPDatabase<Schema>> | null = null;

export function db(): Promise<IDBPDatabase<Schema>> {
  dbp ??= openDB<Schema>('gridwatch', 1, {
    upgrade(d) {
      d.createObjectStore('kv');
      d.createObjectStore('audit', { keyPath: 'id' }).createIndex('ts', 'ts');
      d.createObjectStore('alerts', { keyPath: 'id' }).createIndex('ts', 'ts');
      d.createObjectStore('daily', { keyPath: ['botId', 'day'] });
      d.createObjectStore('equity', { keyPath: 'ts' });
    },
  });
  return dbp;
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get('kv', key)) as T | undefined;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  await (await db()).put('kv', value, key);
}

export interface StoredProfile {
  id: string;
  label: string;
  apiKey: string;
  secret: Envelope;
  createdAt: number;
}

export async function wipeAll(): Promise<void> {
  const d = await db();
  d.close();
  dbp = null;
  await new Promise<void>((resolve, reject) => {
    const r = indexedDB.deleteDatabase('gridwatch');
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
    r.onblocked = () => resolve();
  });
  localStorage.clear();
  sessionStorage.clear();
}
