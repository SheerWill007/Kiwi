import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes, randomBytes } from '@noble/hashes/utils.js';

import { fromBase64, parseObject, toBase64, toUtf8 } from './encoding.ts';

/**
 * A line between one app and this wallet. Both know the key, and it encrypts everything that they say to each other. The
 * relay in the middle gets to know the topic, which is a hash of the key.
 */
export interface Channel {
  readonly topic: string;
  /** 32 bytes in hexadecimal, like every key and every topic. */
  readonly key: string;
}

/** Whether this could be a key or a topic. */
export const isKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export const hashOf = (bytes: Uint8Array): string => bytesToHex(sha256(bytes));

export const channelOf = (key: string): Channel => ({ topic: hashOf(hexToBytes(key)), key });

export const newSecret = (): string => bytesToHex(randomBytes(KEY));

/**
 * Agrees on a new line with an app. Only the app and this wallet can work out its key, and nobody who has merely seen
 * the public halves of both. The secret half is forgotten right here.
 */
export function agree(appPublicKey: string): {
  readonly channel: Channel;
  /** For the app. */
  readonly publicKey: string;
} {
  const secret = x25519.utils.randomSecretKey();
  // Refuses public keys with which everybody could guess the result.
  const shared = x25519.getSharedSecret(secret, hexToBytes(appPublicKey));
  const key = bytesToHex(hkdf(sha256, shared, undefined, undefined, KEY));
  return { channel: channelOf(key), publicKey: bytesToHex(x25519.getPublicKey(secret)) };
}

const KEY = 32;
const IV = 12;
/** Both sides know the key. The protocol has other envelopes too, for people who have not met yet. */
const SHARED_KEY = 0;

/** Puts a message into an envelope that only the app can open. */
export function seal({ key }: Channel, message: object): string {
  const iv = randomBytes(IV);
  const box = chacha20poly1305(hexToBytes(key), iv).encrypt(toUtf8(JSON.stringify(message)));
  return toBase64(concatBytes(Uint8Array.of(SHARED_KEY), iv, box));
}

/** Opens an envelope. `undefined` if it is damaged, or from anybody else than the app. */
export function open({ key }: Channel, sealed: string): Record<string, unknown> | undefined {
  const bytes = fromBase64(sealed);
  if (bytes?.[0] !== SHARED_KEY) return undefined;
  const [iv, box] = [bytes.subarray(1, 1 + IV), bytes.subarray(1 + IV)];
  try {
    const text = chacha20poly1305(hexToBytes(key), iv).decrypt(box);
    return parseObject(new TextDecoder().decode(text));
  } catch {
    return undefined;
  }
}
