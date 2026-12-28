import { type Bytes, randomBytes } from '../bytes.ts';

/** AES-256-GCM output: the ciphertext ends with a 16-byte tag that shows any change. */
export interface Sealed {
  readonly iv: Bytes;
  readonly data: Bytes;
}

export const KEY_LENGTH = 32;
export const IV_LENGTH = 12;
export const TAG_LENGTH = 16;

const NAME = 'AES-GCM';

/**
 * Encrypts with a fresh random IV. `context` is not secret and not stored, but `decrypt` needs the
 * same one, so a ciphertext cannot be moved to another place or given other settings.
 */
export async function encrypt(key: Bytes, plaintext: Bytes, context: Bytes): Promise<Sealed> {
  const iv = randomBytes(IV_LENGTH);
  const cryptoKey = await importKey(key, 'encrypt');
  const data = await crypto.subtle.encrypt(settings(iv, context), cryptoKey, plaintext);
  return { iv, data: new Uint8Array(data) };
}

/** Returns nothing if the key or the context is wrong, or if anything was changed. */
export async function decrypt(
  key: Bytes,
  sealed: Sealed,
  context: Bytes,
): Promise<Bytes | undefined> {
  const cryptoKey = await importKey(key, 'decrypt');
  try {
    const plaintext = await crypto.subtle.decrypt(
      settings(sealed.iv, context),
      cryptoKey,
      sealed.data,
    );
    return new Uint8Array(plaintext);
  } catch {
    return undefined;
  }
}

function importKey(key: Bytes, usage: 'encrypt' | 'decrypt') {
  // WebCrypto would also take shorter keys, and quietly use a weaker AES.
  if (key.length !== KEY_LENGTH) throw new RangeError('AES-256 needs a 32-byte key.');
  return crypto.subtle.importKey('raw', key, NAME, false, [usage]);
}

const settings = (iv: Bytes, additionalData: Bytes) =>
  ({ name: NAME, iv, additionalData, tagLength: 128 }) as const;
