import { open, seal, utf8Encode, type Envelope, type ResumePlan } from '@gridwatch/core';
import { argon2Kdf, webAead, newId } from '../platform/crypto';
import { kvGet, kvSet, type StoredProfile } from '../platform/db';
import { engine } from './engine';

/**
 * The API secret is stored only as an AES-GCM envelope whose key comes from the user's
 * passphrase via Argon2id. The plain secret exists in memory only while unlocked.
 * (Passkey/WebAuthn-PRF unlock is planned; the native apps use Keystore/Keychain + biometrics.)
 */
export async function saveProfile(
  label: string,
  apiKey: string,
  secret: string,
  passphrase: string,
): Promise<void> {
  const env = await seal(webAead, argon2Kdf, utf8Encode(passphrase), 'pionex-secret', secret);
  const profile: StoredProfile = { id: newId(), label, apiKey, secret: env, createdAt: Date.now() };
  await kvSet('profile', profile);
  await engine.startRelay(apiKey, secret, label);
}

export async function unlock(passphrase: string): Promise<boolean> {
  const p = await kvGet<StoredProfile>('profile');
  if (!p) return false;
  try {
    const secret = await open(
      webAead,
      argon2Kdf,
      utf8Encode(passphrase),
      p.secret as Envelope,
      'pionex-secret',
    );
    await engine.startRelay(p.apiKey, secret, p.label);
    engine.grantStepUp();
    return true;
  } catch {
    return false;
  }
}

/** Step-up confirmation: re-derive from the passphrase and check it opens the stored secret. */
export async function verifyPassphrase(passphrase: string): Promise<boolean> {
  const p = await kvGet<StoredProfile>('profile');
  if (!p) return false;
  try {
    await open(webAead, argon2Kdf, utf8Encode(passphrase), p.secret as Envelope, 'pionex-secret');
    return true;
  } catch {
    return false;
  }
}

/** Encrypted settings backup. Never sent anywhere: the user downloads and moves the file. */
export async function exportBackup(passphrase: string): Promise<Blob> {
  const settings = await kvGet('settings');
  const plans = await kvGet('plans');
  const env = await seal(
    webAead,
    argon2Kdf,
    utf8Encode(passphrase),
    'gridwatch-backup',
    JSON.stringify({ v: 1, settings, plans }),
  );
  return new Blob([JSON.stringify(env)], { type: 'application/json' });
}

export async function importBackup(file: File, passphrase: string): Promise<boolean> {
  try {
    const env = JSON.parse(await file.text()) as Envelope;
    const data = JSON.parse(
      await open(webAead, argon2Kdf, utf8Encode(passphrase), env, 'gridwatch-backup'),
    ) as { settings?: object; plans?: Record<string, { plan: ResumePlan; pausedAt: number }> };
    if (data.settings && typeof data.settings === 'object') await engine.updateSettings(data.settings);
    if (data.plans && typeof data.plans === 'object' && !Array.isArray(data.plans)) {
      await engine.importPlans(data.plans);
    }
    return true;
  } catch {
    return false;
  }
}
