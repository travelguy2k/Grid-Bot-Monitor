import { argon2id } from 'hash-wasm';
import type { AeadCrypto, HmacSigner, KeyDerivation } from '@gridwatch/core';

const enc = new TextEncoder();

/** HMAC-SHA256 via WebCrypto. The secret is imported per call and never stored as a CryptoKey. */
export const webSigner: HmacSigner = {
  async hmacSha256Hex(secret, message) {
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
    let hex = '';
    for (const b of sig) hex += b.toString(16).padStart(2, '0');
    return hex;
  },
};

export const webAead: AeadCrypto = {
  randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  async encrypt(key, iv, pt, aad) {
    const k = await crypto.subtle.importKey('raw', key as BufferSource, 'AES-GCM', false, ['encrypt']);
    return new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
        k,
        pt as BufferSource,
      ),
    );
  },
  async decrypt(key, iv, ct, aad) {
    const k = await crypto.subtle.importKey('raw', key as BufferSource, 'AES-GCM', false, ['decrypt']);
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
        k,
        ct as BufferSource,
      ),
    );
  },
};

/** Argon2id (WASM) wrapping-key derivation from the user's passphrase. ~0.5–1 s on a phone. */
export const argon2Kdf: KeyDerivation = {
  id: 'argon2id',
  async derive(secret, salt) {
    return argon2id({
      password: secret,
      salt,
      parallelism: 1,
      iterations: 3,
      memorySize: 65_536,
      hashLength: 32,
      outputType: 'binary',
    });
  },
};

export function newId(): string {
  return crypto.randomUUID();
}
