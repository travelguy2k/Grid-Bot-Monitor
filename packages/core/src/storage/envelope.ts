import { fromBase64, toBase64, utf8Decode, utf8Encode } from './bytes.js';

/** AES-256-GCM provided by the platform (WebCrypto, Android Keystore, CryptoKit). */
export interface AeadCrypto {
  randomBytes(n: number): Uint8Array;
  encrypt(key: Uint8Array, iv: Uint8Array, plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
  decrypt(key: Uint8Array, iv: Uint8Array, ciphertext: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
}

/** Wrapping-key source: Argon2id from a passphrase (web), or a WebAuthn PRF output. */
export interface KeyDerivation {
  id: 'argon2id' | 'webauthn-prf' | 'test-pbkdf2';
  derive(secret: Uint8Array, salt: Uint8Array): Promise<Uint8Array>;
}

export interface Envelope {
  v: 1;
  alg: 'AES-256-GCM';
  kdf: KeyDerivation['id'];
  salt: string;
  iv: string;
  ct: string;
  /** What the envelope holds; bound into the ciphertext as AAD so blobs can't be swapped. */
  purpose: string;
}

export class DecryptError extends Error {
  constructor() {
    super('Wrong passphrase, or the data was changed.');
    this.name = 'DecryptError';
  }
}

export async function seal(
  crypto: AeadCrypto,
  kdf: KeyDerivation,
  secret: Uint8Array,
  purpose: string,
  plaintext: string,
): Promise<Envelope> {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await kdf.derive(secret, salt);
  const ct = await crypto.encrypt(key, iv, utf8Encode(plaintext), utf8Encode(purpose));
  key.fill(0);
  return {
    v: 1,
    alg: 'AES-256-GCM',
    kdf: kdf.id,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ct: toBase64(ct),
    purpose,
  };
}

export async function open(
  crypto: AeadCrypto,
  kdf: KeyDerivation,
  secret: Uint8Array,
  env: Envelope,
  purpose: string,
): Promise<string> {
  if (env.v !== 1 || env.alg !== 'AES-256-GCM' || env.kdf !== kdf.id || env.purpose !== purpose)
    throw new DecryptError();
  const key = await kdf.derive(secret, fromBase64(env.salt));
  try {
    const pt = await crypto.decrypt(key, fromBase64(env.iv), fromBase64(env.ct), utf8Encode(purpose));
    return utf8Decode(pt);
  } catch {
    throw new DecryptError();
  } finally {
    key.fill(0);
  }
}
