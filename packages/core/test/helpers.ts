import { createHmac, pbkdf2Sync, webcrypto } from 'node:crypto';
import type { AeadCrypto, HmacSigner, KeyDerivation } from '../src/index.js';

export const nodeSigner: HmacSigner = {
  async hmacSha256Hex(secret, message) {
    return createHmac('sha256', secret).update(message).digest('hex');
  },
};

export const nodeAead: AeadCrypto = {
  randomBytes: (n) => webcrypto.getRandomValues(new Uint8Array(n)),
  async encrypt(key, iv, pt, aad) {
    const k = await webcrypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
    return new Uint8Array(
      await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, k, pt),
    );
  },
  async decrypt(key, iv, ct, aad) {
    const k = await webcrypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
    return new Uint8Array(
      await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, k, ct),
    );
  },
};

/** Stand-in for Argon2id in tests only. */
export const testKdf: KeyDerivation = {
  id: 'test-pbkdf2',
  async derive(secret, salt) {
    return new Uint8Array(pbkdf2Sync(secret, salt, 1000, 32, 'sha256'));
  },
};

export const instantSleep = async () => undefined;
