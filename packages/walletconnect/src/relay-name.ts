import { ed25519 } from '@noble/curves/ed25519.js';
import { concatBytes, hexToBytes } from '@noble/hashes/utils.js';

import { newSecret } from './channel.ts';
import { toBase58, toBase64Url, toUtf8 } from './encoding.ts';

const DAY = 24 * 60 * 60;
/** Says that the bytes after it are a public key for Ed25519. */
const ED25519 = Uint8Array.of(0xed, 0x01);

const encode = (value: object) => toBase64Url(toUtf8(JSON.stringify(value)));

/** Signs something as the owner of this name. The name is a public key, as in did:key. */
export function signClaims(seed: string, claims: object): string {
  const secret = hexToBytes(seed);
  const iss = `did:key:z${toBase58(concatBytes(ED25519, ed25519.getPublicKey(secret)))}`;
  const text = `${encode({ alg: 'EdDSA', typ: 'JWT' })}.${encode({ iss, ...claims })}`;
  return `${text}.${toBase64Url(ed25519.sign(toUtf8(text), secret))}`;
}

/**
 * Proves to the relay who is calling. This wallet has made the name up, and it says nothing about its accounts. The
 * relay has to recognise it, because it keeps messages for a wallet that is away.
 */
export function proveName(seed: string, relay: string, now: number): string {
  const iat = Math.floor(now / 1000);
  // Another nonce for every connection, so that nobody can use the proof of an earlier one.
  return signClaims(seed, {
    sub: newSecret(),
    aud: relay,
    iat,
    exp: iat + DAY,
    act: 'client_auth',
  });
}
